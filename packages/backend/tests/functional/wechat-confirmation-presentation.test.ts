import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { err, notFound, ok } from '@teacher-platform/contracts';
import { createIsolatedPostgres, type IsolatedPostgres } from '../helpers/isolated-postgres.js';
import { createFieldCipher, loadEncryptionKey } from '../../src/shared/field-encryption/index.js';
import { createPendingActionService, createActionTokenSigner } from '../../src/features/pending-action/index.js';
import { createChannelMessageService } from '../../src/features/wechat/channel-message-service.js';
import { createWechatOutboundSender } from '../../src/features/wechat/outbound.js';
import { createWechatConfirmationPresentation } from '../../src/features/wechat/wechat-confirmation-presentation.js';
import { createWechatConfirmationCommands } from '../../src/app/teaching-runtime/wechat-confirmation-commands.js';

// Shared channel receipts and teacher business actions deliberately use separate
// databases, matching production routing rather than masking it with one client.
let shared: IsolatedPostgres;
let business: IsolatedPostgres;
let channelDb: PrismaClient;
let teacherDb: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
beforeAll(async () => {
  shared = await createIsolatedPostgres();
  business = await createIsolatedPostgres();
  channelDb = shared.prisma;
  teacherDb = business.prisma;
});
afterAll(async () => { await business?.cleanup(); await shared?.cleanup(); });

async function setup() {
  const teacher = await channelDb.teacherRegistry.create({ data: {
    email: `${randomUUID()}@example.test`, passwordHash: 'synthetic', displayName: '合成教师',
  } });
  const conversation = await teacherDb.conversation.create({ data: { teacherId: teacher.id } });
  const externalConversationId = `wx-${randomUUID()}`;
  const binding = await channelDb.channelIdentity.create({ data: {
    teacherId: teacher.id, platform: 'wechat', externalUserId: externalConversationId,
  } });
  // Formal DSH resolver uses the teacher's current conversation, no legacy mapping.
  const input = { teacherId: teacher.id, conversationId: conversation.id, externalConversationId,
    channelIdentityId: binding.id, externalMessageId: '' };
  const pendingActions = createPendingActionService({ prisma: teacherDb, cipher,
    actionTokenSigner: createActionTokenSigner({ secret: 'synthetic-confirmation-secret-for-test-only' }),
    conversationOwner: { getOwnedConversation: async candidate => {
      const row = await teacherDb.conversation.findFirst({ where: { id: candidate.conversationId, teacherId: candidate.teacherId } });
      return row ? ok({ id: row.id, status: row.status }) : err(notFound('会话不存在'));
    } },
  });
  const provider = createWechatConfirmationPresentation({ prisma: channelDb, getClient: async () => teacherDb, cipher });
  const confirm = vi.fn(async () => ok({ result: { summary: '合成确认回执', references: [] } } as never));
  const clock = { now: async () => ok(new Date()) };
  const commands = createWechatConfirmationCommands({ pendingActions, presentedActionIds: provider,
    confirmPendingAction: { confirm }, clock });
  async function action(summary = '将保存合成教学记录：电学第一课') {
    const result = await pendingActions.createPendingAction({ teacherId: teacher.id, conversationId: conversation.id,
      toolCallId: randomUUID(), actionName: 'assistant.intent', target: { type: 'Memo', id: randomUUID() },
      parameters: {}, beforeSummary: null, afterSummary: summary });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) throw new Error('fixture create action failed');
    return result.value.pendingAction;
  }
  let sequence = 0;
  async function deliver(text: string, failAt = -1, identity = binding.id) {
    const correlationId = randomUUID();
    const receivedAt = new Date(Date.now() + sequence++ * 3000);
    await channelDb.channelMessage.create({ data: { teacherId: teacher.id, channelIdentityId: identity,
      channel: 'wechat', externalMessageId: correlationId, fromExternalUserId: externalConversationId,
      contentText: '合成输入', status: 'processed', createdAtTs: receivedAt } });
    let calls = 0;
    const outbound = createWechatOutboundSender({ channelMessageService: createChannelMessageService({ prisma: channelDb }),
      clock: { now: async () => ok(new Date(receivedAt.getTime() + 500)) }, maxTextLength: 180, adapter: { send: async () => calls++ === failAt
        ? err({ code: 'INTERNAL_ERROR', message: '合成发送失败' }) : ok({ messageId: randomUUID() }) } });
    const result = await outbound.sendReply({ teacherId: teacher.id, channelIdentityId: identity,
      correlationId, targetExternalUserId: externalConversationId, text });
    input.externalMessageId = randomUUID();
    await channelDb.channelMessage.create({ data: { teacherId: teacher.id, channelIdentityId: binding.id,
      channel: 'wechat', externalMessageId: input.externalMessageId, fromExternalUserId: externalConversationId,
      contentText: '确认', status: 'processing', createdAtTs: new Date(receivedAt.getTime() + 1000) } });
    return { correlationId, result };
  }
  const card = (id: string, summary: string) => `待确认\n${summary}\n操作附注：确认 ${id}`;
  return { input, binding, action, deliver, card, provider, commands, confirm };
}

