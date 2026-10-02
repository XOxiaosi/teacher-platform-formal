import { err, internalError, notFound, ok } from '@teacher-platform/contracts';
import type { TrustedClock } from '../../shared/trusted-clock/index.js';
import type {
  ChannelIdentityService,
  ChannelMessageService,
  InboundMessageService,
  NormalizedInboundMessage,
  QueuePort,
  WechatAgentLoop,
  WechatOutboundSender,
} from './types.js';
import { CHANNEL_MESSAGE_PROCESSING_HEARTBEAT_MS, CHANNEL_MESSAGE_PROCESSING_LEASE_MS } from './channel-message-service.js';

export const WECHAT_MESSAGE_CHANNEL = 'wechat';

/**
 * 入站消息服务（P8 t13 S2 + t16 S3，设计 p7-wechat-ilink-design.md §4.2/§5）。
 *
 * receiveWebhook：webhook 入口——claim（持久幂等）→ 入队，5s 内 200 硬约束（不做重活）；
 * processMessage：队列 worker——
 *   - 未绑定 → 状态回置 new 挂起（不触发 Agent；恢复扫描绑定后补处理）；
 *   - 已绑定 → Agent 闭环（S3）：agentLoop.execute（会话解析 + agent-converse，
 *     clientRequestId=wechat:<botId>:<externalMessageId> 幂等）→ 出站回复（分片/落表）→
 *     processed + TrustedClock processedAtTs；
 *   - Agent/出站失败 → status=failed + errorMsg（可重试，幂等键防重复）。
 */

export interface CreateInboundMessageServiceOptions {
  channelMessageService: ChannelMessageService;
  identityService: ChannelIdentityService;
  queue: QueuePort;
  clock: TrustedClock;
  /** S3：Agent 闭环（可选——未接线时保持 S2 行为：绑定即 processed）。 */
  agentLoop?: WechatAgentLoop;
  /** S3：出站回复发送器（可选——未接线时只 processed 不回）。 */
  outbound?: WechatOutboundSender;
}

