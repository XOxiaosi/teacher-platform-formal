import { describe, expect, it, vi } from 'vitest';
import { err, ok } from '@teacher-platform/contracts';
import { createWechatConfirmationCommands } from '../../../src/app/teaching-runtime/wechat-confirmation-commands.js';

const pending = (status: string, conversationId = 'conversation-1') => ({
  pendingAction: { id: 'pending-123456', teacherId: 'teacher-1', conversationId, status,
    afterSummary: '将更新合成备忘', beforeSummary: null, actionName: 'memos.updateStatus', target: { type: 'Memo', id: 'memo-1' } },
  actionToken: 'opaque-signed-token',
});

describe('WeChat D07 confirmation commands', () => {
  it('lists only active pending actions in the requested private conversation', async () => {
    const listPendingForConversation = vi.fn(async () => ok([{
      id: 'pending-123456', afterSummary: '将更新合成备忘',
    }] as never));
    const commands = createWechatConfirmationCommands({
      pendingActions: { getPendingAction: vi.fn(), listPendingForConversation } as never,
      confirmPendingAction: { confirm: vi.fn() } as never,
      clock: { now: async () => ok(new Date('2030-01-01T00:00:00Z')) } as never,
    });
    expect(await commands.listPending({ teacherId: 'teacher-1', conversationId: 'conversation-1' })).toEqual(ok([
      { pendingActionId: 'pending-123456', summary: '将更新合成备忘' },
    ]));
    expect(listPendingForConversation).toHaveBeenCalledWith({ teacherId: 'teacher-1', conversationId: 'conversation-1',
      activeAt: new Date('2030-01-01T00:00:00Z'), limit: 20 });
  });

  it('confirms through the signed token only after matching conversation ownership', async () => {
    const confirm = vi.fn(async () => ok({ result: { summary: '备忘已更新', references: [{ type: 'Memo', id: 'memo-1' }] } } as never));
    const commands = createWechatConfirmationCommands({
      pendingActions: { getPendingAction: async () => ok(pending('pending')) } as never,
      confirmPendingAction: { confirm } as never,
      clock: { now: async () => ok(new Date()) } as never,
    });
    const result = await commands.confirm({ teacherId: 'teacher-1', conversationId: 'conversation-1', pendingActionId: 'pending-123456' });
    expect(result).toEqual(ok({ summary: '备忘已更新', references: [{ type: 'Memo', id: 'memo-1' }] }));
    expect(confirm).toHaveBeenCalledWith({ teacherId: 'teacher-1', pendingActionId: 'pending-123456',
      actionToken: 'opaque-signed-token', source: 'wechat' });
  });

  it('rejects cross-conversation references and never executes a read request for a pending action', async () => {
    const confirm = vi.fn();
    const commands = createWechatConfirmationCommands({
      pendingActions: { getPendingAction: async () => ok(pending('pending', 'another-conversation')) } as never,
      confirmPendingAction: { confirm } as never,
      clock: { now: async () => ok(new Date()) } as never,
    });
    const crossConversation = await commands.confirm({ teacherId: 'teacher-1', conversationId: 'conversation-1', pendingActionId: 'pending-123456' });
    expect(crossConversation.ok).toBe(false);
    const pendingRead = await commands.readResult({ teacherId: 'teacher-1', conversationId: 'another-conversation', pendingActionId: 'pending-123456' });
    expect(pendingRead).toEqual(err(expect.objectContaining({ message: '该操作尚未完成，当前没有可回看的结果' })));
    expect(confirm).not.toHaveBeenCalled();
  });
});
