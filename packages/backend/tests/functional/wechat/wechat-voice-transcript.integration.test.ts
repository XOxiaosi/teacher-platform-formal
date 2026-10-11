import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ok } from '@teacher-platform/contracts';
import { createDurableWechatReceiver, createRunInTeacherContext } from '../../../src/app/composition/wechat-assembly.js';
import { createConversationService } from '../../../src/features/conversation/index.js';
import { createWechatMediaReceiver } from '../../../src/features/wechat/ilink-media.js';
import { createDatabaseTrustedClock } from '../../../src/shared/trusted-clock/index.js';
import {
  channelMessageRowToInbound,
  createChannelConversationService,
  createChannelIdentityService,
  createChannelMessageService,
  createIlinkContextStore,
  createIlinkLongPollDriver,
  createIlinkOutboundAdapter,
  createInboundMessageService,
  createInMemoryMessageQueue,
  createWechatAgentLoop,
  createWechatConversationResolver,
  createWechatOutboundSender,
  ILINK_ENDPOINT_SEND_MESSAGE,
  type IlinkHttpClient,
  type QueuePort,
  type WechatProviderDriver,
} from '../../../src/features/wechat/index.js';

// The parser unit tests cannot prove the persisted channel/queue/outbound wiring.
// This suite uses the isolated PostgreSQL harness; only provider/model calls are synthetic.
const prisma = new PrismaClient();
const teacherIds: string[] = [];
const queues: QueuePort[] = [];
const drivers: WechatProviderDriver[] = [];
const transcript = '帮我查看合成学生明天的课程。\n只查询，不修改资料。';
const reply = '合成查询完成，没有课程安排。';
type AgentExecute = Parameters<typeof createWechatAgentLoop>[0]['agentConverse']['execute'];

beforeAll(() => {
  const sentinel = process.env.TEACHER_PLATFORM_ISOLATED_TEST_HARNESS ?? '';
  if (!/^teacher-platform-pg17:[a-f0-9]{64}$/u.test(sentinel)
    || process.env.TEACHER_PLATFORM_TEST_DATABASE !== '1') {
    throw new Error('Requires the isolated PostgreSQL test harness');
  }
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (!['postgresql:', 'postgres:'].includes(url.protocol) || url.hostname !== '127.0.0.1'
    || !/^\/teacher_platform_test_[a-f0-9]{12}$/u.test(url.pathname) || ['5432', '55432'].includes(url.port || '5432')) {
    throw new Error('Requires the harness database and nonproduction port');
  }
});

afterAll(async () => {
  await Promise.all(drivers.map(driver => driver.stop()));
  await Promise.all(queues.map(queue => queue.stop()));
  if (teacherIds.length) {
    const owned = { teacherId: { in: teacherIds } };
    const conversations = await prisma.conversation.findMany({ where: owned, select: { id: true } });
    await prisma.channelMessage.deleteMany({ where: owned });
    await prisma.channelConversation.deleteMany({ where: owned });
    await prisma.channelIdentity.deleteMany({ where: owned });
    await prisma.conversationTurn.deleteMany({ where: { conversationId: { in: conversations.map(item => item.id) } } });
    await prisma.conversation.deleteMany({ where: owned });
    await prisma.sessionStore.deleteMany({ where: owned });
    await prisma.teacherRegistry.deleteMany({ where: { id: { in: teacherIds } } });
  }
  await prisma.$disconnect();
});

