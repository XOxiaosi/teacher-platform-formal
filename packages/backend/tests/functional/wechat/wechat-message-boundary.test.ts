import { describe, expect, it, vi } from 'vitest';
import { ok } from '@teacher-platform/contracts';
import { createInboundMessageService } from '../../../src/features/wechat/inbound-message-service.js';
import { channelMessageRowToInbound, createWechatConversationResolver } from '../../../src/features/wechat/agent-loop.js';
import { deriveIlinkExternalMessageId, extractIlinkText } from '../../../src/features/wechat/ilink-long-poll-driver.js';
import type { ChannelIdentityService, ChannelMessageDto, ChannelMessageService, NormalizedInboundMessage, QueuePort } from '../../../src/features/wechat/types.js';

const message: NormalizedInboundMessage = { channel: 'wechat', externalMessageId: 'message-1', fromExternalUserId: 'wx-1',
  toExternalUserId: 'bot-1', messageType: 'text', conversationType: 'private', text: '确认 pending-action-1', channelIdentityId: 'binding-old' };

function persistedInboundMessage(overrides: Partial<ChannelMessageDto> = {}): ChannelMessageDto {
  return {
    id: 'row-1', teacherId: 'teacher-old', channelIdentityId: null, channel: 'wechat', externalMessageId: message.externalMessageId,
    fromExternalUserId: message.fromExternalUserId, toExternalUserId: message.toExternalUserId ?? null,
    direction: 'inbound', contentType: 'text', contentText: message.text, status: 'queued', errorMsg: null,
    processingStartedAtTs: null, processingLeaseUntilTs: null, processedAtTs: null, createdAtTs: new Date('2026-10-02T00:00:00.000Z'),
    ...overrides,
  };
}

describe('微信入站内容与授权边界', () => {
  it('持久恢复保持材料类型，不把未识别材料转成模型可执行文字', () => {
    expect(channelMessageRowToInbound({ channel: 'wechat', externalMessageId: 'media-1', fromExternalUserId: 'wx-1',
      toExternalUserId: 'bot-1', contentText: '确认 pending-action-1', contentType: 'media' }).messageType).toBe('media');
  });
  it('保存全部文本片段及已有语音转写，不只读取首段', () => {
    expect(extractIlinkText([{ type: 1, text_item: { text: '第一段' } }, { type: 3, voice_item: { text: '已有转写' } },
      { type: 1, text_item: { text: '第三段' } }])).toBe('第一段\n已有转写\n第三段');
  });
  it('保留官方数值消息号和毫秒时间，避免重复文字被错误去重', () => {
    expect(deriveIlinkExternalMessageId({ message_id: 12345 })).toBe('12345');
    const base = { from_user_id: 'wx-1', item_list: [{ type: 1, text_item: { text: '今天有课吗' } }] };
    expect(deriveIlinkExternalMessageId({ ...base, create_time_ms: 1000 })).not.toBe(deriveIlinkExternalMessageId({ ...base, create_time_ms: 2000 }));
  });
  it('旧连接晚到的消息不能用相同微信的新绑定入队', async () => {
    const claim = vi.fn(); const enqueue = vi.fn();
    const identityService = { resolveChannelBinding: vi.fn(async () => ok({ teacherId: 'teacher-new', providerChannelId: 'bot-1', channelIdentityId: 'binding-new' })) } as unknown as ChannelIdentityService;
    const inbound = createInboundMessageService({ identityService, channelMessageService: { claim } as unknown as ChannelMessageService,
      queue: { enqueue } as unknown as QueuePort, clock: { now: vi.fn() } });
    expect(await inbound.receiveWebhook(message)).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(claim).not.toHaveBeenCalled(); expect(enqueue).not.toHaveBeenCalled();
  });
  it.each(['binding-old', null])('解绑后已排队或旧版无绑定ID消息(%s)不能执行确认', async channelIdentityId => {
    const execute = vi.fn();
    const identityService = { resolveChannelBinding: vi.fn(async () => ok({ teacherId: 'teacher-new', providerChannelId: 'bot-1', channelIdentityId: 'binding-new' })) } as unknown as ChannelIdentityService;
    const processingStartedAtTs = new Date('2026-10-02T00:01:00.000Z');
    let row = persistedInboundMessage({ channelIdentityId });
    const channelMessageService = {
      getByExternalMessageId: vi.fn(async (channel: string, externalMessageId: string) =>
        channel === row.channel && externalMessageId === row.externalMessageId ? ok(row) : ok(null)),
      claimProcessing: vi.fn(async (id: string) => {
        if (id !== row.id || row.status !== 'queued') return ok({ row, claimed: false });
        row = { ...row, status: 'processing', processingStartedAtTs, processingLeaseUntilTs: new Date(processingStartedAtTs.getTime() + 60_000) };
        return ok({ row, claimed: true });
      }),
      markFailed: vi.fn(async (id: string, input: Parameters<ChannelMessageService['markFailed']>[1]) => {
        if (id === row.id && row.status === input.expectedStatus
          && input.expectedStatus === 'processing' && input.processingStartedAtTs === row.processingStartedAtTs) {
          row = { ...row, status: 'failed', errorMsg: input.errorMsg, processingStartedAtTs: null, processingLeaseUntilTs: null };
        }
        return ok(row);
      }),
    } as unknown as ChannelMessageService;
    const inbound = createInboundMessageService({ identityService, channelMessageService, agentLoop: { execute },
      queue: {} as QueuePort, clock: { now: vi.fn() } });
    const queuedMessage = channelIdentityId === null ? { ...message, channelIdentityId: undefined } : message;
    expect(await inbound.processMessage(queuedMessage)).toEqual(ok({ status: 'failed' }));
    expect(channelMessageService.getByExternalMessageId).toHaveBeenCalledWith('wechat', 'message-1');
    expect(channelMessageService.claimProcessing).toHaveBeenCalledWith('row-1', expect.any(Number));
    expect(row.status).toBe('failed');
    expect(channelMessageService.markFailed).toHaveBeenCalledWith('row-1', expect.objectContaining({
      expectedStatus: 'processing', processingStartedAtTs, errorMsg: expect.stringContaining('关联已失效'),
    }));
    expect(execute).not.toHaveBeenCalled();
  });
  it('微信与网页取得同一正式会话，不新增私聊孤立会话或改动旧映射', async () => {
    const createConversation = vi.fn(); const getOrCreateCurrentConversation = vi.fn(async () => ok({ id: 'web-current' }));
    const findMapping = vi.fn();
    const resolver = createWechatConversationResolver({ conversationService: { createConversation, getOrCreateCurrentConversation },
      channelConversations: { findMapping } as never, clock: { now: vi.fn() }, runtimeOwner: 'dsh-v1' });
    expect(await resolver.resolveForMessage({ teacherId: 'teacher-a', externalConversationId: 'wx-1' })).toEqual(ok('web-current'));
    expect(getOrCreateCurrentConversation).toHaveBeenCalledWith({ teacherId: 'teacher-a' });
    expect(createConversation).not.toHaveBeenCalled(); expect(findMapping).not.toHaveBeenCalled();
  });
});
