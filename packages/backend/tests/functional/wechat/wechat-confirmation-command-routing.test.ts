import { describe, expect, it, vi } from 'vitest';
import { ok } from '@teacher-platform/contracts';
import { createWechatAgentLoop } from '../../../src/features/wechat/agent-loop.js';
import type { AgentConverseUseCase } from '../../../src/app/use-cases/agent-converse/index.js';
import type { NormalizedInboundMessage, WechatConfirmationCommandPort } from '../../../src/features/wechat/index.js';

function message(text: string, conversationType: 'private' | 'group' = 'private'): NormalizedInboundMessage {
  return { channel: 'wechat', externalMessageId: `msg-${text}`, fromExternalUserId: 'wx-private', conversationType, messageType: 'text', text };
}

function commands(overrides: Partial<WechatConfirmationCommandPort> = {}): WechatConfirmationCommandPort {
  return {
    listPending: overrides.listPending ?? (async () => ok([])),
    confirm: overrides.confirm ?? (async () => ok({ summary: '已保存', references: [{ type: 'Memo', id: 'memo-safe-id' }] })),
    readResult: overrides.readResult ?? (async () => ok({ summary: '已保存', references: [{ type: 'Memo', id: 'memo-safe-id' }] })),
    ...(overrides.resolvePresentedSelection ? { resolvePresentedSelection: overrides.resolvePresentedSelection } : {}),
  };
}

function createLoop(commandPort: WechatConfirmationCommandPort, reply = '请核对。') {
  const agent = { execute: vi.fn(async input => ok({ conversationId: input.conversationId, reply,
    executionId: 'execution-1', status: 'succeeded' })) } as unknown as AgentConverseUseCase;
  const loop = createWechatAgentLoop({ agentConverse: agent,
    conversationResolver: { resolveForMessage: vi.fn(async () => ok('conversation-1')) },
    confirmationCommands: commandPort });
  return { loop, agent };
}

describe('D07 WeChat private confirmation command routing', () => {
  it('adds a deterministic operation reference when a message creates a pending action', async () => {
    const port = commands({ listPending: vi.fn().mockResolvedValueOnce(ok([])).mockResolvedValueOnce(ok([
      { pendingActionId: 'pending-123456', summary: '将为合成学生新增一条教学记录' },
    ])) });
    const { loop, agent } = createLoop(port);
    const result = await loop.execute({ teacherId: 'teacher-1', message: message('新增教学记录'), botId: 'bot-1' });
    expect(result.ok && result.value.reply).toContain('确认 pending-123456');
    expect(agent.execute).toHaveBeenCalledTimes(1);
  });

  it('confirms only the exact operation reference and returns its receipt without invoking the model', async () => {
    const confirm = vi.fn(async () => ok({ summary: '备忘已保存', references: [{ type: 'Memo', id: 'memo-result-1' }] }));
    const { loop, agent } = createLoop(commands({ confirm }));
    const result = await loop.execute({ teacherId: 'teacher-1', message: message('确认 pending-123456') });
    expect(result.ok && result.value.reply).toContain('备忘已保存');
    expect(confirm).toHaveBeenCalledWith({ teacherId: 'teacher-1', conversationId: 'conversation-1', pendingActionId: 'pending-123456' });
    expect(agent.execute).not.toHaveBeenCalled();
  });

  it('allows read-only receipt lookup and rejects bare confirmations and groups', async () => {
    const readResult = vi.fn(async () => ok({ summary: '备忘已保存', references: [{ type: 'Memo', id: 'memo-result-1' }] }));
    const confirm = vi.fn();
    const { loop, agent } = createLoop(commands({ confirm, readResult }));
    const read = await loop.execute({ teacherId: 'teacher-1', message: message('查看 pending-123456') });
    const bare = await loop.execute({ teacherId: 'teacher-1', message: message('确认') });
    const group = await loop.execute({ teacherId: 'teacher-1', message: message('确认 pending-123456', 'group') });
    expect(read.ok && read.value.reply).toContain('操作结果');
    expect(readResult).toHaveBeenCalledTimes(1);
    expect(bare.ok && bare.value.reply).toContain('没有可直接确认的已展示事项');
    expect(group.ok && group.value.reply).toContain('微信群消息不支持');
    expect(confirm).not.toHaveBeenCalled();
    expect(agent.execute).not.toHaveBeenCalled();
  });
  it('routes a bare confirmation through the delivered selection without a model request', async () => {
    const confirm = vi.fn(async () => ok({ summary: '已保存', references: [] }));
    const resolvePresentedSelection = vi.fn(async () => ok({ pendingActionId: 'pending-presented' }));
    const { loop, agent } = createLoop(commands({ confirm, resolvePresentedSelection }));
    const result = await loop.execute({ teacherId: 'teacher-1', message: message('确认') });
    expect(result.ok && result.value.reply).toContain('已确认并完成');
    expect(resolvePresentedSelection).toHaveBeenCalledWith({ teacherId: 'teacher-1', conversationId: 'conversation-1', externalConversationId: 'wx-private', externalMessageId: 'msg-确认' });
    expect(confirm).toHaveBeenCalledWith({ teacherId: 'teacher-1', conversationId: 'conversation-1', pendingActionId: 'pending-presented' });
    expect(agent.execute).not.toHaveBeenCalled();
  });

  it('can recover a proposal reference from the bound private thread after an outbound failure', async () => {
    const port = commands({ listPending: vi.fn(async () => ok([
      { pendingActionId: 'pending-123456', summary: '将更新合成备忘' },
    ])) });
    const { loop, agent } = createLoop(port);
    const result = await loop.execute({ teacherId: 'teacher-1', message: message('待确认') });
    expect(result.ok && result.value.reply).toContain('确认 pending-123456');
    expect(agent.execute).not.toHaveBeenCalled();
  });
});