async function fixture() {
  const suffix = randomUUID();
  const teacher = await prisma.teacherRegistry.create({
    data: { email: `voice-pipeline-${suffix}@example.test`, passwordHash: 'scrypt$synthetic$synthetic', displayName: '语音链路合成教师' },
  });
  teacherIds.push(teacher.id);
  const from = `wx-voice-${suffix}`;
  const bot = `bot-voice-${suffix}`;
  const externalMessageId = `voice-${suffix}`;
  const contextToken = `synthetic-reply-context-${suffix}`;
  const clock = createDatabaseTrustedClock(prisma);
  const messages = createChannelMessageService({ prisma });
  const identity = createChannelIdentityService({ prisma });
  const bound = await identity.bind({ teacherId: teacher.id, platform: 'wechat', externalUserId: from, providerChannelId: bot });
  expect(bound.ok).toBe(true);
  if (!bound.ok) throw new Error('Synthetic teacher binding failed');
  const contextStore = createIlinkContextStore({ ttlMs: 60_000 });
  const execute = vi.fn<AgentExecute>(async () => ok({ reply }));
  const send = vi.fn<IlinkHttpClient['post']>(async () => ok({ msg_id: `synthetic-out-${suffix}` }));
  const forbiddenFetch = vi.fn<typeof fetch>(async () => { throw new Error('Transcript must not download audio'); });
  const uploadStream = vi.fn(async () => { throw new Error('Transcript must not upload audio'); });
  const receiver = createWechatMediaReceiver({ media: { uploadStream }, fetchImpl: forbiddenFetch });
  const receiveMedia = vi.spyOn(receiver, 'receive');
  const recordMaterial = vi.fn(async () => { throw new Error('Transcript must not enter material tasks'); });
  const agent = createWechatAgentLoop({
    agentConverse: { execute, recordMaterial },
    conversationResolver: createWechatConversationResolver({
      conversationService: createConversationService({ prisma }),
      channelConversations: createChannelConversationService({ prisma }),
      clock,
      runtimeOwner: 'dsh-v1',
    }),
    runInTeacherContext: createRunInTeacherContext(undefined, prisma),
    mediaReceiver: receiver,
  });
  const outbound = createWechatOutboundSender({
    channelMessageService: messages, clock, botExternalUserId: bot,
    adapter: createIlinkOutboundAdapter({ client: { post: send }, contextStore }),
  });
  function createPipeline() {
    const queue = createInMemoryMessageQueue({ maxSize: 10 });
    queues.push(queue);
    const inbound = createInboundMessageService({ channelMessageService: messages, identityService: identity, queue, clock, agentLoop: agent, outbound });
    return { queue, inbound, receive: createDurableWechatReceiver({ inboundService: inbound, channelMessageService: messages }) };
  }
  const raw = {
    msg_id: externalMessageId, from_user_id: from, to_user_id: bot, context_token: contextToken,
    item_list: [{ type: 3, voice_item: { text: transcript, media: {
      full_url: 'https://novac2c.cdn.weixin.qq.com/c2c/download?synthetic-private-reference=voice',
      encrypt_query_param: 'synthetic-private-cdn-reference', aes_key: 'synthetic-private-cdn-key',
    } } }],
  };
  // Replay the exact provider message in one batch, then keep the synthetic poll
  // pending until stop aborts it. There is no provider or CDN network request.
  const poll = vi.fn<IlinkHttpClient['post']>()
    .mockResolvedValueOnce(ok({ get_updates_buf: `voice-cursor-${suffix}`, msgs: [raw, raw] }))
    .mockImplementation(async (_endpoint, _body, options) => new Promise((_resolve, reject) => {
      const abort = () => reject(new DOMException('Synthetic poll stopped', 'AbortError'));
      if (options?.signal?.aborted) abort();
      else options?.signal?.addEventListener('abort', abort, { once: true });
    }));
  const driver = createIlinkLongPollDriver({ client: { post: poll }, contextStore, config: {
    apiBaseUrl: 'https://ilinkai.weixin.qq.com', botToken: 'synthetic-provider-token', longPollTimeoutMs: 40_000,
    pollBackoffMs: [10, 20, 30], maxConsecutivePollFailures: 3,
  } });
  drivers.push(driver);
  return { teacherId: teacher.id, from, bot, externalMessageId, contextToken, bindingId: bound.value.id,
    messages, execute, send, receiveMedia, forbiddenFetch, uploadStream, recordMaterial, contextStore, driver, poll, createPipeline };
}