describe('delivered WeChat confirmation presentation with routed PostgreSQL', () => {
  it('resolves a fully delivered multipart card and confirms its signed revision without a model', async () => {
    const s = await setup();
    const action = await s.action('合成教学记录。'.repeat(100));
    const sent = await s.deliver(s.card(action.id, action.afterSummary));
    expect(sent.result.ok).toBe(true);
    expect(await s.provider(s.input)).toEqual(ok([action.id]));
    const selection = await s.commands.resolvePresentedSelection!(s.input);
    expect(selection).toEqual(ok({ pendingActionId: action.id }));
    expect(await s.commands.confirm({ ...s.input, pendingActionId: action.id })).toEqual(ok({ summary: '合成确认回执', references: [] }));
    expect(s.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ teacherId: s.input.teacherId,
      pendingActionId: action.id, source: 'wechat', actionToken: expect.any(String) }));
  });

  it('rejects failed, missing and noncontiguous parts of a newer card without falling back', async () => {
    const s = await setup();
    const action = await s.action('合成教学记录。'.repeat(100));
    await s.deliver(s.card(action.id, action.afterSummary));
    const failed = await s.deliver(s.card(action.id, action.afterSummary), 1);
    expect(failed.result.ok).toBe(false);
    expect(await s.provider(s.input)).toEqual(ok([]));
    const incomplete = await s.deliver(s.card(action.id, action.afterSummary));
    await channelDb.channelMessage.delete({ where: { channel_externalMessageId: {
      channel: 'wechat', externalMessageId: `out:${incomplete.correlationId}:1`,
    } } });
    expect(await s.provider(s.input)).toEqual(ok([]));
    expect(s.confirm).not.toHaveBeenCalled();
  });

  it('requires the current identity, active teacher conversation and teacher ownership without legacy mapping', async () => {
    const s = await setup(); const action = await s.action();
    await s.deliver(s.card(action.id, action.afterSummary), -1, 'old-binding');
    expect(await s.provider(s.input)).toEqual(ok([]));
    await s.deliver(s.card(action.id, action.afterSummary));
    expect(await s.provider({ ...s.input, channelIdentityId: undefined })).toEqual(ok([]));
    expect(await s.provider({ ...s.input, teacherId: 'other-teacher' })).toEqual(ok([]));
    expect(await s.provider({ ...s.input, conversationId: 'other-conversation' })).toEqual(ok([]));
    await teacherDb.conversation.update({ where: { id: s.input.conversationId }, data: { status: 'archived' } });
    expect(await s.provider(s.input)).toEqual(ok([]));
  });

  it('requires the entire stored summary and rejects a foreign action reference', async () => {
    const s = await setup(); const action = await s.action();
    await s.deliver(s.card(action.id, action.afterSummary.slice(0, 8)));
    expect(await s.provider(s.input)).toEqual(ok([]));
    const other = await setup(); const foreign = await other.action();
    await s.deliver(s.card(foreign.id, foreign.afterSummary));
    expect(await s.provider(s.input)).toEqual(ok([]));
  });

  it('does not confirm an old displayed revision after replacement; allows the new displayed card', async () => {
    const s = await setup(); const old = await s.action();
    await s.deliver(s.card(old.id, old.afterSummary));
    await teacherDb.pendingAction.update({ where: { id: old.id }, data: { status: 'cancelled' } });
    const fresh = await s.action('更正后的合成教学记录');
    expect(await s.commands.resolvePresentedSelection!(s.input)).toEqual(ok(null));
    await s.deliver(s.card(fresh.id, fresh.afterSummary));
    expect(await s.commands.resolvePresentedSelection!(s.input)).toEqual(ok({ pendingActionId: fresh.id }));
  });

  it('permits receipt replay of the same consumed card and rejects a cancelled card', async () => {
    const s = await setup(); const action = await s.action();
    await s.deliver(s.card(action.id, action.afterSummary));
    await teacherDb.pendingAction.update({ where: { id: action.id }, data: { status: 'consumed' } });
    expect(await s.commands.resolvePresentedSelection!(s.input)).toEqual(ok({ pendingActionId: action.id }));
    await teacherDb.pendingAction.update({ where: { id: action.id }, data: { status: 'cancelled' } });
    expect(await s.commands.resolvePresentedSelection!(s.input)).toEqual(ok(null));
  });

  it('ignores complete ordinary responses but blocks any uncertain delivery until the full card is resent', async () => {
    const s = await setup(); const action = await s.action();
    await s.deliver(s.card(action.id, action.afterSummary));
    await s.deliver('查询待确认列表暂时失败，请稍后重试。');
    expect(await s.commands.resolvePresentedSelection!(s.input)).toEqual(ok({ pendingActionId: action.id }));
    await s.deliver('普通的首片，尚不包含任何卡片标记。'.repeat(50), 1);
    expect(await s.commands.resolvePresentedSelection!(s.input)).toEqual(ok(null));
    await s.deliver(s.card(action.id, action.afterSummary));
    expect(await s.commands.resolvePresentedSelection!(s.input)).toEqual(ok({ pendingActionId: action.id }));
  });

  it('rejects delivery completed after the confirmation input instead of falling back to an older card', async () => {
    const s = await setup(); const action = await s.action();
    await s.deliver(s.card(action.id, action.afterSummary));
    const latest = await s.deliver(s.card(action.id, action.afterSummary));
    const incoming = await channelDb.channelMessage.findUniqueOrThrow({ where: {
      channel_externalMessageId: { channel: 'wechat', externalMessageId: s.input.externalMessageId },
    } });
    await channelDb.channelMessage.updateMany({ where: { externalMessageId: { startsWith: `out:${latest.correlationId}:` } },
      data: { processedAtTs: new Date(incoming.createdAtTs.getTime() + 1) } });
    expect(await s.provider(s.input)).toEqual(ok([]));
    expect(await s.provider({ ...s.input, externalMessageId: 'unknown-input' })).toEqual(ok([]));
  });
});
