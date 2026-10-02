import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useConversation } from './useConversation';
import { detail, makeTransport, userTurn } from './assistant-test-support';

function setup() {
  const turns = vi.fn().mockResolvedValue({ items: [userTurn('turn-1', '原有消息')], previousCursor: null });
  const transport = { ...makeTransport(), conversationApi: {
    list: vi.fn(), create: vi.fn(), archive: vi.fn(), turns,
    detail: vi.fn().mockResolvedValue({ conversation: detail('one') }),
  } };
  return { turns, transport, ...renderHook(() => useConversation('teacher-a', 'one', transport)) };
}

describe('continuous conversation synchronization', () => {
  it('fills every page added by another device without duplicating saved messages', async () => {
    const s = setup();
    await waitFor(() => expect(s.result.current.busy).toBe(false));
    s.turns.mockResolvedValueOnce({ items: [userTurn('turn-5', '第五条'), userTurn('turn-6', '第六条')], previousCursor: 'turn-5' })
      .mockResolvedValueOnce({ items: [userTurn('turn-3', '第三条'), userTurn('turn-4', '第四条')], previousCursor: 'turn-3' })
      .mockResolvedValueOnce({ items: [userTurn('turn-1', '原有消息'), userTurn('turn-2', '第二条')], previousCursor: null });
    await act(() => s.result.current.refresh());
    expect(s.result.current.turns.map(turn => turn.id)).toEqual(['turn-1', 'turn-2', 'turn-3', 'turn-4', 'turn-5', 'turn-6']);
    expect(s.turns).toHaveBeenCalledWith('teacher-a', 'one', { before: 'turn-5' });
    expect(s.turns).toHaveBeenCalledWith('teacher-a', 'one', { before: 'turn-3' });
    expect(s.result.current.syncError).toBe('');
  });

  it('discovers another device’s completed task and its durable result while this device is idle', async () => {
    const s = setup();
    await waitFor(() => expect(s.result.current.tasksInitialized).toBe(true));
    s.transport.getTasks.mockResolvedValue([{ id: 'remote-task', status: 'succeeded', summary: '已完成', version: 2 }]);
    s.transport.getTaskEvents.mockResolvedValue({ items: [{ taskId: 'remote-task', seq: 1,
      eventKey: 'remote-receipt', eventKind: 'assistant_message', executionId: 'remote-execution',
      role: 'assistant', content: '另一端已保存的结果', createdAt: '2026-09-15T12:01:00Z' }], nextSeq: null });
    await act(() => s.result.current.refresh());
    expect(s.result.current.tasks).toHaveLength(1);
    expect(s.result.current.events).toMatchObject([{ eventKey: 'remote-receipt' }]);
    expect(s.transport.getTaskEvents).toHaveBeenCalledWith({ teacherId: 'teacher-a', conversationId: 'one', taskId: 'remote-task', afterSeq: undefined });
  });

  it('keeps the saved history and reports a gap when an intermediate page cannot be read', async () => {
    const s = setup();
    await waitFor(() => expect(s.result.current.busy).toBe(false));
    const lastSynced = s.result.current.lastSyncedAt;
    s.turns.mockResolvedValueOnce({ items: [userTurn('turn-5', '最新消息')], previousCursor: 'turn-5' })
      .mockRejectedValueOnce(new Error('synthetic network failure'));
    await act(() => s.result.current.refresh());
    expect(s.result.current.turns.map(turn => turn.id)).toEqual(['turn-1']);
    expect(s.result.current.syncError).toContain('自动重试');
    expect(s.result.current.lastSyncedAt).toBe(lastSynced);
  });
});
