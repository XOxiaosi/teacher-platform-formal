import { describe, expect, it, vi } from 'vitest';
import { err, ok, validationError } from '@teacher-platform/contracts';
import { createWechatConfirmationCommands } from '../../../src/app/teaching-runtime/wechat-confirmation-commands.js';
import { formatTextChunks } from '../../../src/features/wechat/outbound.js';

const pending = (status: string, conversationId = 'conversation-1') => ({
  pendingAction: { id: 'pending-123456', teacherId: 'teacher-1', conversationId, status,
    afterSummary: '将更新合成备忘', beforeSummary: null, actionName: 'memos.updateStatus', target: { type: 'Memo', id: 'memo-1' } },
  actionToken: 'opaque-signed-token',
});

describe('WeChat D07 confirmation commands', () => {
  it.each(['name', 'grade'])('offers a mobile recovery path when an old student intent fails %s validation', async field => {
    const action = { ...pending('pending').pendingAction, actionName: 'assistant.intent',
      parameters: { toolName: 'students.create.prepare', args: { name: '学生甲' } } };
    const failure = validationError(field === 'grade' ? '请补充学生年级（1 至 40 字）' : '请补充学生姓名（1 至 80 字）', field);
    const confirm = vi.fn(async () => err(failure));
    const commands = createWechatConfirmationCommands({ pendingActions: { getPendingAction: async () => ok({ pendingAction: action, actionToken: 'synthetic-token' }) } as never,
      confirmPendingAction: { confirm } as never, clock: { now: async () => ok(new Date()) } as never });
    const result = await commands.confirm({ teacherId: 'teacher-1', conversationId: 'conversation-1', pendingActionId: action.id });
    expect(result).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR', field, message: expect.stringContaining(failure.message) } });
    if (!result.ok) {
      expect(result.error.message).toContain('当前对话直接回复');
      expect(result.error.message).toContain('姓名：学生甲，年级：高一');
      expect(result.error.message).toContain('新确认卡');
    }
    expect(confirm).toHaveBeenCalledOnce();
    expect(action.status).toBe('pending');
  });
  it.each([
    { actionName: 'assistant.intent', toolName: 'students.create.prepare', field: 'authorization' },
    { actionName: 'assistant.intent', toolName: 'students.updateProfile.prepare', field: 'grade' },
    { actionName: 'memos.updateStatus', toolName: 'students.create.prepare', field: 'grade' },
  ])('preserves unrelated confirmation failures: %j', async ({ actionName, toolName, field }) => {
    const action = { ...pending('pending').pendingAction, actionName, parameters: { toolName } };
    const failure = err(validationError('合成确认失败', field));
    const commands = createWechatConfirmationCommands({ pendingActions: { getPendingAction: async () => ok({ pendingAction: action, actionToken: 'synthetic-token' }) } as never,
      confirmPendingAction: { confirm: async () => failure } as never, clock: { now: async () => ok(new Date()) } as never });
    expect(await commands.confirm({ teacherId: 'teacher-1', conversationId: 'conversation-1', pendingActionId: action.id })).toEqual(failure);
  });
  it('requires complete delivery evidence and a unique current revision for natural confirmation', async () => {
    const action = pending('pending').pendingAction;
    const list = vi.fn(async () => ok([action]));
    const presented = vi.fn(async () => ok<string[]>([]));
    const confirm = vi.fn();
    const commands = createWechatConfirmationCommands({
      pendingActions: { getPendingAction: async () => ok(pending('pending')), listPendingForConversation: list } as never,
      confirmPendingAction: { confirm } as never, clock: { now: async () => ok(new Date()) } as never,
      presentedActionIds: presented,
    });
    const input = { teacherId: 'teacher-1', conversationId: 'conversation-1', externalConversationId: 'wx-1', externalMessageId: 'inbound-1' };
    expect(await commands.resolvePresentedSelection!(input)).toEqual(ok(null));
    presented.mockResolvedValue(ok(['pending-123456']));
    expect(await commands.resolvePresentedSelection!(input)).toEqual(ok({ pendingActionId: 'pending-123456' }));
    list.mockResolvedValue(ok([{ ...action, id: 'replacement-card' }]));
    expect(await commands.resolvePresentedSelection!(input)).toEqual(ok(null));
    list.mockResolvedValue(ok([action, { ...action, id: 'second-card' }]));
    expect(await commands.resolvePresentedSelection!(input)).toEqual(err(expect.objectContaining({ message: expect.stringContaining('多项') })));
    expect(confirm).not.toHaveBeenCalled();
    expect(presented).toHaveBeenCalledWith(input);
  });
  it('can replay the single delivered consumed action but never a cancelled or foreign action', async () => {
    const get = vi.fn(async () => ok(pending('consumed')));
    const commands = createWechatConfirmationCommands({
      pendingActions: { getPendingAction: get, listPendingForConversation: async () => ok([]) } as never,
      confirmPendingAction: { confirm: vi.fn() } as never, clock: { now: async () => ok(new Date()) } as never,
      presentedActionIds: async () => ok(['pending-123456']),
    });
    const input = { teacherId: 'teacher-1', conversationId: 'conversation-1', externalConversationId: 'wx-1', externalMessageId: 'inbound-1' };
    expect(await commands.resolvePresentedSelection!(input)).toEqual(ok({ pendingActionId: 'pending-123456' }));
    get.mockResolvedValue(ok(pending('cancelled')));
    expect(await commands.resolvePresentedSelection!(input)).toEqual(ok(null));
    get.mockResolvedValue(ok(pending('consumed', 'foreign')));
    expect(await commands.resolvePresentedSelection!(input)).toEqual(ok(null));
  });
  it('preserves a full AI intent across text chunks and confirms the exact signed revision without another model call', async () => {
    const summary = `AI理解：整理林安的记录\n${'原文：需要完整核对的合成内容。\n'.repeat(150)}最后一项：仅内部可见`;
    const action = { ...pending('pending').pendingAction, actionName: 'assistant.intent', afterSummary: summary };
    const confirm = vi.fn(async () => ok({ result: { summary: '已保存教学记录', references: [{ type: 'StudentRecord', id: 'record-synthetic' }] } } as never));
    const commands = createWechatConfirmationCommands({
      pendingActions: { getPendingAction: async () => ok({ pendingAction: action, actionToken: 'opaque-signed-token' }),
        listPendingForConversation: async () => ok([action]) } as never,
      confirmPendingAction: { confirm } as never, clock: { now: async () => ok(new Date()) } as never,
    });
    const items = await commands.listPending({ teacherId: 'teacher-1', conversationId: 'conversation-1' });
    expect(items).toEqual(ok([{ pendingActionId: 'pending-123456', summary }]));
    const chunks = formatTextChunks(summary, 1500);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.map(chunk => chunk.replace(/^\[\d+\/\d+\]\n/u, '')).join('')).toBe(summary);
    expect(confirm).not.toHaveBeenCalled();
    expect(await commands.confirm({ teacherId: 'teacher-1', conversationId: 'conversation-1', pendingActionId: 'pending-123456' }))
      .toEqual(ok({ summary: '已保存教学记录', references: [{ type: 'StudentRecord', id: 'record-synthetic' }] }));
    expect(confirm).toHaveBeenCalledExactlyOnceWith({ teacherId: 'teacher-1', pendingActionId: 'pending-123456',
      actionToken: 'opaque-signed-token', source: 'wechat' });
  });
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
