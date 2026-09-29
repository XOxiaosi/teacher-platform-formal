import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AssistantWorkspace } from './AssistantWorkspace';
import { clearAssistantDrafts, readDraft } from './drafts';
import { detail, makeTransport, userTurn } from './assistant-test-support';

const api = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn(), turns: vi.fn() }));
vi.mock('../../api/conversations', () => ({
  listConversations: api.list, getConversation: api.detail, listConversationTurns: api.turns,
}));

beforeEach(() => {
  vi.clearAllMocks(); sessionStorage.clear(); clearAssistantDrafts('teacher-a');
  api.list.mockResolvedValue({ items: [detail('persistent')], nextCursor: null });
  api.detail.mockImplementation((_teacher: string, id: string) => Promise.resolve({ conversation: detail(id) }));
  api.turns.mockResolvedValue({ items: [userTurn('saved-user', '已保存的合成消息'), {
    id: 'saved-assistant', conversationId: 'persistent', kind: 'assistant', content: '对应的合成回复',
    createdAt: '2026-09-15T12:01:00Z', references: [],
  }], previousCursor: null });
});

describe('persistent conversation recovery', () => {
  it('collapses step failures and final failure into one explanation after reload', async () => {
    api.turns.mockResolvedValue({ items: [userTurn('scope-user', '合成请求'), ...['step-a', 'step-b', 'failure'].map(id => ({
      id, conversationId: 'persistent', taskId: 'failed-task', executionId: 'execution-a', kind: 'error',
      createdAt: '2026-09-15T12:01:00Z', stage: 'tool', error: { code: 'VALIDATION_ERROR', message: '参与名单与课程形式不一致' },
      retryable: false, retryAction: 'none', completedToolCallIds: [],
    }))], previousCursor: null });
    const transport = { ...makeTransport(), runtimeAvailability: 'available' as const };
    transport.getTasks.mockResolvedValue([{ id: 'failed-task', status: 'failed', summary: '' }]);
    render(<AssistantWorkspace teacherId="teacher-a" transport={transport} />);
    expect(await screen.findByText('本次有操作未完成：参与名单与课程形式不一致')).toBeInTheDocument();
    expect(screen.getAllByText(/参与名单与课程形式不一致/)).toHaveLength(1);
    expect(screen.queryByText(/没有生成回复/)).not.toBeInTheDocument();
    expect(screen.queryByText(/本次 AI 回复未完成/)).not.toBeInTheDocument();
  });
  it('keeps input while AI is unavailable, blocks click and Enter, and sends only after service recovers', async () => {
    const transport = { ...makeTransport(), runtimeAvailability: 'unavailable' as const };
    transport.sendMessage.mockResolvedValue({ accepted: true, task: { id: 'new-task', status: 'queued', summary: '' } });
    const refresh = vi.fn();
    const view = render(<AssistantWorkspace teacherId="teacher-a" transport={transport} onRuntimeRefresh={refresh} />);
    const input = await screen.findByLabelText('交给教学助手的工作');
    fireEvent.change(input, { target: { value: '请只回复连接正常' } });
    expect(screen.getByRole('button', { name: '发送' })).toBeDisabled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(transport.sendMessage).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('AI 服务暂不可用');
    fireEvent.click(screen.getByRole('button', { name: '重新检查' }));
    expect(refresh).toHaveBeenCalledTimes(1);
    view.rerender(<AssistantWorkspace teacherId="teacher-a" transport={{ ...transport, runtimeAvailability: 'available' }} />);
    expect(input).toHaveValue('请只回复连接正常');
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(transport.sendMessage).toHaveBeenCalledTimes(1));
  });

  it('shows unavailable saved work after reload without automatically resuming or resending it', async () => {
    const transport = { ...makeTransport(), runtimeAvailability: 'available' as const };
    transport.getTasks.mockResolvedValue([{ id: 'old-task', status: 'unavailable', summary: '', canResume: true }]);
    render(<AssistantWorkspace teacherId="teacher-a" transport={transport} />);
    expect(await screen.findByText(/恢复服务不会自动执行旧请求/)).toBeInTheDocument();
    expect(transport.resumeTask).not.toHaveBeenCalled();
    expect(transport.sendMessage).not.toHaveBeenCalled();
  });

  it('distinguishes a failed status check from an unavailable runtime before starting a conversation', async () => {
    api.list.mockResolvedValue({ items: [], nextCursor: null });
    const transport = { ...makeTransport(), runtimeAvailability: 'unavailable' as const, createConversation: vi.fn() };
    render(<AssistantWorkspace teacherId="teacher-a" transport={transport} runtimeCheckState="error" />);
    fireEvent.change(await screen.findByLabelText('交给教学助手的工作'), { target: { value: '保留这条输入' } });
    expect(screen.getByRole('alert')).toHaveTextContent('暂时无法检查 AI 服务');
    expect(screen.queryByText(/AI 服务暂不可用/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '发送' })).toBeDisabled();
    fireEvent.keyDown(screen.getByLabelText('交给教学助手的工作'), { key: 'Enter' });
    expect(transport.createConversation).not.toHaveBeenCalled();
    expect(transport.sendMessage).not.toHaveBeenCalled();
  });

  it('shows an execution failure even when the message itself was received successfully', async () => {
    const transport = makeTransport();
    transport.getTasks.mockResolvedValue([{ id: 'failed-task', status: 'failed', summary: 'private provider exception' }]);
    render(<AssistantWorkspace teacherId="teacher-a" transport={transport} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('本次 AI 回复未完成');
    expect(screen.queryByText('private provider exception')).not.toBeInTheDocument();
  });

  it('restores persisted teacher and assistant messages after remount without creating or sending again', async () => {
    const transport = makeTransport();
    const first = render(<AssistantWorkspace teacherId="teacher-a" transport={transport} />);
    expect(await screen.findByText('已保存的合成消息')).toBeInTheDocument();
    expect(await screen.findByText('对应的合成回复')).toBeInTheDocument();
    first.unmount();
    render(<AssistantWorkspace teacherId="teacher-a" transport={transport} />);
    expect(await screen.findByText('已保存的合成消息')).toBeInTheDocument();
    expect(await screen.findByText('对应的合成回复')).toBeInTheDocument();
    expect(screen.getAllByText('已保存的合成消息')).toHaveLength(1);
    expect(screen.getAllByText('对应的合成回复')).toHaveLength(1);
    expect(api.detail).toHaveBeenCalledTimes(2);
    expect('createConversation' in transport).toBe(false);
    expect(transport.sendMessage).not.toHaveBeenCalled();
  });

  it('retries an uncertain send with the same request id and preserves the unsent text until receipt', async () => {
    const transport = makeTransport();
    transport.sendMessage.mockRejectedValueOnce(new Error('simulated lost receipt'))
      .mockResolvedValue({ accepted: true, task: { id: 'synthetic-task', status: 'queued', summary: 'accepted' } });
    render(<AssistantWorkspace teacherId="teacher-a" transport={transport} />);
    fireEvent.change(await screen.findByLabelText('交给教学助手的工作'), { target: { value: '合成工作请求' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await screen.findByText(/尚未确认发送成功/);
    const originalRequest = transport.sendMessage.mock.calls[0]![0];
    expect(readDraft('teacher-a', 'persistent')).toMatchObject({ text: originalRequest.message, requestId: originalRequest.clientRequestId, awaitingReceipt: true });
    fireEvent.click(screen.getByRole('button', { name: '重试发送' }));
    await waitFor(() => expect(transport.sendMessage).toHaveBeenCalledTimes(2));
    expect(transport.sendMessage.mock.calls[1]![0]).toEqual(originalRequest);
    await waitFor(() => expect(screen.getByLabelText('交给教学助手的工作')).toHaveValue(''));
  });
});
