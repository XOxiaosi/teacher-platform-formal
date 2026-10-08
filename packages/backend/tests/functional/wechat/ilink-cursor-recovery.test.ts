import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { err, internalError, notFound, ok, validationError } from '@teacher-platform/contracts';
import { createDurableWechatReceiver } from '../../../src/app/composition/wechat-assembly.js';
import { createInboundMessageService } from '../../../src/features/wechat/inbound-message-service.js';
import { createIlinkContextStore, createIlinkLongPollDriver } from '../../../src/features/wechat/ilink-long-poll-driver.js';
import type { IlinkHttpClient } from '../../../src/features/wechat/ilink-transport.js';
import type { ChannelIdentityService, ChannelMessageDto, ChannelMessageService, NormalizedInboundMessage, QueuePort, WechatProviderDriver } from '../../../src/features/wechat/types.js';

const binding = { teacherId: 'synthetic-teacher', providerChannelId: 'synthetic-bot', channelIdentityId: 'synthetic-binding' };
const message = (id = 'm1'): NormalizedInboundMessage => ({ channel: 'wechat', externalMessageId: id,
  fromExternalUserId: 'synthetic-user', toExternalUserId: binding.providerChannelId, channelIdentityId: binding.channelIdentityId,
  conversationType: 'private', messageType: 'text', text: '合成教学查询' });
const rawMessage = (id: string) => ({ msg_id: id, from_user_id: 'synthetic-user', to_user_id: binding.providerChannelId,
  item_list: [{ type: 1, text_item: { text: '合成教学查询' } }] });
const row = (id: string): ChannelMessageDto => ({ id, teacherId: binding.teacherId, channelIdentityId: binding.channelIdentityId,
  channel: 'wechat', externalMessageId: id, fromExternalUserId: 'synthetic-user', toExternalUserId: binding.providerChannelId,
  direction: 'inbound', contentType: 'text', contentText: '合成教学查询', status: 'new', errorMsg: null,
  processingStartedAtTs: null, processingLeaseUntilTs: null, processedAtTs: null, createdAtTs: new Date('2026-10-09T00:00:00Z') });

function receiptFixture(failClaimId?: string, queueFull = false) {
  const rows = new Map<string, ChannelMessageDto>(); let claimFailed = false;
  const claim = vi.fn<ChannelMessageService['claim']>(async input => {
    if (input.externalMessageId === failClaimId && !claimFailed) { claimFailed = true; return err(internalError('synthetic database unavailable')); }
    const prior = rows.get(input.externalMessageId);
    if (prior) return ok({ row: prior, duplicate: true });
    const created = row(input.externalMessageId); rows.set(input.externalMessageId, created);
    return ok({ row: created, duplicate: false });
  });
  const read = vi.fn<ChannelMessageService['getByExternalMessageId']>(async (_channel, id) => ok(rows.get(id) ?? null));
  const messages = { claim, getByExternalMessageId: read,
    markQueued: vi.fn<ChannelMessageService['markQueued']>(async id => { const found = rows.get(id)!; found.status = 'queued'; return ok(found); }),
  } as unknown as ChannelMessageService;
  const enqueue = vi.fn<QueuePort['enqueue']>(async () => queueFull ? err(internalError('synthetic queue full')) : ok({ queued: true }));
  const resolveChannelBinding = vi.fn<ChannelIdentityService['resolveChannelBinding']>(async () => ok(binding));
  const inbound = createInboundMessageService({ channelMessageService: messages,
    identityService: { resolveChannelBinding } as unknown as ChannelIdentityService,
    queue: { enqueue } as unknown as QueuePort, clock: { now: async () => ok(new Date('2026-10-09T00:00:00Z')) },
  });
  return { rows, claim, read, enqueue, resolveChannelBinding, messages, receive: createDurableWechatReceiver({ inboundService: inbound, channelMessageService: messages }) };
}

function clientWith(...responses: unknown[]) {
  const post = vi.fn<IlinkHttpClient['post']>();
  for (const response of responses) post.mockResolvedValueOnce(ok(response));
  post.mockImplementation(async (_endpoint, _body, options) => new Promise((_resolve, reject) => {
    options?.signal?.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')), { once: true });
  }));
  return { post };
}

