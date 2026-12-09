import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AssistantWorkspace } from './AssistantWorkspace';
import { detail, makeTransport, userTurn } from './assistant-test-support';

const api = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn(), turns: vi.fn() }));
vi.mock('../../api/conversations', () => ({
  listConversations: api.list, getConversation: api.detail, listConversationTurns: api.turns,
}));
vi.mock('./useAssistantMessages', () => ({ useAssistantMessages: () => ({ messages: {}, send: vi.fn() }) }));

beforeEach(() => {
  vi.clearAllMocks();
  api.list.mockResolvedValue({ items: [detail()], nextCursor: null });
  api.detail.mockImplementation((_teacher: string, id: string) => Promise.resolve({ conversation: detail(id) }));
  api.turns.mockResolvedValue({ items: [], previousCursor: null });
});
afterEach(() => vi.useRealTimers());

describe('assistant persistent chat layout', () => {
  it('shows only the teaching assistant brand and a fixed composer, with no session controls or internal labels', async () => {
    render(<AssistantWorkspace teacherId="teacher-a" />);
    await screen.findByLabelText('教学助手对话');
    expect(screen.getByText('教学助手')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /历史|新建|归档|会话/ })).not.toBeInTheDocument();
    expect(screen.queryByText('我')).not.toBeInTheDocument();
    expect(screen.queryByText(/思考|工具调用|处理过程|处理中|已处理|未完成/)).not.toBeInTheDocument();
    const composer = await screen.findByLabelText('交给教学助手的工作');
    expect(composer).toBeInTheDocument();
    fireEvent.change(composer, { target: { value: '这是一条草稿' } });
    expect(screen.getByRole('button', { name: '发送' })).toBeInTheDocument();
    expect(api.list).toHaveBeenCalledWith('teacher-a', { status: 'active' });
  });

  it('reuses the most recently updated active conversation without creating another', async () => {
    api.list.mockResolvedValue({ items: [detail('latest'), detail('older')], nextCursor: null });
    render(<AssistantWorkspace teacherId="teacher-a" />);
    await waitFor(() => expect(api.detail).toHaveBeenCalledWith('teacher-a', 'latest'));
    expect(api.detail).not.toHaveBeenCalledWith('teacher-a', 'older');
  });

  it('keeps the message region keyboard focusable and hides its scrollbar after scrolling stops', async () => {
    const view = render(<AssistantWorkspace teacherId="teacher-a" />);
    const messages = await screen.findByRole('region', { name: '聊天消息' });
    expect(messages).toHaveAttribute('tabindex', '0');
    messages.focus();
    expect(messages).toHaveFocus();
    vi.useFakeTimers();
    fireEvent.scroll(messages);
    expect(messages).toHaveClass('is-scrolling');
    act(() => vi.advanceTimersByTime(600));
    fireEvent.scroll(messages);
    act(() => vi.advanceTimersByTime(600));
    expect(messages).toHaveClass('is-scrolling');
    act(() => vi.advanceTimersByTime(300));
    expect(messages).not.toHaveClass('is-scrolling');
    fireEvent.scroll(messages);
    view.unmount();
    act(() => vi.runOnlyPendingTimers());
  });

  it.each(['queued', 'running'] as const)('shows one honest processing indicator for a %s task without exposing its internal summary', async status => {
    const transport = makeTransport();
    transport.getTasks.mockResolvedValue([{ id: 'task-a', status, summary: 'tool_result: private query, 75%' }]);
    render(<AssistantWorkspace teacherId="teacher-a" transport={transport} />);
    expect(await screen.findByText('正在处理，请稍候…')).toBeInTheDocument();
    expect(screen.getAllByText('正在处理，请稍候…')).toHaveLength(1);
    expect(screen.queryByText(/tool_result|private query|75%/)).not.toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('keeps task steps collapsed by default and lists only saved artifacts for the conversation', async () => {
    const transport = makeTransport();
    api.turns.mockResolvedValue({ previousCursor: null, items: [
      { ...userTurn('question', '做一份学情报告'), executionId: 'execution-1' },
      { id: 'old-reply', kind: 'assistant', content: '已部分保存，接着处理。', executionId: 'execution-1', createdAt: '2026-09-15T12:00:01Z', references: [] },
      { id: 'saved', kind: 'tool', status: 'success', executionId: 'execution-1', eventKind: 'agent_auto_save_result',
        toolName: 'content.save', sideEffect: 'create', createdAt: '2026-09-15T12:00:02Z',
        resultSummary: '教学内容已保存', references: [], artifact: { kind: 'document', id: 'report-1', title: '力与运动讲评', version: 3, hasPresentation: true } },
      { id: 'failed', kind: 'tool', status: 'failed', createdAt: '2026-09-15T12:00:03Z',
        artifact: { kind: 'feedback', id: 'bad-draft', title: '未保存的反馈' } },
    ] });
    transport.getTasks.mockResolvedValue([{ id: 'task-1', executionId: 'execution-1', status: 'running', summary: '' }]);
    transport.getTaskEvents.mockResolvedValue({ nextSeq: null, items: [{
      taskId: 'task-1', executionId: 'execution-1', eventKey: 'step-1', seq: 1, eventKind: 'step_started', role: 'tool',
      content: 'private_tool_args', step: { id: 'step-id', label: '统计学生学情', status: 'running' },
    }] });
    render(<AssistantWorkspace teacherId="teacher-a" transport={transport} />);
    expect((await screen.findByText('处理过程')).closest('details')).not.toHaveAttribute('open');
    expect(screen.getByText('正在处理 · 统计学生学情')).toBeInTheDocument();
    expect(screen.queryByText('private_tool_args')).not.toBeInTheDocument();
    const sidebar = within(screen.getByRole('complementary', { name: '本次对话产物' }));
    expect(sidebar.getByRole('link', { name: '力与运动讲评' })).toHaveAttribute('href', '#/results?documentId=report-1&version=3');
    expect(sidebar.getByRole('button', { name: 'PPT' })).toBeInTheDocument();
    expect(sidebar.queryByText('未保存的反馈')).not.toBeInTheDocument();
  });
});
