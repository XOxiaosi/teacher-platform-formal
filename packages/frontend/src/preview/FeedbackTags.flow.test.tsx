import { useState, type ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FeedbackPage } from './FeedbackSettings';
import { createDemoData, type DemoData } from './data';
import type { PreviewActions } from './PreviewApp';
import type { FeedbackDraftTask } from '../contracts/feedback-draft';

const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const copyText = vi.fn();
beforeEach(() => {
  location.hash = '#/feedback';
  copyText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copyText } });
});
afterEach(() => {
  if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
  else Reflect.deleteProperty(navigator, 'clipboard');
});

function FeedbackHarness({ overrides }: { overrides: Partial<PreviewActions> }) {
  const [data, setData] = useState<DemoData>(() => ({ ...createDemoData(), feedbacks: [] }));
  const [ui, setUi] = useState<Record<string, unknown>>({});
  const [dialog, setDialog] = useState<ReactNode>(null);
  const actions: PreviewActions = {
    data, setData, ui, setUi, open: (_title, body) => setDialog(body), close: () => setDialog(null), toast: vi.fn(),
    complete: vi.fn(), saveSchedule: vi.fn(), cancelSchedule: vi.fn(), saveRule: vi.fn(),
    replaceRuleFrom: vi.fn(), setRuleEnabled: vi.fn(), addPayment: vi.fn(), ...overrides,
  };
  return <><FeedbackPage actions={actions} />{dialog && <div role="dialog">{dialog}</div>}</>;
}

function openNewFeedback() {
  fireEvent.click(screen.getAllByRole('button', { name: '新建反馈' })[0]);
  fireEvent.change(screen.getByLabelText('选择学生'), { target: { value: 's2' } });
}