export function createInboundMessageService(
  options: CreateInboundMessageServiceOptions,
): InboundMessageService {
  const { channelMessageService, identityService, queue, clock, agentLoop, outbound } = options;

  async function receiveWebhook(msg: NormalizedInboundMessage) {
    const binding = await identityService.resolveChannelBinding({ platform: msg.channel, externalUserId: msg.fromExternalUserId });
    if (!binding.ok) return binding;
    if (msg.channelIdentityId && msg.channelIdentityId !== binding.value?.channelIdentityId) {
      return err(notFound('微信关联已失效，请在当前连接中重新发送'));
    }
    const claimResult = await channelMessageService.claim({
      channel: msg.channel,
      teacherId: binding.value?.teacherId,
      externalMessageId: msg.externalMessageId,
      fromExternalUserId: msg.fromExternalUserId,
      channelIdentityId: msg.channelIdentityId ?? binding.value?.channelIdentityId,
      toExternalUserId: msg.toExternalUserId,
      contentType: msg.messageType,
      contentText: msg.text,
    });
    if (!claimResult.ok) return claimResult;
    if (claimResult.value.duplicate) {
      // 重投：不重复落行/不重新入队（持久幂等）
      return ok({ accepted: true, duplicate: true });
    }
    const queued = await channelMessageService.markQueued(claimResult.value.row.id);
    if (!queued.ok) return queued;
    const enqueueResult = await queue.enqueue(msg);
    if (!enqueueResult.ok) {
      // Queue rejection is known not to have started business work. Keep the
      // durable row queued so the recovery scanner can retry after capacity returns.
      return enqueueResult;
    }
    return ok({ accepted: true, duplicate: false });
  }

  async function processMessage(msg: NormalizedInboundMessage) {
    const rowResult = await channelMessageService.getByExternalMessageId(
      msg.channel,
      msg.externalMessageId,
    );
    if (!rowResult.ok) return rowResult;
    const row = rowResult.value;
    if (!row) return err(notFound('入站消息不存在'));

    if (row.status === 'processed') {
      return ok({ status: 'already' as const }); // 幂等：重放不重复处理
    }
    if (row.status === 'failed') return ok({ status: 'failed' as const });
    if (row.direction !== 'inbound') return err(notFound('入站消息不存在'));
    const messageId = row.id;

    // Database compare-and-set makes the durable row the worker claim. Duplicate
    // queue deliveries cannot run the same channel message concurrently.
    const claimed = await channelMessageService.claimProcessing(row.id, CHANNEL_MESSAGE_PROCESSING_LEASE_MS);
    if (!claimed.ok) return claimed;
    if (!claimed.value.claimed) {
      if (claimed.value.row.status === 'processed') return ok({ status: 'already' as const });
      if (claimed.value.row.status === 'failed') return ok({ status: 'failed' as const });
      return ok({ status: 'in_progress' as const });
    }
    const processingStartedAtTs = claimed.value.row.processingStartedAtTs;
    if (!processingStartedAtTs) return err(internalError('微信消息处理租约未能保存'));
    const claimStartedAtTs: Date = processingStartedAtTs;

    let leaseLost = false;
    let heartbeatRun: Promise<void> | null = null;
    const heartbeatTimer = setInterval(() => {
      if (heartbeatRun || leaseLost) return;
      heartbeatRun = (async () => {
        const heartbeat = await channelMessageService.heartbeatProcessing(
          messageId, claimStartedAtTs, CHANNEL_MESSAGE_PROCESSING_LEASE_MS,
        );
        if (!heartbeat.ok || !heartbeat.value) leaseLost = true;
      })().catch(() => { leaseLost = true; }).finally(() => { heartbeatRun = null; });
    }, CHANNEL_MESSAGE_PROCESSING_HEARTBEAT_MS);
    if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();

    async function failProcessing(errorMsg: string) {
      if (leaseLost) return ok({ status: 'in_progress' as const });
      const failed = await channelMessageService.markFailed(messageId, {
        expectedStatus: 'processing', processingStartedAtTs: claimStartedAtTs, errorMsg,
      });
      if (!failed.ok && failed.error.code === 'VERSION_CONFLICT') return ok({ status: 'in_progress' as const });
      return failed.ok ? ok({ status: 'failed' as const }) : failed;
    }

    async function renewProcessingClaim(): Promise<boolean> {
      if (heartbeatRun) await heartbeatRun;
      if (leaseLost) return false;
      try {
        const heartbeat = await channelMessageService.heartbeatProcessing(
          messageId, claimStartedAtTs, CHANNEL_MESSAGE_PROCESSING_LEASE_MS,
        );
        if (heartbeat.ok && heartbeat.value) return true;
      } catch {
        // A failed ownership check cannot authorize an outbound notification.
      }
      leaseLost = true;
      return false;
    }

    try {
      // ChannelIdentity lookup and the captured row identity jointly fence an
      // old queue item from a newly bound account, including teacher transfer.
      const binding = await identityService.resolveChannelBinding({
        platform: msg.channel,
        externalUserId: msg.fromExternalUserId,
      });
      if (!binding.ok) return await failProcessing(binding.error.message);
      if (!binding.value) {
        if (row.channelIdentityId || row.teacherId) return await failProcessing('接收消息时的微信关联已失效，请重新发送');
        const pending = await channelMessageService.markPending(row.id, claimStartedAtTs);
        if (!pending.ok && pending.error.code === 'VERSION_CONFLICT') return ok({ status: 'in_progress' as const });
        return pending.ok ? ok({ status: 'unbound' as const }) : pending;
      }
      if (row.channelIdentityId !== binding.value.channelIdentityId || row.teacherId !== binding.value.teacherId) {
        return await failProcessing('接收消息时的微信关联已失效，请重新发送');
      }
      const { teacherId, providerChannelId } = binding.value;
      if (msg.toExternalUserId && msg.toExternalUserId !== providerChannelId) {
        return await failProcessing('微信 Bot 绑定不匹配');
      }

      let reply: string | null = null;
      if (agentLoop) {
        const agentResult = await agentLoop.execute({ teacherId, message: msg, botId: providerChannelId });
        if (!agentResult.ok) return await failProcessing(agentResult.error.message);
        reply = agentResult.value.reply;
      }
      if (leaseLost) return ok({ status: 'in_progress' as const });

      if (reply && outbound) {
        // A successful result and its notification have distinct durable rows.
        // Recheck generation immediately before sending; the adapter also gets
        // the captured identity so it cannot route through a replacement link.
        const currentBinding = await identityService.resolveChannelBinding({
          platform: msg.channel, externalUserId: msg.fromExternalUserId,
        });
        if (!currentBinding.ok) return ok({ status: 'in_progress' as const });
        if (currentBinding.value?.teacherId === teacherId
          && currentBinding.value.channelIdentityId === row.channelIdentityId) {
          if (!await renewProcessingClaim()) return ok({ status: 'in_progress' as const });
          try {
            await outbound.sendReply({ teacherId, channelIdentityId: row.channelIdentityId ?? undefined,
              targetExternalUserId: msg.fromExternalUserId, text: reply, correlationId: msg.externalMessageId });
          } catch {
            // The outbound row remains sending/uncertain and is exposed as such
            // in message history; teaching work must not be run again.
          }
        }
      }

      const now = await clock.now();
      if (!now.ok) return ok({ status: 'in_progress' as const });
      if (!(now.value instanceof Date) || Number.isNaN(now.value.getTime())) {
        return ok({ status: 'in_progress' as const });
      }
      if (leaseLost) return ok({ status: 'in_progress' as const });
      const processed = await channelMessageService.markProcessed(row.id, {
        teacherId, processedAt: now.value, processingStartedAtTs: claimStartedAtTs,
      });
      if (!processed.ok && processed.error.code === 'VERSION_CONFLICT') return ok({ status: 'in_progress' as const });
      return processed.ok ? ok({ status: 'processed' as const }) : processed;
    } catch {
      return await failProcessing('微信处理未能确认完成，请在工作区核对已有结果后再继续');
    } finally {
      clearInterval(heartbeatTimer);
      await heartbeatRun;
    }
  }

  return { receiveWebhook, processMessage };
}
