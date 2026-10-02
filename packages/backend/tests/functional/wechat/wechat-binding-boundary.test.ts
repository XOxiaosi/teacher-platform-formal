import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { err, internalError, ok } from '@teacher-platform/contracts';
import { createFieldCipher } from '../../../src/shared/field-encryption/index.js';
import { createDatabaseTrustedClock } from '../../../src/shared/trusted-clock/index.js';
import { createWechatSessionRepository } from '../../../src/features/wechat/wechat-session-repository.js';
import { createWechatSessionRuntime } from '../../../src/features/wechat/wechat-session-runtime.js';
import { createChannelIdentityService } from '../../../src/features/wechat/channel-identity-service.js';
import { createChannelMessageService } from '../../../src/features/wechat/channel-message-service.js';
import { createInboundMessageService } from '../../../src/features/wechat/inbound-message-service.js';
import { createWechatMessageHistory } from '../../../src/features/wechat/wechat-message-history.js';
import { createWechatOutboundSender } from '../../../src/features/wechat/outbound.js';
import { parseWechatIlinkEnv } from '../../../src/features/wechat/config.js';
import type { NormalizedInboundMessage, QueuePort } from '../../../src/features/wechat/types.js';

const prisma = new PrismaClient(); const teachers: string[] = [];
const repository = createWechatSessionRepository(prisma, createFieldCipher(Buffer.alloc(32, 27)));
const identityService = createChannelIdentityService({ prisma });
const channelMessageService = createChannelMessageService({ prisma });
const clock = createDatabaseTrustedClock(prisma);
const history = createWechatMessageHistory(prisma);
async function fixture() {
  const uuid = randomUUID();
  const teacher = await prisma.teacherRegistry.create({ data: { email: `wechat-boundary-${uuid}@example.test`, passwordHash: 'synthetic', displayName: '合成教师' } });
  teachers.push(teacher.id);
  const session = { botToken: 'synthetic-only', botId: `bot-${uuid}`, externalUserId: `wx-${uuid}`, baseUrl: 'https://ilinkai.weixin.qq.com' };
  await repository.save(teacher.id, session);
  const queue = { enqueue: vi.fn(async () => ok({ queued: true })) } as unknown as QueuePort;
  const execute = vi.fn(async () => ok({ reply: '已生成结果，请核对' }));
  const message: NormalizedInboundMessage = { channel: 'wechat', externalMessageId: uuid, fromExternalUserId: session.externalUserId,
    toExternalUserId: session.botId, text: '确认 pending-synthetic', messageType: 'text', conversationType: 'private', channelIdentityId: (await repository.getBindingId(teacher.id))! };
  return { teacherId: teacher.id, session, queue, execute, message };
}
afterAll(async () => {
  await prisma.channelMessage.deleteMany({ where: { teacherId: { in: teachers } } });
  await prisma.channelIdentity.deleteMany({ where: { teacherId: { in: teachers } } });
  await prisma.teacherRegistry.deleteMany({ where: { id: { in: teachers } } });
  await prisma.$disconnect();
});

describe('微信持久授权与消息结果边界', () => {
  it('真实保存绑定后入队、解绑及重新绑定：旧队列不能执行，新账号也读不到旧消息', async () => {
    const f = await fixture(); const replacement = await fixture();
    const inbound = createInboundMessageService({ identityService, channelMessageService, clock, queue: f.queue, agentLoop: { execute: f.execute } });
    expect((await inbound.receiveWebhook(f.message)).ok).toBe(true);
    expect((await history(f.teacherId))[0]?.processing).toBe('pending');
    await repository.remove(f.teacherId); await repository.remove(replacement.teacherId);
    expect((await repository.save(replacement.teacherId, f.session)).ok).toBe(true);
    expect(await repository.getBindingId(replacement.teacherId)).not.toBe(f.message.channelIdentityId);
    expect(await inbound.processMessage(f.message)).toEqual(ok({ status: 'failed' }));
    expect(f.execute).not.toHaveBeenCalled();
    expect((await history(f.teacherId))[0]?.processing).toBe('failed');
    expect(await history(replacement.teacherId)).toEqual([]);
    expect((await inbound.receiveWebhook({ ...f.message, externalMessageId: randomUUID() })).ok).toBe(false);
  });
  it('连接轮换后旧驱动晚回调和旧回复都不能使用新绑定', async () => {
    const f = await fixture(); const callbacks: Array<(raw: unknown) => Promise<void>> = [];
    const send = vi.fn(async () => ok({})); const received = vi.fn(async () => undefined);
    const runtime = createWechatSessionRuntime({ repository: { ...repository, list: async () => [{ teacherId: f.teacherId, session: f.session }] }, config: parseWechatIlinkEnv({}), createSession: () => ({
      driver: { start: async callback => { callbacks.push(callback); return ok(undefined); }, stop: async () => ok(undefined), getStatus: async () => ok('connected') }, adapter: { send },
    }) });
    await runtime.start(received);
    const oldCallback = callbacks.at(-1)!;
    await repository.remove(f.teacherId); await runtime.deactivate(f.teacherId);
    await repository.save(f.teacherId, f.session); await runtime.activate(f.teacherId, f.session);
    await oldCallback(f.message);
    expect(received).not.toHaveBeenCalled();
    expect((await runtime.adapter.send({ to: f.session.externalUserId, content: '旧确认结果', channelIdentityId: f.message.channelIdentityId })).ok).toBe(false);
    expect(send).not.toHaveBeenCalled();
    await callbacks.at(-1)!(f.message);
    expect(received).toHaveBeenCalledWith(expect.objectContaining({ channelIdentityId: await repository.getBindingId(f.teacherId) }));
    await runtime.stop();
  });
  it('回复发送失败不撤销已完成处理，不重新运行教学操作，列表分别显示真实状态', async () => {
    const f = await fixture(); const send = vi.fn(async () => err(internalError('synthetic-provider-secret')));
    const outbound = createWechatOutboundSender({ channelMessageService, clock, adapter: { send } });
    const inbound = createInboundMessageService({ identityService, channelMessageService, clock, queue: f.queue, agentLoop: { execute: f.execute }, outbound });
    await inbound.receiveWebhook(f.message);
    expect(await inbound.processMessage(f.message)).toEqual(ok({ status: 'processed' }));
    expect(await inbound.processMessage(f.message)).toEqual(ok({ status: 'already' }));
    expect(f.execute).toHaveBeenCalledTimes(1); expect(send).toHaveBeenCalledTimes(1);
    const items = await history(f.teacherId);
    expect(items).toMatchObject([{ processing: 'processed', delivery: 'failed', text: f.message.text }]);
    expect(JSON.stringify(items)).not.toContain('synthetic-provider-secret');
    expect(JSON.stringify(items)).not.toContain(f.session.externalUserId);
  });
});
