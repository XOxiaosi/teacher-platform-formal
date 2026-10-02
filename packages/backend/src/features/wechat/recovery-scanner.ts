import { ok } from '@teacher-platform/contracts';
import type { TrustedClock } from '../../shared/trusted-clock/index.js';
import { channelMessageRowToInbound, deriveClientRequestId } from './agent-loop.js';
import { CHANNEL_MESSAGE_QUEUE_RECOVERY_DELAY_MS } from './channel-message-service.js';
import type {
  ChannelIdentityService,
  ChannelMessageService,
  QueuePort,
  WechatUnboundRecoveryScanner,
} from './types.js';

export type PersistedWechatExecutionState = 'absent' | 'not_started' | 'completed' | 'active' | 'uncertain';

export interface PersistedWechatExecutionSnapshot {
  execution: { id: string; status: string; stage: string };
  task: {
    currentExecutionId: string | null;
    status: string;
    attemptCount: number;
    steps: unknown[];
    resumeFromVersion: number | null;
    resumeExecutionId: string | null;
    leaseToken: string | null;
    leaseExpiresAtTs: Date | null;
  };
  assistantReplyExists: boolean;
}

/** Classify a tenant execution conservatively: a live lease blocks even when a reply event exists. */
export function classifyPersistedWechatExecution(
  snapshot: PersistedWechatExecutionSnapshot,
  now: Date,
): PersistedWechatExecutionState {
  const { execution, task } = snapshot;
  if (task.leaseExpiresAtTs && task.leaseExpiresAtTs > now) return 'active';
  if (task.leaseToken || task.currentExecutionId !== execution.id) return 'uncertain';

  const completedExecution = ['succeeded', 'partial', 'failed', 'waiting_input', 'waiting_confirmation'].includes(execution.status);
  const completedTask = ['succeeded', 'partial', 'failed', 'waiting_input'].includes(task.status);
  if (snapshot.assistantReplyExists && completedExecution && completedTask) return 'completed';
  if (snapshot.assistantReplyExists) return 'uncertain';

  const neverStarted = execution.status === 'queued' && execution.stage === 'conversation'
    && task.status === 'queued' && task.attemptCount === 0 && task.steps.length === 0
    && task.resumeFromVersion === null && task.resumeExecutionId === null && task.leaseExpiresAtTs === null;
  return neverStarted ? 'not_started' : 'uncertain';
}

/**
 * S3 未绑定恢复扫描（P8 t16，设计 p7-wechat-ilink-design.md §4.2/S3）。
 *
 * 入站消息在发送时未绑定 → status='new' 挂起；教师随后扫码绑定后，扫描器发现
 * ChannelIdentity 已解析 → markQueued + 重新入队（processMessage 幂等键防重复）；
 * 超过 maxPendingMs（默认 24h）仍未绑定 → 置 failed（防僵尸挂起堆积）。
 */

export interface CreateWechatUnboundRecoveryScannerOptions {
  channelMessageService: ChannelMessageService;
  identityService: ChannelIdentityService;
  queue: QueuePort;
  clock: TrustedClock;
  /** 扫描间隔（ms，默认 5 分钟）。 */
  intervalMs?: number;
  /** 未绑定最长挂起（ms，默认 24h）。 */
  maxPendingMs?: number;
  /** 队列消息的恢复延迟（ms，默认 30s）；处理中消息由数据库租约决定。 */
  queueRecoveryDelayMs?: number;
  /** 只读核对教师分库中的持久执行状态；检查失败时绝不重新入队。 */
  inspectPersistedMessage?: (input: { teacherId: string; clientRequestId: string }) => Promise<PersistedWechatExecutionState>;
}

