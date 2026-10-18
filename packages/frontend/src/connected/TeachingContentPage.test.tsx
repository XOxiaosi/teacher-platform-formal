import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectedWorkspace } from './ConnectedWorkspace';
import { createDemoData } from '../preview/data';

const mocks = vi.hoisted(() => ({ load: vi.fn(), content: vi.fn(), grants: vi.fn() }));
vi.mock('../app/teacher-context', () => ({ useAuth: () => ({ teacherId: 'teacher-a', displayName: '测试教师', email: 'a@example.test', logout: vi.fn() }) }));
vi.mock('./workspace-api', () => ({ loadWorkspace: mocks.load, workspaceCommand: vi.fn(), schedulingCommand: vi.fn() }));
vi.mock('../api/teaching-tasks', () => ({ getTeachingRuntimeAvailability: async () => ({ runtimeAvailability: 'unavailable' }) }));
vi.mock('./teaching-content/ContentWorkbench', () => ({ ContentWorkbench: (props: Record<string, unknown>) => {
  mocks.content(props); return <div aria-label="教学功能页面">{String(props.section)}:{String(props.initialStudentId ?? '')}</div>;
} }));
vi.mock('./teaching-content/CollaborationPanel', () => ({ CollaborationPanel: (props: Record<string, unknown>) => {
  mocks.grants(props); return <div>当前账号协作授权</div>;
} }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.load.mockResolvedValue({ data: createDemoData(), studentVersions: {}, feedbackVersions: {}, memoVersions: {}, preferenceVersion: null });
});

describe('formal teaching page navigation', () => {
  it.each([['resources', '教学资料'], ['assessments', '测评分析'], ['results', '教学成果']])('opens %s directly in the existing shell without a dialog', async (section, title) => {
    location.hash = `#/${section}`;
    render(<ConnectedWorkspace />);
    expect(await screen.findByRole('heading', { name: title, level: 1 })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: title })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '教学资料库' })).not.toBeInTheDocument();
    expect(mocks.content).toHaveBeenLastCalledWith(expect.objectContaining({ teacherId: 'teacher-a', section }));
  });

  it('preserves the selected student across direct entry and changing teaching sections', async () => {
    location.hash = '#/results/s1'; render(<ConnectedWorkspace />);
    await screen.findByRole('heading', { name: '教学成果', level: 1 });
    expect(mocks.content).toHaveBeenLastCalledWith(expect.objectContaining({ section: 'results', initialStudentId: 's1' }));
    expect(screen.getByRole('link', { name: '返回李雨桐的档案' })).toHaveAttribute('href', '#/students/s1');
    act(() => { location.hash = '#/assessments/s2'; dispatchEvent(new HashChangeEvent('hashchange')); });
    await waitFor(() => expect(mocks.content).toHaveBeenLastCalledWith(expect.objectContaining({ section: 'assessments', initialStudentId: 's2' })));
  });

  it('does not replace an unavailable student with an unfiltered library', async () => {
    location.hash = '#/results/other-teacher-student'; render(<ConnectedWorkspace />);
    expect(await screen.findByRole('alert')).toHaveTextContent('当前账号无法找到该学生');
    expect(mocks.content).not.toHaveBeenCalled();
  });

  it('opens collaboration inside settings with the authenticated account and its student list', async () => {
    location.hash = '#/settings/collaboration'; render(<ConnectedWorkspace />);
    expect(await screen.findByRole('heading', { name: '助教协作', level: 1 })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '助教协作' })).toHaveAttribute('aria-current', 'page');
    expect(mocks.grants).toHaveBeenCalledWith(expect.objectContaining({ teacherId: 'teacher-a', students: createDemoData().students }));
    expect(mocks.content).not.toHaveBeenCalled();
  });
});