describe('BUG-005 voice transcript through the durable PostgreSQL WeChat pipeline', () => {
  it.each([false, true])('provider replay processes once; persisted-text recovery=%s', async restoreFromRow => {
    const f = await fixture();
    let pipeline = f.createPipeline();
    const startWorker = async () => {
      await pipeline.queue.start(async message => {
        const result = await pipeline.inbound.processMessage(message);
        if (!result.ok) throw new Error('Synthetic channel processing failed');
      });
    };
    if (!restoreFromRow) await startWorker();
    try {
      expect((await f.driver.start(pipeline.receive)).ok).toBe(true);
      await vi.waitFor(() => expect(f.poll).toHaveBeenCalledTimes(2), { timeout: 10_000, interval: 20 });
      await f.driver.stop();
      if (restoreFromRow) {
        expect(f.execute).not.toHaveBeenCalled();
        expect(f.send).not.toHaveBeenCalled();
        expect(pipeline.queue.size()).toBe(1);
        const persisted = await f.messages.getByExternalMessageId('wechat', f.externalMessageId);
        expect(persisted.ok).toBe(true);
        if (!persisted.ok || !persisted.value) throw new Error('Synthetic durable receipt is missing');
        expect(persisted.value).toMatchObject({ teacherId: f.teacherId, channelIdentityId: f.bindingId,
          contentType: 'text', contentText: transcript, status: 'queued' });
        await pipeline.queue.stop();
        pipeline = f.createPipeline();
        const restored = channelMessageRowToInbound(persisted.value);
        expect(restored).toMatchObject({ messageType: 'text', text: transcript });
        expect(restored).not.toHaveProperty('media');
        expect(restored).not.toHaveProperty('replyContext');
        expect((await pipeline.queue.enqueue(restored)).ok).toBe(true);
        expect((await pipeline.queue.enqueue(restored)).ok).toBe(true);
        expect(pipeline.queue.size()).toBe(1);
        await startWorker();
      }
      await vi.waitFor(async () => {
        const result = await f.messages.getByExternalMessageId('wechat', f.externalMessageId);
        expect(result.ok && result.value?.status).toBe('processed');
      }, { timeout: 10_000, interval: 20 });
      await pipeline.queue.stop();
      const inbound = await prisma.channelMessage.findMany({ where: { teacherId: f.teacherId, direction: 'inbound' } });
      const outbound = await prisma.channelMessage.findMany({ where: { teacherId: f.teacherId, direction: 'outbound' } });
      expect(inbound).toHaveLength(1);
      expect(inbound[0]).toMatchObject({ externalMessageId: f.externalMessageId, contentType: 'text', contentText: transcript, status: 'processed' });
      expect(inbound[0].processedAtTs).toBeInstanceOf(Date);
      expect(outbound).toHaveLength(1);
      expect(outbound[0]).toMatchObject({ contentText: reply, toExternalUserId: f.from, direction: 'outbound', status: 'sent' });
      expect(outbound[0].processedAtTs).toBeInstanceOf(Date);
      const conversations = await prisma.conversation.findMany({ where: { teacherId: f.teacherId } });
      expect(conversations).toHaveLength(1);
      expect(f.execute).toHaveBeenCalledExactlyOnceWith({ teacherId: f.teacherId, conversationId: conversations[0].id,
        clientRequestId: `wechat:${f.bot}:${f.externalMessageId}`, message: transcript });
      expect(f.send).toHaveBeenCalledOnce();
      expect(f.send.mock.calls[0][0]).toBe(ILINK_ENDPOINT_SEND_MESSAGE);
      expect(f.send.mock.calls[0][1]).toMatchObject({ msg: { to_user_id: f.from, context_token: f.contextToken,
        item_list: [{ type: 1, text_item: { text: reply } }] } });
      expect(JSON.stringify(f.execute.mock.calls)).not.toContain(f.contextToken);
      expect(JSON.stringify(f.execute.mock.calls)).not.toContain('synthetic-private-cdn');
      expect(f.contextStore.get(f.from)).toBe(f.contextToken);
      expect(f.receiveMedia).not.toHaveBeenCalled();
      expect(f.forbiddenFetch).not.toHaveBeenCalled();
      expect(f.uploadStream).not.toHaveBeenCalled();
      expect(f.recordMaterial).not.toHaveBeenCalled();
      const replay = await pipeline.inbound.processMessage(channelMessageRowToInbound(inbound[0]));
      expect(replay.ok && replay.value.status).toBe('already');
      expect(f.execute).toHaveBeenCalledOnce();
      expect(f.send).toHaveBeenCalledOnce();
    } finally {
      await f.driver.stop();
      await pipeline.queue.stop();
    }
  }, 20_000);
});