export function createWechatUnboundRecoveryScanner(
  options: CreateWechatUnboundRecoveryScannerOptions,
): WechatUnboundRecoveryScanner {
  const intervalMs = options.intervalMs ?? 5 * 60 * 1000;
  const maxPendingMs = options.maxPendingMs ?? 24 * 60 * 60 * 1000;
  const queueRecoveryDelayMs = options.queueRecoveryDelayMs ?? CHANNEL_MESSAGE_QUEUE_RECOVERY_DELAY_MS;
  let timer: ReturnType<typeof setInterval> | null = null;

  async function scanOnce() {
    const time = await options.clock.now();
    if (!time.ok) return time;
    if (!(time.value instanceof Date) || !Number.isFinite(time.value.getTime())) return ok({ recovered: 0, failedStale: 0 });
    const now = time.value;
    const pending = await options.channelMessageService.listPending({
      queuedBefore: new Date(now.getTime() - queueRecoveryDelayMs), now,
    });
    if (!pending.ok) return pending;

    let recovered = 0;
    let failedStale = 0;
    for (const row of pending.value) {
      const binding = await options.identityService.resolveChannelBinding({
        platform: row.channel,
        externalUserId: row.fromExternalUserId,
      });
      if (!binding.ok) continue;

      if (row.status === 'new') {
        if (binding.value) {
          if (row.channelIdentityId !== binding.value.channelIdentityId || row.teacherId !== binding.value.teacherId) {
            const failed = await options.channelMessageService.markFailed(row.id, {
              expectedStatus: 'new', errorMsg: '接收消息时的微信关联已失效，请重新发送',
            });
            if (failed.ok) failedStale += 1;
            continue;
          }
          const queued = await options.channelMessageService.markQueued(row.id);
          if (!queued.ok) continue;
          const enqueued = await options.queue.enqueue(channelMessageRowToInbound(row));
          if (!enqueued.ok) continue;
          recovered += 1;
          continue;
        }

        // Messages received before a binding are never transferred to a later identity.
        if (row.createdAtTs.getTime() + maxPendingMs <= now.getTime()) {
          const failed = await options.channelMessageService.markFailed(row.id, {
            expectedStatus: 'new', errorMsg: '未绑定超时',
          });
          if (failed.ok) failedStale += 1;
        }
        continue;
      }

      if (row.status !== 'queued' && row.status !== 'processing') continue;

      if (binding.value && (row.channelIdentityId !== binding.value.channelIdentityId || row.teacherId !== binding.value.teacherId)) {
        const failed = await options.channelMessageService.markFailed(row.id, {
          expectedStatus: row.status,
          ...(row.status === 'processing' ? { processingStartedAtTs: row.processingStartedAtTs } : {}),
          errorMsg: '接收消息时的微信关联已失效，请重新发送',
        });
        if (failed.ok) failedStale += 1;
        continue;
      }
      if (!binding.value) {
        const failed = await options.channelMessageService.markFailed(row.id, {
          expectedStatus: row.status,
          ...(row.status === 'processing' ? { processingStartedAtTs: row.processingStartedAtTs } : {}),
          errorMsg: '微信关联已解除；请重新连接后发送新消息',
        });
        if (failed.ok) failedStale += 1;
        continue;
      }

      if (!options.inspectPersistedMessage) continue;
      let execution: PersistedWechatExecutionState;
      try {
        execution = await options.inspectPersistedMessage({
          teacherId: binding.value.teacherId,
          clientRequestId: deriveClientRequestId(row.externalMessageId, binding.value.providerChannelId),
        });
      } catch {
        // A tenant DB or receipt lookup failure is unknown state, never permission to replay.
        continue;
      }
      if (execution === 'active') continue;
      if (execution === 'uncertain') {
        const failed = await options.channelMessageService.markFailed(row.id, {
          expectedStatus: row.status,
          ...(row.status === 'processing' ? { processingStartedAtTs: row.processingStartedAtTs } : {}),
          errorMsg: '微信教学任务已开始但结果不确定；请先在工作区核对已保存内容，不会自动重放',
        });
        if (failed.ok) failedStale += 1;
        continue;
      }

      // No durable execution means the business task never began. A durable
      // assistant event means business work already finished: replaying the
      // channel row only retrieves that result and resumes its idempotent send.
      if (row.status === 'processing') {
        if (!row.processingStartedAtTs) continue;
        const reset = await options.channelMessageService.recoverProcessing(row.id, row.processingStartedAtTs, now);
        if (!reset.ok || !reset.value) continue;
      }
      const enqueued = await options.queue.enqueue(channelMessageRowToInbound(row));
      if (!enqueued.ok) continue;
      recovered += 1;
    }
    return ok({ recovered, failedStale });
  }

  return {
    start() {
      if (timer) return;
      timer = setInterval(() => {
        void scanOnce().catch(() => undefined);
      }, intervalMs);
      if (typeof timer.unref === 'function') timer.unref();
    },

    stop() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },

    scanOnce,
  };
}
