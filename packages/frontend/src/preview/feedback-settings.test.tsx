import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FeedbackForm, FeedbackPage } from './FeedbackSettings';
import { createDemoData } from './data';
import type { PreviewActions } from './PreviewApp';
import type { FeedbackDraftTask } from '../contracts/feedback-draft';

beforeEach(() => {
  location.hash = '#/feedback';
});

function Harness({ empty = true, taskActions = {}, feedbacks }: { empty?: boolean; taskActions?: Partial<PreviewActions>; feedbacks?: ReturnType<typeof createDemoData>['feedbacks'] }) {
  const seed = createDemoData();
  const [data, setData] = useState(feedbacks ? { ...seed, feedbacks } : empty ? { ...seed, feedbacks: [] } : seed);
  const [ui, setUi] = useState<Record<string, unknown>>({});
  const [dialog, setDialog] = useState<ReactNode>(null);
  const actions: PreviewActions = { data, setData, ui, setUi, open: (_title, body) => setDialog(body), toast: vi.fn(), close: () => setDialog(null), complete: vi.fn(), saveSchedule: vi.fn(), cancelSchedule: vi.fn(), saveRule: vi.fn(), replaceRuleFrom: vi.fn(), setRuleEnabled: vi.fn(), addPayment: vi.fn(), ...taskActions };
  return <><FeedbackPage actions={actions} />{dialog && <div role="dialog">{dialog}</div>}</>;
}

function EvidenceHarness({ loadSnapshot }: { loadSnapshot: () => Promise<unknown> }) {
  const [dialog, setDialog] = useState<ReactNode>(null);
  const actions: PreviewActions = { data: createDemoData(), setData: vi.fn(), ui: {}, setUi: vi.fn(), open: (_title, body) => setDialog(body), toast: vi.fn(), close: () => setDialog(null), complete: vi.fn(), saveSchedule: vi.fn(), cancelSchedule: vi.fn(), saveRule: vi.fn(), replaceRuleFrom: vi.fn(), setRuleEnabled: vi.fn(), addPayment: vi.fn(), viewFeedbackSnapshot: loadSnapshot as PreviewActions['viewFeedbackSnapshot'] };
  return <><FeedbackPage actions={actions} />{dialog && <div role="dialog">{dialog}</div>}</>;
}

