import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { err, internalError, ok } from '@teacher-platform/contracts';
import { createDatabaseTrustedClock } from '../../../src/shared/trusted-clock/index.js';
import { createChannelIdentityService } from '../../../src/features/wechat/channel-identity-service.js';
import { createChannelMessageService, CHANNEL_MESSAGE_PROCESSING_LEASE_MS } from '../../../src/features/wechat/channel-message-service.js';
import { createInMemoryMessageQueue } from '../../../src/features/wechat/message-queue.js';
import { classifyPersistedWechatExecution, createWechatUnboundRecoveryScanner, type PersistedWechatExecutionSnapshot, type PersistedWechatExecutionState } from '../../../src/features/wechat/recovery-scanner.js';
import { createInboundMessageService } from '../../../src/features/wechat/inbound-message-service.js';
import type { ChannelIdentityService, NormalizedInboundMessage, QueuePort } from '../../../src/features/wechat/types.js';

const prisma = new PrismaClient();
const teacherIds: string[] = [];
const externalMessageIds: string[] = [];
const identityService = createChannelIdentityService({ prisma });
const channelMessageService = createChannelMessageService({ prisma });
const clock = createDatabaseTrustedClock(prisma);

afterEach(async () => {
  await prisma.channelMessage.deleteMany({ where: { externalMessageId: { in: externalMessageIds } } });
  await prisma.channelIdentity.deleteMany({ where: { teacherId: { in: teacherIds } } });
  await prisma.teacherRegistry.deleteMany({ where: { id: { in: teacherIds } } });
  externalMessageIds.length = 0;
  teacherIds.length = 0;
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function boundQueuedMessage(input: { identitySuffix?: string; staleIdentity?: boolean } = {}) {
  const suffix = input.identitySuffix ?? randomUUID();
  const teacher = await prisma.teacherRegistry.create({ data: {
    email: `wechat-recovery-${suffix}@example.test`, passwordHash: 'synthetic-only', displayName: '恢复测试教师',
  } });
  teacherIds.push(teacher.id);
  const binding = await identityService.bind({
    teacherId: teacher.id, platform: 'wechat', externalUserId: `wx-recovery-${suffix}`, providerChannelId: `bot-recovery-${suffix}`,
  });
  if (!binding.ok) throw new Error(binding.error.message);
  const externalMessageId = `recovery:${randomUUID()}`;
  externalMessageIds.push(externalMessageId);
  const created = await channelMessageService.claim({
    channel: 'wechat', teacherId: teacher.id,
    channelIdentityId: input.staleIdentity ? `stale-${binding.value.id}` : binding.value.id,
    externalMessageId, fromExternalUserId: binding.value.externalUserId,
    toExternalUserId: binding.value.providerChannelId ?? undefined, contentText: '合成恢复测试消息',
  });
  if (!created.ok) throw new Error(created.error.message);
  const queued = await channelMessageService.markQueued(created.value.row.id);
  if (!queued.ok) throw new Error(queued.error.message);
  await prisma.channelMessage.update({ where: { id: queued.value.id }, data: { createdAtTs: new Date('2000-01-01T00:00:00.000Z') } });
  return { teacherId: teacher.id, binding: binding.value, externalMessageId, rowId: queued.value.id };
}

function scannerFor(input: {
  executionState: PersistedWechatExecutionState;
  queue?: QueuePort;
  inspect?: ReturnType<typeof vi.fn>;
}) {
  const queue = input.queue ?? createInMemoryMessageQueue({ maxSize: 10 });
  const inspect = input.inspect ?? vi.fn(async () => input.executionState);
  return {
    queue,
    inspect,
    scanner: createWechatUnboundRecoveryScanner({ channelMessageService, identityService, queue, clock, inspectPersistedMessage: inspect }),
  };
}

describe('持久教学执行状态分类', () => {
  const now = new Date('2030-01-01T00:00:00.000Z');
  const initial: PersistedWechatExecutionSnapshot = {
    execution: { id: 'execution-1', status: 'queued', stage: 'conversation' },
    task: { currentExecutionId: 'execution-1', status: 'queued', attemptCount: 0, steps: [],
      resumeFromVersion: null, resumeExecutionId: null, leaseToken: null, leaseExpiresAtTs: null },
    assistantReplyExists: false,
  };

  it('只把全新且无回复事件的队列记录认作未启动', () => {
    expect(classifyPersistedWechatExecution(initial, now)).toBe('not_started');
    expect(classifyPersistedWechatExecution({ ...initial, assistantReplyExists: true }, now)).toBe('uncertain');
  });

  it('有效 TaskRuntime 租约优先于已存在的回复事件', () => {
    expect(classifyPersistedWechatExecution({
      ...initial,
      execution: { ...initial.execution, status: 'running' },
      task: { ...initial.task, status: 'running', leaseToken: 'opaque-lease', leaseExpiresAtTs: new Date(now.getTime() + 60_000) },
      assistantReplyExists: true,
    }, now)).toBe('active');
  });

  it('终态任务与回复事件可恢复通知；错误代次或过期租约保持不确定', () => {
    const completed: PersistedWechatExecutionSnapshot = {
      ...initial,
      execution: { ...initial.execution, status: 'succeeded', stage: 'persistence' },
      task: { ...initial.task, status: 'succeeded' },
      assistantReplyExists: true,
    };
    expect(classifyPersistedWechatExecution(completed, now)).toBe('completed');
    expect(classifyPersistedWechatExecution({ ...completed, task: { ...completed.task, currentExecutionId: 'new-execution' } }, now)).toBe('uncertain');
    expect(classifyPersistedWechatExecution({ ...initial, task: { ...initial.task, leaseToken: 'stale-without-live-expiry' } }, now)).toBe('uncertain');
  });
});

describe('微信持久消息崩溃恢复', () => {
  it('queued 消息在进程重启后恢复；数据库 CAS 只允许一个 worker 领取', async () => {
    const fixture = await boundQueuedMessage();
    const attempts = await Promise.all([
      channelMessageService.claimProcessing(fixture.rowId, CHANNEL_MESSAGE_PROCESSING_LEASE_MS),
      channelMessageService.claimProcessing(fixture.rowId, CHANNEL_MESSAGE_PROCESSING_LEASE_MS),
    ]);
    expect(attempts.every(result => result.ok)).toBe(true);
    expect(attempts.filter(result => result.ok && result.value.claimed)).toHaveLength(1);
    await prisma.channelMessage.update({ where: { id: fixture.rowId }, data: { processingLeaseUntilTs: new Date('2000-01-01T00:00:00.000Z') } });

    const saturatedQueue = { enqueue: vi.fn(async () => err(internalError('synthetic queue full'))) } as unknown as QueuePort;
    const firstRecovery = scannerFor({ executionState: 'absent', queue: saturatedQueue });
    const deferred = await firstRecovery.scanner.scanOnce();
    expect(deferred.ok ? deferred.value : null).toEqual({ recovered: 0, failedStale: 0 });
    expect((await prisma.channelMessage.findUniqueOrThrow({ where: { id: fixture.rowId } })).status).toBe('queued');

    const recovery = scannerFor({ executionState: 'absent' });
    const result = await recovery.scanner.scanOnce();
    expect(result.ok ? result.value : null).toEqual({ recovered: 1, failedStale: 0 });
    expect(recovery.inspect).toHaveBeenCalledWith({
      teacherId: fixture.teacherId,
      clientRequestId: `wechat:${fixture.binding.providerChannelId}:${fixture.externalMessageId}`,
    });
    const row = await prisma.channelMessage.findUniqueOrThrow({ where: { id: fixture.rowId } });
    expect(row.status).toBe('queued');
    expect(row.processingStartedAtTs).toBeNull();
    expect(row.processingLeaseUntilTs).toBeNull();
    expect(recovery.queue.size()).toBe(1);
  });

  it('活动教学任务租约会阻止队列恢复', async () => {
    const fixture = await boundQueuedMessage();
    const claim = await channelMessageService.claimProcessing(fixture.rowId, CHANNEL_MESSAGE_PROCESSING_LEASE_MS);
    expect(claim.ok && claim.value.claimed).toBe(true);
    await prisma.channelMessage.update({ where: { id: fixture.rowId }, data: { processingLeaseUntilTs: new Date('2000-01-01T00:00:00.000Z') } });

    const recovery = scannerFor({ executionState: 'active' });
    const result = await recovery.scanner.scanOnce();
    expect(result.ok ? result.value.recovered : -1).toBe(0);
    expect(recovery.queue.size()).toBe(0);
    const row = await prisma.channelMessage.findUniqueOrThrow({ where: { id: fixture.rowId } });
    expect(row.status).toBe('processing');
  });

  it('不确定执行只显示失败状态，不重新排队', async () => {
    const fixture = await boundQueuedMessage();
    const recovery = scannerFor({ executionState: 'uncertain' });
    const result = await recovery.scanner.scanOnce();
    expect(result.ok ? result.value : null).toEqual({ recovered: 0, failedStale: 1 });
    expect(recovery.queue.size()).toBe(0);
    const row = await prisma.channelMessage.findUniqueOrThrow({ where: { id: fixture.rowId } });
    expect(row.status).toBe('failed');
    expect(row.errorMsg).toContain('不会自动重放');
  });

  it('旧绑定代次不能交给新绑定处理', async () => {
    const fixture = await boundQueuedMessage({ staleIdentity: true });
    const inspect = vi.fn(async () => 'absent' as const);
    const recovery = scannerFor({ executionState: 'absent', inspect });
    const result = await recovery.scanner.scanOnce();
    expect(result.ok ? result.value : null).toEqual({ recovered: 0, failedStale: 1 });
    expect(inspect).not.toHaveBeenCalled();
    expect(recovery.queue.size()).toBe(0);
    const row = await prisma.channelMessage.findUniqueOrThrow({ where: { id: fixture.rowId } });
    expect(row.status).toBe('failed');
    expect(row.errorMsg).toContain('关联已失效');
  });

  it('读取教师库执行状态失败时保留租约过期行，不做猜测性重放', async () => {
    const fixture = await boundQueuedMessage();
    const claim = await channelMessageService.claimProcessing(fixture.rowId, CHANNEL_MESSAGE_PROCESSING_LEASE_MS);
    expect(claim.ok && claim.value.claimed).toBe(true);
    await prisma.channelMessage.update({ where: { id: fixture.rowId }, data: { processingLeaseUntilTs: new Date('2000-01-01T00:00:00.000Z') } });
    const queue = createInMemoryMessageQueue({ maxSize: 10 });
    const inspect = vi.fn(async () => { throw new Error('tenant database unavailable'); });
    const scanner = createWechatUnboundRecoveryScanner({ channelMessageService, identityService, queue, clock, inspectPersistedMessage: inspect });
    const result = await scanner.scanOnce();
    expect(result.ok ? result.value.recovered : -1).toBe(0);
    expect(queue.size()).toBe(0);
    expect((await prisma.channelMessage.findUniqueOrThrow({ where: { id: fixture.rowId } })).status).toBe('processing');
  });

  it('旧 processing claim 在教学结果完成后失效时，不得发送通知', async () => {
    const fixture = await boundQueuedMessage();
    const message: NormalizedInboundMessage = {
      channel: 'wechat', externalMessageId: fixture.externalMessageId,
      fromExternalUserId: fixture.binding.externalUserId, toExternalUserId: fixture.binding.providerChannelId ?? undefined,
      conversationType: 'private', messageType: 'text', text: '合成恢复测试消息', channelIdentityId: fixture.binding.id,
    };
    const execute = vi.fn(async () => {
      await prisma.channelMessage.update({ where: { id: fixture.rowId }, data: {
        status: 'processing', processingStartedAtTs: new Date('2040-01-01T00:00:00.000Z'),
        processingLeaseUntilTs: new Date('2040-01-01T00:01:00.000Z'),
      } });
      return ok({ reply: '已完成的合成结果' });
    });
    const sendReply = vi.fn(async () => ok({ sentChunks: 1 }));
    const inbound = createInboundMessageService({ channelMessageService, identityService,
      queue: createInMemoryMessageQueue({ maxSize: 10 }), clock,
      agentLoop: { execute }, outbound: { sendReply } });

    const result = await inbound.processMessage(message);
    expect(result.ok ? result.value.status : null).toBe('in_progress');
    expect(sendReply).not.toHaveBeenCalled();
  });

  it('处理期间绑定代次变化时，旧身份不会收到已完成结果', async () => {
    const fixture = await boundQueuedMessage();
    const message: NormalizedInboundMessage = {
      channel: 'wechat', externalMessageId: fixture.externalMessageId,
      fromExternalUserId: fixture.binding.externalUserId, toExternalUserId: fixture.binding.providerChannelId ?? undefined,
      conversationType: 'private', messageType: 'text', text: '合成恢复测试消息', channelIdentityId: fixture.binding.id,
    };
    const execute = vi.fn(async () => ok({ reply: '已完成的合成结果' }));
    const rotatingIdentityService = {
      resolveChannelBinding: vi.fn()
        .mockResolvedValueOnce(ok({ teacherId: fixture.teacherId, providerChannelId: fixture.binding.providerChannelId, channelIdentityId: fixture.binding.id }))
        .mockResolvedValueOnce(ok({ teacherId: fixture.teacherId, providerChannelId: fixture.binding.providerChannelId, channelIdentityId: `replacement-${fixture.binding.id}` })),
    } as unknown as ChannelIdentityService;
    const sendReply = vi.fn(async () => ok({ sentChunks: 1 }));
    const inbound = createInboundMessageService({ channelMessageService, identityService: rotatingIdentityService,
      queue: createInMemoryMessageQueue({ maxSize: 10 }), clock,
      agentLoop: { execute }, outbound: { sendReply } });

    const result = await inbound.processMessage(message);
    const finalRow = await prisma.channelMessage.findUniqueOrThrow({ where: { id: fixture.rowId } });
    expect(finalRow.errorMsg).toBeNull();
    expect(result.ok ? result.value.status : null).toBe('processed');
    expect(sendReply).not.toHaveBeenCalled();
    expect(finalRow.status).toBe('processed');
  });
});
