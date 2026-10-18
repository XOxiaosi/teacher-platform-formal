import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TeacherProvider } from '../app/teacher-context';
import { createDemoData } from '../preview/data';
import { ConnectedWorkspace } from './ConnectedWorkspace';

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  availability: vi.fn(),
  me: vi.fn(),
  updateDisplayName: vi.fn(),
  listSupportFeedback: vi.fn(),
  submitSupportFeedback: vi.fn(),
  createDraft: vi.fn(),
  createFeedback: vi.fn(),
  changeFeedbackStatus: vi.fn(),
}));

vi.mock('../api/auth', () => ({ me: mocks.me, logout: vi.fn(), updateDisplayName: mocks.updateDisplayName }));
vi.mock('../api/support-feedback', () => ({ listSupportFeedback: mocks.listSupportFeedback, submitSupportFeedback: mocks.submitSupportFeedback }));
vi.mock('../api/teaching-tasks', () => ({ getTeachingRuntimeAvailability: mocks.availability }));
vi.mock('../api/feedback', () => ({
  createFeedback: mocks.createFeedback,
  changeFeedbackStatus: mocks.changeFeedbackStatus,
  getFeedbackHistory: vi.fn(),
  createFeedbackDraftTask: mocks.createDraft,
  getFeedbackDraftTask: vi.fn(),
  getFeedbackSnapshot: vi.fn(),
  listFeedbackDraftTasks: vi.fn(async () => ({ items: [] })),
  retryFeedbackDraftTask: vi.fn(),
  updateFeedbackContent: vi.fn(),
  updateFeedbackDraftTask: vi.fn(),
}));
vi.mock('./workspace-api', () => ({ loadWorkspace: mocks.load, workspaceCommand: vi.fn(), schedulingCommand: vi.fn() }));
vi.mock('./assistant', () => ({ AssistantWorkspace: () => <section><h1>教学助手</h1></section> }));
vi.mock('../preview/Students', () => ({ StudentPages: () => <section><h1>学生档案</h1></section> }));

const initialProfile = { id: 'teacher-a', email: 'teacher@example.test', displayName: '原姓名', updatedAtTs: '2026-10-03T01:02:03.000Z' };
let currentProfile = initialProfile;

beforeEach(() => {
  vi.clearAllMocks();
  currentProfile = initialProfile;
  mocks.me.mockImplementation(async () => currentProfile);
  mocks.updateDisplayName.mockImplementation(async ({ displayName }: { displayName: string }) => {
    currentProfile = { ...currentProfile, displayName, updatedAtTs: '2026-10-03T01:02:04.000Z' };
    return currentProfile;
  });
  mocks.load.mockResolvedValue({ data: createDemoData(), studentVersions: {}, feedbackVersions: {}, memoVersions: {}, preferenceVersion: null });
  mocks.availability.mockResolvedValue({ runtimeAvailability: 'unavailable' });
  mocks.listSupportFeedback.mockResolvedValue({ items: [], total: 0 });
  mocks.submitSupportFeedback.mockResolvedValue({ id: 'issue-1' });
});

function renderFormalWorkspace(hash: string) {
  location.hash = hash;
  return render(<TeacherProvider><ConnectedWorkspace /></TeacherProvider>);
}

describe('formal account profile and page feedback entry', () => {
  it('refreshes an automatically saved draft after its generation dialog was closed without reviewing or sending it', async () => {
    let resolve!: (value: unknown) => void;
    let data = createDemoData(); data.feedbacks = [];
    mocks.load.mockImplementation(async () => ({ data,
      studentVersions: {}, feedbackVersions: {}, memoVersions: {}, preferenceVersion: null }));
    mocks.createDraft.mockImplementation(() => new Promise(done => { resolve = done; }));
    renderFormalWorkspace('#/feedback');
    fireEvent.click((await screen.findAllByRole('button', { name: '新建反馈' }))[0]);
    fireEvent.change(screen.getByLabelText('选择学生'), { target: { value: 's2' } });
    fireEvent.click(screen.getByRole('button', { name: '根据教学记录生成反馈' }));
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const readsBeforeCompletion = mocks.load.mock.calls.length;
    await act(async () => {
      data = { ...data, feedbacks: [{ id: 'saved-feedback', studentId: 's2', title: '服务端已保存的生成结果', content: '待教师核对的正文',
        status: '草稿', sentAt: null, updatedAt: '2026-10-19T01:02:03.000Z', version: '2026-10-19T01:02:03.000Z' }] };
      resolve({ task: { id: 'preview-task', studentId: 's2', status: 'saved', savedFeedbackId: 'saved-feedback',
        version: 3, attemptCount: 1, retryable: false, error: null, generation: null,
        request: { studentId: 's2', autoSave: true }, draft: { title: '', content: '' },
        createdAt: '2026-10-19T01:02:02.000Z', updatedAt: '2026-10-19T01:02:03.000Z' }, replayed: false });
    });
    expect(await screen.findByRole('heading', { name: '服务端已保存的生成结果' })).toBeInTheDocument();
    expect(screen.getByText('待教师核对的正文')).toBeInTheDocument();
    expect(mocks.load.mock.calls.length).toBeGreaterThan(readsBeforeCompletion);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mocks.createDraft).toHaveBeenCalledWith('teacher-a', expect.objectContaining({ studentId: 's2', autoSave: true }));
    expect(mocks.createFeedback).not.toHaveBeenCalled();
    expect(mocks.changeFeedbackStatus).not.toHaveBeenCalled();
  });

  it('saves the profile through the settings route and synchronizes only the matching shell display name', async () => {
    renderFormalWorkspace('#/settings/account');
    const input = await screen.findByLabelText('显示姓名');
    await waitFor(() => expect(screen.getByRole('button', { name: '账号菜单' })).toHaveTextContent('原姓名'));

    fireEvent.change(input, { target: { value: '新姓名' } });
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));
    await screen.findByText('账号资料已保存，并已读取保存结果。');

    await waitFor(() => expect(screen.getByRole('button', { name: '账号菜单' })).toHaveTextContent('新姓名'));
    expect(document.querySelector('.studio-identity strong')).toHaveTextContent('新姓名');
    expect(screen.getByText('teacher@example.test')).toBeInTheDocument();
    expect(mocks.updateDisplayName).toHaveBeenCalledWith({ displayName: '新姓名', teachingSubject: '', expectedUpdatedAt: initialProfile.updatedAtTs });
    // One identity read by TeacherProvider and one by AccountProfile; applying the save receipt does not refresh or unmount the workspace.
    expect(mocks.me).toHaveBeenCalledTimes(2);
  });

  it('shows a static page label on feature routes without forwarding student route identifiers', async () => {
    renderFormalWorkspace('#/agent');
    fireEvent.click(await screen.findByRole('button', { name: '反馈此页面' }));
    await waitFor(() => expect(document.querySelector('.support-current-page strong')).toHaveTextContent('教学助手'));

    await act(async () => {
      location.hash = '#/students/private-student-42';
      dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await waitFor(() => expect(document.querySelector('.support-current-page strong')).toHaveTextContent('学生档案'));
    expect(document.body.textContent).not.toContain('private-student-42');
    expect(screen.getByRole('dialog', { name: '反馈此页面' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '关闭反馈' })).toBeInTheDocument();
  });
});