describe('feedback settings', () => {
  it('opens the exact linked feedback among several and copies its own body', async () => {
    const base = createDemoData().feedbacks[0];
    const feedbacks = [{ ...base, id: 'first', title: '第一份', content: '第一份正文' }, { ...base, id: 'second', title: '第二份', content: '第二份正文' }];
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    location.hash = `#/feedback?feedbackId=second&studentId=${base.studentId}`;
    render(<Harness feedbacks={feedbacks} />);
    expect(screen.getByText('第二份')).toBeInTheDocument();
    expect(screen.queryByText('第一份')).not.toBeInTheDocument();
    expect(screen.getByText('已定位所选反馈。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '复制草稿' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('第二份正文'));
    fireEvent.click(screen.getByRole('button', { name: '编辑草稿' }));
    expect(screen.getByLabelText('正文')).toHaveValue('第二份正文');
  });

  it('reports an unavailable linked feedback rather than showing another draft', () => {
    location.hash = '#/feedback?feedbackId=missing';
    render(<Harness empty={false} />);
    expect(screen.getByText(/未找到所选反馈/)).toBeInTheDocument();
    expect(screen.queryByText(createDemoData().feedbacks[0].title)).not.toBeInTheDocument();
  });

  it('reopens course feedback with the bound student after automatic save, including stale empty cache', async () => {
    const create = vi.fn().mockResolvedValue({ task: { status: 'saved', savedFeedbackId: 'saved' } });
    function CourseHarness() {
      const [ui, setUi] = useState<Record<string, unknown>>({ 'feedback.new.draft.course': { studentId: '', title: '', content: '' } });
      const [show, setShow] = useState(false);
      const actions: PreviewActions = { data: createDemoData(), setData: vi.fn(), ui, setUi, open: vi.fn(), close: () => setShow(false), toast: vi.fn(), complete: vi.fn(), saveSchedule: vi.fn(), cancelSchedule: vi.fn(), saveRule: vi.fn(), replaceRuleFrom: vi.fn(), setRuleEnabled: vi.fn(), addPayment: vi.fn(), createFeedbackDraftTask: create };
      return <><button onClick={() => setShow(true)}>写课后反馈</button>{show && <FeedbackForm actions={actions} initialStudentId="s2" sourceLessonId="course" />}</>;
    }
    render(<CourseHarness />);
    fireEvent.click(screen.getByRole('button', { name: '写课后反馈' }));
    expect(screen.getByLabelText('选择学生')).toHaveValue('s2');
    fireEvent.click(screen.getByRole('button', { name: '生成反馈' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '生成反馈' })).not.toBeInTheDocument());
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ studentId: 's2', lessonIds: ['course'] }));
    fireEvent.click(screen.getByRole('button', { name: '写课后反馈' }));
    expect(screen.getByLabelText('选择学生')).toHaveValue('s2');
    expect(screen.getByRole('button', { name: '生成反馈' })).toBeEnabled();
  });

  it('copies only the parent-facing body without the title or internal explanation', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const data = createDemoData();
    render(<Harness empty={false} />);
    fireEvent.click(screen.getByRole('button', { name: '复制草稿' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(data.feedbacks[0].content));
    expect(writeText.mock.calls[0][0]).not.toContain(data.feedbacks[0].title);
  });

  it('deletes an unwanted draft and leaves the card intact when the server rejects deletion', async () => {
    const remove = vi.fn().mockRejectedValue(new Error('删除未保存，请重试'));
    render(<Harness empty={false} taskActions={{ connected: true, deleteFeedback: remove }} />);
    fireEvent.click(screen.getByRole('button', { name: '删除草稿' }));
    fireEvent.click(screen.getAllByRole('button', { name: '删除草稿' })[1]);
    expect(await screen.findByRole('alert')).toHaveTextContent('删除未保存');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(createDemoData().feedbacks[0].title)).toBeInTheDocument();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('removes a deleted preview draft from the list after confirmation', async () => {
    render(<Harness empty={false} />);
    fireEvent.click(screen.getByRole('button', { name: '删除草稿' }));
    fireEvent.click(screen.getAllByRole('button', { name: '删除草稿' })[1]);
    await screen.findByText('还没有反馈草稿');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('automatically saves generated text as an unreviewed draft without another save confirmation', async () => {
    const generated = { ...generatedTask(), status: 'saved' as const, savedFeedbackId: 'saved-s2', request: { studentId: 's2', autoSave: true } };
    const create = vi.fn().mockResolvedValue({ task: generated, replayed: false });
    const save = vi.fn(); const status = vi.fn(); const toast = vi.fn();
    render(<Harness taskActions={{ createFeedbackDraftTask: create, saveFeedback: save, changeFeedbackStatus: status, toast }} />);
    fireEvent.click(screen.getAllByRole('button', { name: '新建反馈' })[0]);
    fireEvent.change(screen.getByLabelText('选择学生'), { target: { value: 's2' } });
    fireEvent.click(screen.getByRole('button', { name: '生成反馈' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ studentId: 's2', autoSave: true }));
    expect(save).not.toHaveBeenCalled(); expect(status).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(status).not.toHaveBeenCalled();
  });

  it('locks the student while generating and an old completion cannot overwrite or close a newly opened form', async () => {
    let complete!: (value: unknown) => void;
    const create = vi.fn().mockImplementation(() => new Promise(resolve => { complete = resolve; }));
    render(<Harness taskActions={{ createFeedbackDraftTask: create }} />);
    fireEvent.click(screen.getAllByRole('button', { name: '新建反馈' })[0]);
    fireEvent.change(screen.getByLabelText('选择学生'), { target: { value: 's2' } });
    fireEvent.click(screen.getByRole('button', { name: '生成反馈' }));
    expect(screen.getByLabelText('选择学生')).toBeDisabled();
    expect(screen.getByLabelText('正文')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    fireEvent.click(screen.getAllByRole('button', { name: '新建反馈' })[0]);
    fireEvent.change(screen.getByLabelText('选择学生'), { target: { value: 's1' } });
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '另一名学生的手写正文' } });
    await act(async () => complete({ task: { ...generatedTask(), status: 'saved', savedFeedbackId: 'saved-s2' }, replayed: false }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByLabelText('选择学生')).toHaveValue('s1');
    expect(screen.getByLabelText('正文')).toHaveValue('另一名学生的手写正文');
    expect(create).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])('retries only persistence for an automatic generated task, including a process gap (retryable=%s)', async retryable => {
    const task = { ...generatedTask(), retryable, request: { studentId: 's2', autoSave: true }, error: retryable ? { code: 'AUTOSAVE_FAILED', message: '保存失败，正文已保留' } : null };
    const retry = vi.fn().mockResolvedValue({ task: { ...task, status: 'saved', savedFeedbackId: 'saved' }, replayed: false });
    const create = vi.fn(); const save = vi.fn();
    render(<Harness taskActions={{ listFeedbackDraftTasks: vi.fn().mockResolvedValue([task]), retryFeedbackDraftTask: retry, createFeedbackDraftTask: create, saveFeedback: save }} />);
    fireEvent.click(await screen.findByRole('button', { name: '继续编辑' }));
    expect(screen.getByLabelText('正文')).toHaveValue(task.draft!.content);
    fireEvent.click(screen.getByRole('button', { name: '重试保存草稿' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(retry).toHaveBeenCalledWith(task.id, expect.objectContaining({ expectedVersion: task.version }));
    expect(create).not.toHaveBeenCalled(); expect(save).not.toHaveBeenCalled();
  });

  it('reuses the generation request after a lost response instead of creating another model task', async () => {
    const create = vi.fn().mockRejectedValueOnce(new Error('网络回执中断')).mockResolvedValueOnce({ task: generatedTask(), replayed: true });
    render(<Harness taskActions={{ createFeedbackDraftTask: create }} />);
    fireEvent.click(screen.getAllByRole('button', { name: '新建反馈' })[0]);
    fireEvent.change(screen.getByLabelText('选择学生'), { target: { value: 's2' } });
    fireEvent.click(screen.getByRole('button', { name: '生成反馈' }));
    await screen.findByText('网络回执中断');
    fireEvent.click(screen.getByRole('button', { name: '生成反馈' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create.mock.calls[0][0]).toEqual(create.mock.calls[1][0]);
  });

  it('keeps generated text locked while an edited draft is being retried for save', async () => {
    const task = { ...generatedTask(), retryable: true, request: { studentId: 's2', autoSave: true } };
    const update = vi.fn().mockResolvedValue({ ...task, version: 3 });
    let finish!: (value: unknown) => void;
    const retry = vi.fn().mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    render(<Harness taskActions={{ listFeedbackDraftTasks: vi.fn().mockResolvedValue([task]), updateFeedbackDraftTask: update, retryFeedbackDraftTask: retry }} />);
    fireEvent.click(await screen.findByRole('button', { name: '继续编辑' }));
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '教师的修改' } });
    fireEvent.click(screen.getByRole('button', { name: '重试保存草稿' }));
    await waitFor(() => expect(retry).toHaveBeenCalled());
    expect(screen.getByLabelText('正文')).toBeDisabled();
    expect(screen.getByLabelText('标题')).toBeDisabled();
    await act(async () => finish({ task: { ...task, status: 'saved', savedFeedbackId: 'saved' }, replayed: false }));
  });

  it('keeps an automatic task locked when a replay returns the still-running receipt', async () => {
    const running = { ...generatedTask(), status: 'running', request: { studentId: 's2', autoSave: true } };
    render(<Harness taskActions={{ createFeedbackDraftTask: vi.fn().mockResolvedValue({ task: running, replayed: true }) }} />);
    fireEvent.click(screen.getAllByRole('button', { name: '新建反馈' })[0]);
    fireEvent.change(screen.getByLabelText('选择学生'), { target: { value: 's2' } });
    fireEvent.click(screen.getByRole('button', { name: '生成反馈' }));
    await screen.findByRole('status');
    expect(screen.getByLabelText('正文')).toBeDisabled();
    expect(screen.getByLabelText('标题')).toBeDisabled();
    expect(screen.getByLabelText('选择学生')).toBeDisabled();
  });

  it('hides the recovery panel when no unfinished task exists', async () => {
    const list = vi.fn().mockResolvedValue([]);
    render(<Harness taskActions={{ listFeedbackDraftTasks: list }} />);
    await waitFor(() => expect(list).toHaveBeenCalled());
    expect(screen.queryByRole('region', { name: '未保存反馈草稿' })).not.toBeInTheDocument();
    expect(screen.queryByText('当前没有未保存的反馈草稿。')).not.toBeInTheDocument();
  });
  it('keeps a retry entry on load failure and hides it after an empty recovery', async () => {
    const list = vi.fn().mockRejectedValueOnce(new Error('暂时无法加载草稿')).mockResolvedValueOnce([]);
    render(<Harness taskActions={{ listFeedbackDraftTasks: list }} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('暂时无法加载草稿');
    fireEvent.click(screen.getByRole('button', { name: '刷新草稿' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: '未保存反馈草稿' })).not.toBeInTheDocument());
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('offers an empty-state entry and saves a trimmed feedback for a selected student', async () => {
    render(<Harness />);
    fireEvent.click(screen.getAllByRole('button', { name: '新建反馈' })[0]);
    fireEvent.change(screen.getByLabelText('选择学生'), { target: { value: 's2' } });
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: '  课后反馈  ' } });
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '第一段\n\n第二段' } });
    fireEvent.submit(screen.getByRole('dialog').querySelector('form') as HTMLFormElement);
    await screen.findByText('课后反馈');
    expect(screen.getByText(/第一段/)).toBeInTheDocument();
    expect(screen.getByText(/王浩然 ·/)).toBeInTheDocument();
    expect(screen.getByText('草稿', { selector: '[data-slot="badge"]' })).toBeInTheDocument();
  });

  it('rejects blank student, title, or body without saving', () => {
    render(<Harness />);
    fireEvent.click(screen.getAllByRole('button', { name: '新建反馈' })[0]);
    fireEvent.submit(screen.getByRole('dialog').querySelector('form') as HTMLFormElement);
    expect(screen.getByRole('alert')).toHaveTextContent('不能为空');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('formats generated evidence window as readable Shanghai dates', async () => {
    const create = vi.fn().mockResolvedValue({ replayed: false, task: generatedTask() });
    render(<Harness taskActions={{ createFeedbackDraftTask: create }} />);
    fireEvent.click(screen.getAllByRole('button', { name: '新建反馈' })[0]);
    fireEvent.change(screen.getByLabelText('选择学生'), { target: { value: 's2' } });
    fireEvent.click(screen.getByRole('button', { name: '生成反馈' }));
    expect(await screen.findByLabelText('反馈生成依据')).toHaveTextContent(/范围 2026年8月18日 至 2026年9月17日/u);
    expect(screen.queryByText(/T17:28:13/)).not.toBeInTheDocument();
  });

  it('carries the confirmed record into the feedback draft and scopes generation to it', async () => {
    location.hash = '#/feedback?studentId=s2&recordId=record-1';
    const create = vi.fn().mockResolvedValue({ replayed: false, task: generatedTask() });
    render(<Harness taskActions={{ createFeedbackDraftTask: create }} />);
    fireEvent.click(screen.getAllByRole('button', { name: '新建反馈' })[0]);
    expect(screen.getByLabelText('选择学生')).toHaveValue('s2');
    expect(screen.getByText('已带入刚核对的教学记录。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '生成反馈' }));
    await screen.findByLabelText('反馈生成依据');
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ studentId: 's2', recordIds: ['record-1'], clientRequestId: expect.any(String) }));
  });

  it('opens the saved evidence snapshot so the teacher can review the source', async () => {
    const loadSnapshot = vi.fn().mockResolvedValue({
      feedbackId: 'f1', windowStart: '2026-09-01T00:00:00Z', windowEnd: '2026-09-02T00:00:00Z', assembledAt: '2026-09-02T08:00:00Z',
      evidence: [{ id: 'record-1', type: 'record' as const, occurredAt: '2026-09-01T08:00:00Z', category: 'lesson_observation', summary: '主动验算', examName: null, subject: '数学', score: null, fullScore: null, previousScore: null }],
    });
    render(<EvidenceHarness loadSnapshot={loadSnapshot} />);
    fireEvent.click(screen.getByRole('button', { name: '查看依据' }));
    expect(await screen.findByRole('list', { name: '反馈依据列表' })).toBeInTheDocument();
    expect(screen.getByText('主动验算')).toBeInTheDocument();
    expect(screen.getByText(/科目：数学/)).toBeInTheDocument();
    expect(loadSnapshot).toHaveBeenCalledTimes(1);
  });

  it('restores a failed server task, preserves its input, and starts a new retry after a failed receipt', async () => {
    const failed = (version: number): FeedbackDraftTask => ({
      id: 'task-failed', studentId: 's2', status: 'failed', version, attemptCount: version, retryable: true,
      request: { studentId: 's2', title: '原始标题', content: '原始正文' }, draft: null, generation: null,
      error: { code: 'MODEL_UNAVAILABLE', message: '模型暂不可用' }, savedFeedbackId: null,
      createdAt: '2026-09-20T08:00:00Z', updatedAt: '2026-09-20T08:00:00Z',
    });
    const retry = vi.fn()
      .mockResolvedValueOnce({ task: failed(2), replayed: false })
      .mockResolvedValueOnce({ task: { ...failed(3), status: 'succeeded', retryable: false, draft: { title: '新标题', content: '新正文' }, generation: { lessonIds: [], rationale: '已完成' } }, replayed: false });
    render(<Harness taskActions={{ listFeedbackDraftTasks: vi.fn().mockResolvedValue([failed(1)]), retryFeedbackDraftTask: retry }} />);
    fireEvent.click(await screen.findByRole('button', { name: '继续编辑' }));
    expect(screen.getByDisplayValue('原始正文')).toBeInTheDocument();
    expect(screen.getByLabelText('选择学生')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '重试生成' }));
    await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: '重试生成' }));
    await waitFor(() => expect(retry).toHaveBeenCalledTimes(2));
    expect(retry.mock.calls[0][1].clientRequestId).not.toBe(retry.mock.calls[1][1].clientRequestId);
    expect(screen.getByDisplayValue('新正文')).toBeInTheDocument();
  });

  it('blocks formal save from a running task and keeps pure manual feedback compatible', async () => {
    const running: FeedbackDraftTask = { id: 'task-running', studentId: 's2', status: 'running', version: 1, attemptCount: 1, retryable: false, request: { studentId: 's2', title: '处理中', content: '等待结果' }, draft: null, generation: null, error: null, savedFeedbackId: null, createdAt: '2026-09-20T08:00:00Z', updatedAt: '2026-09-20T08:00:00Z' };
    render(<Harness taskActions={{ listFeedbackDraftTasks: vi.fn().mockResolvedValue([running]) }} />);
    fireEvent.click(await screen.findByRole('button', { name: '继续编辑' }));
    expect(screen.getByRole('status')).toHaveTextContent('正在由服务端生成反馈');
    expect(screen.getByRole('button', { name: '保存草稿' })).toBeDisabled();
  });

  it('keeps teacher edits when a running-task poll returns a server result', async () => {
    const running: FeedbackDraftTask = { id: 'task-poll', studentId: 's2', status: 'running', version: 1, attemptCount: 1, retryable: false, request: { studentId: 's2', title: '处理中', content: '等待结果' }, draft: null, generation: null, error: null, savedFeedbackId: null, createdAt: '2026-09-20T08:00:00Z', updatedAt: '2026-09-20T08:00:00Z' };
    let resolvePoll!: (task: FeedbackDraftTask) => void;
    const poll = vi.fn(() => new Promise<FeedbackDraftTask>((resolve) => { resolvePoll = resolve; }));
    render(<Harness taskActions={{ listFeedbackDraftTasks: vi.fn().mockResolvedValue([running]), getFeedbackDraftTask: poll, updateFeedbackDraftTask: vi.fn() }} />);
    fireEvent.click(await screen.findByRole('button', { name: '继续编辑' }));
    await waitFor(() => expect(poll).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: '教师正在修改的标题' } });
    resolvePoll({ ...running, status: 'succeeded', version: 2, draft: { title: '服务端生成标题', content: '服务端生成正文' }, generation: { lessonIds: [], rationale: '生成完成' } });
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
    expect(screen.getByDisplayValue('教师正在修改的标题')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '暂存修改' })).toBeInTheDocument();
  });
});

function generatedTask(): FeedbackDraftTask {
  return {
    id: 'task-generated', studentId: 's2', status: 'succeeded', version: 2, attemptCount: 1, retryable: false,
    request: { studentId: 's2' }, draft: { title: '课堂进展', content: '小雨主动验算，下一次继续保持。' },
    generation: { lessonIds: ['lesson-1'], rationale: '使用具体课堂行为。', evidence: [{ id: 'record-1', type: 'record', occurredAt: '2026-09-14T08:00:00Z', category: 'lesson_observation', summary: '主动验算', examName: null, subject: null, score: null, fullScore: null, previousScore: null }], windowStart: '2026-08-17T17:28:13.335Z', windowEnd: '2026-09-16T17:28:13.335Z' },
    error: null, savedFeedbackId: null, createdAt: '2026-09-16T17:28:13.335Z', updatedAt: '2026-09-16T17:28:13.335Z',
  };
}