describe('tag feedback through the real feedback page', () => {
  it('sends the adjusted preset and teacher input only after the teacher generates', async () => {
    const createFeedbackDraftTask = vi.fn().mockRejectedValue(new Error('测试回执'));
    render(<FeedbackHarness overrides={{ createFeedbackDraftTask }} />);
    openNewFeedback();
    fireEvent.click(screen.getByRole('button', { name: '一键填入常用状态' }));
    expect(screen.getByLabelText('参与积极')).toBeChecked();
    expect(screen.getByLabelText('小测不错')).not.toBeChecked();
    fireEvent.click(screen.getByLabelText('需要提醒保持专注'));
    fireEvent.click(screen.getByRole('button', { name: '一键填入常用状态' }));
    expect(screen.getByLabelText('参与积极')).not.toBeChecked();
    expect(screen.getByLabelText('需要提醒保持专注')).toBeChecked();
    fireEvent.click(screen.getByLabelText('已交代给孩子'));
    expect(screen.getByLabelText('教师补充')).not.toHaveAttribute('maxlength');
    fireEvent.change(screen.getByLabelText('教师补充'), { target: { value: '这节课讲受力分析，作业是讲义第二页。' } });
    expect(createFeedbackDraftTask).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '生成反馈' }));
    await waitFor(() => expect(createFeedbackDraftTask).toHaveBeenCalledOnce());
    expect(createFeedbackDraftTask).toHaveBeenCalledWith(expect.objectContaining({ studentId: 's2', autoSave: true,
      teacherObservation: '课堂表现：需要提醒保持专注\n知识掌握：掌握不错\n本次作业：已交代给孩子\n教师补充：这节课讲受力分析，作业是讲义第二页。' }));
  });

  it('submits a date range for stage feedback without carrying over class observations', async () => {
    const createFeedbackDraftTask = vi.fn().mockRejectedValue(new Error('测试回执'));
    render(<FeedbackHarness overrides={{ createFeedbackDraftTask }} />);
    openNewFeedback();
    fireEvent.change(screen.getByLabelText('教师补充'), { target: { value: '只属于课后反馈的课堂观察' } });
    fireEvent.change(screen.getByLabelText('反馈类型'), { target: { value: 'period' } });
    fireEvent.change(screen.getByLabelText('起始日期'), { target: { value: '2026-09-01' } });
    fireEvent.click(screen.getByRole('button', { name: '生成反馈' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('完整且有效');
    expect(createFeedbackDraftTask).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2026-09-30' } });
    fireEvent.click(screen.getByRole('button', { name: '生成反馈' }));
    await waitFor(() => expect(createFeedbackDraftTask).toHaveBeenCalledWith(expect.objectContaining({ studentId: 's2', period: { from: '2026-09-01', to: '2026-09-30' } })));
    expect(createFeedbackDraftTask.mock.calls[0][0]).not.toHaveProperty('teacherObservation');
  });

  it('uses tags as observations without fabricating a fixed feedback, copies manual body only and saves manual edits', async () => {
    const createFeedbackDraftTask = vi.fn();
    const saveFeedback = vi.fn().mockResolvedValue(undefined);
    const changeFeedbackStatus = vi.fn();
    render(<FeedbackHarness overrides={{ createFeedbackDraftTask, saveFeedback, changeFeedbackStatus }} />);
    openNewFeedback();
    fireEvent.click(screen.getByLabelText('参与积极'));
    const body = screen.getByLabelText('正文') as HTMLTextAreaElement;
    expect(body.value).toBe('');
    expect(screen.getByLabelText('标题')).toHaveValue('');
    const edited = '今天主动讲解了第二题，建议继续保留说思路的习惯。';
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: '王浩然课后反馈' } });
    fireEvent.change(body, { target: { value: edited } });
    fireEvent.click(screen.getByLabelText('步骤待规范'));
    expect(body).toHaveValue(edited);
    expect(saveFeedback).not.toHaveBeenCalled();
    expect(createFeedbackDraftTask).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '复制当前初稿' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(edited));
    fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
    await waitFor(() => expect(saveFeedback).toHaveBeenCalledWith({ studentId: 's2', title: '王浩然课后反馈', content: edited, id: undefined }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(createFeedbackDraftTask).not.toHaveBeenCalled();
    expect(changeFeedbackStatus).not.toHaveBeenCalled();
  });

  it.each([false, true])('clears the previous student tags, title and %s-edited body when the student changes', edited => {
    const saveFeedback = vi.fn();
    render(<FeedbackHarness overrides={{ saveFeedback }} />);
    openNewFeedback();
    fireEvent.click(screen.getByLabelText('参与积极'));
    if (edited) fireEvent.change(screen.getByLabelText('正文'), { target: { value: '王浩然的手工反馈，不能给另一位学生。' } });
    fireEvent.change(screen.getByLabelText('选择学生'), { target: { value: 's1' } });
    expect(screen.getByLabelText('标题')).toHaveValue('');
    expect(screen.getByLabelText('正文')).toHaveValue('');
    expect(screen.getByLabelText('参与积极')).not.toBeChecked();
    fireEvent.click(screen.getByLabelText('方法有进步'));
    const body = screen.getByLabelText('正文') as HTMLTextAreaElement;
    expect(body.value).toBe('');
    expect(body.value).not.toContain('王浩然');
    expect(body.value).not.toContain('课堂讨论中愿意表达自己的思路');
    expect(saveFeedback).not.toHaveBeenCalled();
  });

  it('keeps a failed generation task blocked from tag replacement, copying and saving', async () => {
    const failed: FeedbackDraftTask = {
      id: 'failed-task', studentId: 's2', status: 'failed', version: 1, attemptCount: 1, retryable: true,
      request: { studentId: 's2', title: '原始标题', content: '需要重新核对的原始正文', teacherObservation: '课堂表现：参与积极' }, draft: null, generation: null,
      error: { code: 'MODEL_UNAVAILABLE', message: '模型暂不可用' }, savedFeedbackId: null,
      createdAt: '2026-10-03T00:00:00Z', updatedAt: '2026-10-03T00:00:00Z',
    };
    const saveFeedback = vi.fn();
    const createFeedbackDraftTask = vi.fn();
    const retryFeedbackDraftTask = vi.fn();
    render(<FeedbackHarness overrides={{ listFeedbackDraftTasks: vi.fn().mockResolvedValue([failed]), saveFeedback, createFeedbackDraftTask, retryFeedbackDraftTask }} />);
    fireEvent.click(await screen.findByRole('button', { name: '继续编辑' }));
    expect(screen.getByLabelText('选择学生')).toBeDisabled();
    expect(screen.queryByLabelText('参与积极')).not.toBeInTheDocument();
    expect(screen.getByText('本次提交的课堂观察')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '复制当前初稿' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '保存草稿' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '手改正文仍不能冒充已成功生成的任务。' } });
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
    expect(await screen.findByRole('alert')).toHaveTextContent('这份生成任务尚未成功完成');
    expect(saveFeedback).not.toHaveBeenCalled();
    expect(createFeedbackDraftTask).not.toHaveBeenCalled();
    expect(retryFeedbackDraftTask).not.toHaveBeenCalled();
    expect(copyText).not.toHaveBeenCalled();
  });

  it('reports a clipboard failure without saving or clearing the draft', async () => {
    copyText.mockRejectedValueOnce(new Error('Clipboard unavailable'));
    const toast = vi.fn();
    const saveFeedback = vi.fn();
    render(<FeedbackHarness overrides={{ toast, saveFeedback }} />);
    openNewFeedback();
    fireEvent.click(screen.getByLabelText('参与积极'));
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '教师填写的真实反馈正文' } });
    const content = (screen.getByLabelText('正文') as HTMLTextAreaElement).value;
    fireEvent.click(screen.getByRole('button', { name: '复制当前初稿' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('未能复制，请选中正文手动复制。', 'warn'));
    expect(screen.getByLabelText('正文')).toHaveValue(content);
    expect(saveFeedback).not.toHaveBeenCalled();
  });
});