describe('durable WeChat receipt controls the upstream cursor', () => {
  const drivers: WechatProviderDriver[] = [];
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(async () => { await Promise.all(drivers.splice(0).map(driver => driver.stop())); vi.useRealTimers(); });
  function driverFor(client: IlinkHttpClient) {
    const driver = createIlinkLongPollDriver({ client, contextStore: createIlinkContextStore({ ttlMs: 1000 }),
      config: { apiBaseUrl: 'https://ilinkai.weixin.qq.com', botToken: 'synthetic-token', longPollTimeoutMs: 40000,
        pollBackoffMs: [10, 20, 30], maxConsecutivePollFailures: 3 } });
    drivers.push(driver); return driver;
  }

  it.each(['m1', 'm2'])('retries the old cursor after %s fails to persist, without enqueueing the accepted prefix twice', async failId => {
    const receipts = receiptFixture(failId);
    const batch = { get_updates_buf: 'after-batch', msgs: ['m1', 'm2', 'm3'].map(rawMessage) };
    const client = clientWith({ get_updates_buf: 'before-batch', msgs: [] }, batch, batch);
    await driverFor(client).start(receipts.receive);
    await vi.advanceTimersByTimeAsync(0);
    expect(client.post).toHaveBeenCalledTimes(2);
    expect(receipts.rows.size).toBe(failId === 'm1' ? 0 : 1);
    await vi.advanceTimersByTimeAsync(9);
    expect(client.post).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(client.post.mock.calls.map(call => (call[1] as { get_updates_buf: string }).get_updates_buf))
      .toEqual(['', 'before-batch', 'before-batch', 'after-batch']);
    expect([...receipts.rows.keys()]).toEqual(['m1', 'm2', 'm3']);
    expect(receipts.enqueue.mock.calls.map(([received]) => received.externalMessageId)).toEqual(['m1', 'm2', 'm3']);
  });

  it('acknowledges a durable queued row when the in-memory queue is full, leaving it for recovery', async () => {
    const receipts = receiptFixture(undefined, true);
    const client = clientWith({ get_updates_buf: 'after-queued', msgs: [rawMessage('m1')] });
    await driverFor(client).start(receipts.receive); await vi.advanceTimersByTimeAsync(0);
    expect(receipts.rows.get('m1')?.status).toBe('queued');
    expect(receipts.read).toHaveBeenCalledWith('wechat', 'm1');
    expect(client.post.mock.calls[1][1]).toMatchObject({ get_updates_buf: 'after-queued' });
  });

  it('leaves a durable new row for recovery when its queue-status update fails', async () => {
    const receipts = receiptFixture(); vi.mocked(receipts.messages.markQueued).mockResolvedValue(err(internalError('synthetic status update failed')));
    await expect(receipts.receive(message())).resolves.toBeUndefined();
    expect(receipts.rows.get('m1')?.status).toBe('new'); expect(receipts.enqueue).not.toHaveBeenCalled();
  });

  it('does not retry a message invalidated by an unbind before persistence', async () => {
    const receipts = receiptFixture(); receipts.resolveChannelBinding.mockResolvedValue(ok(null));
    const client = clientWith({ get_updates_buf: 'after-unbind', msgs: [rawMessage('m1')] });
    await driverFor(client).start(value => receipts.receive({ ...value, channelIdentityId: binding.channelIdentityId }));
    await vi.advanceTimersByTimeAsync(0);
    expect(receipts.claim).not.toHaveBeenCalled(); expect(receipts.read).not.toHaveBeenCalled();
    expect(client.post.mock.calls[1][1]).toMatchObject({ get_updates_buf: 'after-unbind' });
  });

  it.each([notFound('synthetic stale identity'), validationError('synthetic invalid content')])('treats $code as a terminal receive filter', async error => {
    const read = vi.fn();
    const receive = createDurableWechatReceiver({ inboundService: { receiveWebhook: async () => err(error) }, channelMessageService: { getByExternalMessageId: read } });
    await expect(receive(message())).resolves.toBeUndefined(); expect(read).not.toHaveBeenCalled();
  });

  it.each(['error-result', 'exception'] as const)('keeps receipt uncertainty retryable after a %s readback', async mode => {
    const read = vi.fn<ChannelMessageService['getByExternalMessageId']>();
    if (mode === 'error-result') read.mockResolvedValue(err(internalError('synthetic database unavailable')));
    else read.mockRejectedValue(new Error('synthetic credential-bearing exception'));
    const receive = createDurableWechatReceiver({ inboundService: { receiveWebhook: async () => err(internalError('synthetic not persisted')) }, channelMessageService: { getByExternalMessageId: read } });
    await expect(receive(message())).rejects.toThrow('微信消息尚未确认持久接收，请稍后重试');
  });

  it('backs off repeated receipt failures, recovers to connected, and never advances prematurely', async () => {
    const batch = { get_updates_buf: 'after-recovery', msgs: [rawMessage('m1')] };
    const client = clientWith(batch, batch, batch, batch);
    const receive = vi.fn().mockRejectedValueOnce(new Error('fail')).mockRejectedValueOnce(new Error('fail')).mockRejectedValueOnce(new Error('fail')).mockResolvedValue(undefined);
    const driver = driverFor(client); await driver.start(receive); await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(10); await vi.advanceTimersByTimeAsync(20);
    expect(await driver.getStatus()).toEqual(ok('error'));
    expect(client.post).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(30);
    expect(client.post.mock.calls.map(call => (call[1] as { get_updates_buf: string }).get_updates_buf)).toEqual(['', '', '', '', 'after-recovery']);
    expect(await driver.getStatus()).toEqual(ok('connected'));
  });

  it('cannot restart polling or report connected when stop wins an in-flight receipt', async () => {
    let complete!: () => void; const pending = new Promise<void>(resolve => { complete = resolve; });
    const client = clientWith({ get_updates_buf: 'late', msgs: [rawMessage('m1')] });
    const driver = driverFor(client); await driver.start(async () => pending); await vi.advanceTimersByTimeAsync(0);
    await driver.stop(); complete(); await vi.advanceTimersByTimeAsync(100);
    expect(client.post).toHaveBeenCalledTimes(1); expect(await driver.getStatus()).toEqual(ok('stopped'));
  });
});
