import type { ModelCallLog } from './ai-operations.js';
import { randomUUID } from 'node:crypto';
import { AiBudgetError } from '../../features/provider-usage/ai-budget-policy.js';
import type { AiBudgetReservationMetadata, AiBudgetService } from '../../features/provider-usage/ai-budget-service.js';
import type { DshHostBudgetCall, DshHostBudgetPolicy, DshHostBudgetResult } from './dsh-adapter-contract.js';

export type DshBudgetService = Pick<AiBudgetService, 'policy' | 'reserve' | 'settle'>;

/** Owns call IDs in the parent process. A killed host deliberately leaves its
 * durable reservation held; only an acknowledged settlement can lower it. */
export function createDshBudgetBridge(input: { service: DshBudgetService; teacherId: string; sessionId: string; executionId: string; policy: DshHostBudgetPolicy;
  metadata?: AiBudgetReservationMetadata; limitExecutionAttempts?: true; requestId?: string; onCall?: (call: ModelCallLog) => Promise<void> }) {
  const metadata = input.limitExecutionAttempts ? { ...input.metadata, executionId: input.executionId } : input.metadata;
  const invocation = randomUUID(); let expected = 1; let current: number | null = null; let failed = false;
  let reservedCalls = 0; let reportedCalls = 0; let inputTokens = 0; let outputTokens = 0;
  let latest: ModelCallLog | undefined;
  return {
    async recordTool(name: string) {
      if (latest) { latest.toolNames.push(name); await input.onCall?.(latest); }
    },
    get pending() { return current !== null; },
    /** Parent-observed durable calls, including unknown settlements across retries. */
    get usage() {
      if (reservedCalls === 0) return null;
      const reported = reportedCalls === reservedCalls;
      // A committed hold is not proof that the provider was reached.
      return { modelCalls: reported ? reportedCalls : null, inputTokens: reported ? inputTokens : null,
        outputTokens: reported ? outputTokens : null, toolCalls: 0, synthetic: false,
        usageStatus: reported ? 'reported' as const : 'unknown' as const };
    },
    async handle(value: Record<string, unknown>): Promise<DshHostBudgetResult> {
      const frame = value as unknown as DshHostBudgetCall;
      const reserving = frame.type === 'budget_reserve';
      const keys = reserving ? ['type', 'sessionId', 'executionId', 'callId'] : ['type', 'sessionId', 'executionId', 'callId', 'usage'];
      if (failed || !['budget_reserve', 'budget_settle'].includes(frame.type) || Object.keys(value).some(key => !keys.includes(key))
        || frame.sessionId !== input.sessionId || frame.executionId !== input.executionId
        || !Number.isSafeInteger(frame.callId) || frame.callId < 1
        || (reserving ? current !== null || frame.callId !== expected : current !== frame.callId)) {
        failed = true; throw new AiBudgetError('invalid', 'AI 调用额度协议无法核验，已停止后续调用');
      }
      const id = `${invocation}:${frame.callId}`;
      try {
        if (reserving) {
          await input.service.reserve({ id, teacherId: input.teacherId, model: input.policy.model, settingsVersion: input.policy.version,
            ...(metadata ? { metadata } : {}),
            ...(input.limitExecutionAttempts ? { limitExecutionAttempts: true } : {}) });
          reservedCalls += 1;
          current = frame.callId; expected += 1;
          latest = { id, requestId: input.requestId ?? input.executionId, teacherId: input.teacherId, round: frame.callId, inputTokens: null, cacheHitTokens: null, outputTokens: null, toolNames: [] };
          await input.onCall?.(latest);
        } else {
          const usage = frame.usage;
          if (usage !== null && (!usage || typeof usage !== 'object' || Array.isArray(usage)
            || Object.keys(usage).some(key => !['promptTokens', 'completionTokens', 'cacheHitTokens'].includes(key))
            || ![usage.promptTokens, usage.completionTokens].every(count => Number.isSafeInteger(count) && count >= 0)
            || usage.cacheHitTokens !== undefined && (!Number.isSafeInteger(usage.cacheHitTokens) || usage.cacheHitTokens < 0 || usage.cacheHitTokens > usage.promptTokens))) {
            throw new AiBudgetError('invalid', 'AI 用量无法核验，额度继续保留');
          }
          const settled = await input.service.settle(id, input.teacherId, usage);
          if (usage !== null && ['reported', 'overrun', 'reconciled'].includes(settled.state)) {
            reportedCalls += 1; inputTokens += usage.promptTokens; outputTokens += usage.completionTokens;
          }
          if (latest) {
            latest.inputTokens = usage?.promptTokens ?? null; latest.outputTokens = usage?.completionTokens ?? null;
            latest.cacheHitTokens = usage?.cacheHitTokens ?? null; await input.onCall?.(latest);
          }
          current = null;
          if (settled.state === 'overrun') throw new AiBudgetError('unknown', '供应商用量超出本次预占，已暂停后续 AI 调用，请核对用量');
        }
      } catch (failure) { failed = true; throw failure; }
      return { type: 'budget_result', phase: reserving ? 'reserve' : 'settle', sessionId: input.sessionId,
        executionId: input.executionId, callId: frame.callId, ok: true };
    },
  };
}
