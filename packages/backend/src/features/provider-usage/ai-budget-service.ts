import type { Prisma, PrismaClient } from '@prisma/client';
import { AiBudgetError, budgetCost, chinaBudgetDay, validateBudgetPolicy, type AiBudgetPolicy } from './ai-budget-policy.js';

type Tx = Prisma.TransactionClient;
const ID = 'platform';
const UNRESOLVED_STATES = ['reserved', 'unknown', 'overrun'];
const EXECUTION_ATTEMPT_LIMIT = 8;
export interface AiBudgetReservationMetadata {
  taskId?: string;
  executionId?: string;
  channel?: string;
  functionCategory?: string;
}

function validateMetadata(value: AiBudgetReservationMetadata | undefined): Required<AiBudgetReservationMetadata> {
  const metadata = value ?? {};
  const result = {
    taskId: metadata.taskId ?? '',
    executionId: metadata.executionId ?? '',
    channel: metadata.channel ?? '',
    functionCategory: metadata.functionCategory ?? '',
  };
  if (Object.values(result).some(item => typeof item !== 'string' || item.length > 160
    || (item !== '' && !/^[a-zA-Z0-9:_-]+$/.test(item)))) {
    throw new AiBudgetError('invalid', 'AI 调用统计分类无效');
  }
  return result;
}

async function lock(tx: Tx) {
  // One shared-database lock serializes BOTH limits, including configuration
  // changes, across workers. ReadCommitted queries after the lock see commits.
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(20261002, 17) IS NULL AS locked`;
}
async function held(tx: Tx, dayKey: string, teacherId?: string) {
  const [sum, unresolved] = await Promise.all([
    // OR includes a same-day unresolved row exactly once. Older unresolved
    // attempts keep their complete durable hold in every subsequent day's
    // allowance until actual usage is settled; no timeout releases money.
    tx.aiBudgetReservation.aggregate({ where: { ...(teacherId ? { teacherId } : {}),
      OR: [{ dayKey }, { state: { in: UNRESOLVED_STATES } }] },
      _sum: { heldTokens: true, heldCostMicroCny: true } }),
    tx.aiBudgetReservation.count({ where: { ...(teacherId ? { teacherId } : {}), state: { in: UNRESOLVED_STATES } } }),
  ]);
  return { tokens: sum._sum.heldTokens ?? 0, costMicroCny: sum._sum.heldCostMicroCny ?? 0, unresolved };
}

export function createAiBudgetService(prisma: Pick<PrismaClient, 'aiBudgetSettings' | '$transaction'>) {
  return {
    async policy(): Promise<AiBudgetPolicy | null> {
      const row = await prisma.aiBudgetSettings.findUnique({ where: { id: ID } });
      return row ? { ...validateBudgetPolicy(Object.fromEntries(Object.entries(row).filter(([key]) => !['id', 'version', 'updatedAtTs'].includes(key)))), version: row.version } : null;
    },
    async configure(value: unknown, expectedVersion: number, actorEmail: string) {
      const policy = validateBudgetPolicy(value);
      budgetCost(policy.maxInputTokens, policy.maxOutputTokens, policy);
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || !actorEmail.trim()) throw new AiBudgetError('invalid', '额度版本或管理身份无效');
      return prisma.$transaction(async tx => {
        await lock(tx);
        const current = await tx.aiBudgetSettings.findUnique({ where: { id: ID } });
        if ((current?.version ?? 0) !== expectedVersion) throw new AiBudgetError('changed', '额度已由其他管理员修改，请刷新核对');
        const result = await tx.aiBudgetSettings.upsert({ where: { id: ID },
          create: { id: ID, ...policy }, update: { ...policy, version: { increment: 1 } } });
        await tx.adminAuditLog.create({ data: { actorEmail, action: 'ai-budget.configure', objectType: 'AiBudgetSettings', objectId: ID,
          detail: { before: current ? { ...current, updatedAtTs: current.updatedAtTs.toISOString() } : null,
            after: { ...result, updatedAtTs: result.updatedAtTs.toISOString() } } } });
        return result;
      });
    },
    async reserve(input: { id: string; teacherId: string; model: string; settingsVersion: number;
      metadata?: AiBudgetReservationMetadata; limitExecutionAttempts?: true }) {
      if (!/^[a-zA-Z0-9:_-]{1,160}$/.test(input.id)) throw new AiBudgetError('invalid', '调用编号无效');
      const metadata = validateMetadata(input.metadata);
      if (input.limitExecutionAttempts && !metadata.executionId) throw new AiBudgetError('invalid', '模型调用缺少本次执行编号');
      return prisma.$transaction(async tx => {
        await lock(tx);
        if (await tx.aiBudgetReservation.findUnique({ where: { id: input.id } })) throw new AiBudgetError('duplicate', '该调用已登记，请核对原执行结果');
        const teacher = await tx.teacherRegistry.findUnique({ where: { id: input.teacherId }, select: { status: true } });
        if (teacher?.status !== 'active') throw new AiBudgetError('unavailable', '账号当前不能调用教学 AI');
        const policy = await tx.aiBudgetSettings.findUnique({ where: { id: ID } });
        if (!policy) throw new AiBudgetError('unconfigured', '教学 AI 额度尚未配置，已保存资料仍可使用');
        if (policy.model !== input.model || policy.version !== input.settingsVersion) throw new AiBudgetError('changed', '教学 AI 配置已更新，请重新发起任务');
        if (input.limitExecutionAttempts && await tx.aiBudgetReservation.count({
          where: { teacherId: input.teacherId, executionId: metadata.executionId },
          take: EXECUTION_ATTEMPT_LIMIT,
        }) >= EXECUTION_ATTEMPT_LIMIT) {
          throw new AiBudgetError('execution_limit', `本次执行已达到 ${EXECUTION_ATTEMPT_LIMIT} 次模型调用上限。已保存的成果可继续使用。`);
        }
        const clock = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
        const dayKey = chinaBudgetDay(clock[0].now).day;
        const teacherHeld = await held(tx, dayKey, input.teacherId);
        const platformHeld = await held(tx, dayKey);
        // Unknown calls are still fully funded by held(), including across
        // midnight. A reported overrun invalidates that bound and continues to
        // block new spend for every teacher until explicitly reconciled.
        const overrun = await tx.aiBudgetReservation.count({ where: { state: 'overrun' } });
        if (overrun) throw new AiBudgetError('unknown', '供应商用量超出预占上限，教学 AI 暂停新调用；已保存资料仍可使用');
        const tokens = policy.maxInputTokens + policy.maxOutputTokens;
        const cost = budgetCost(policy.maxInputTokens, policy.maxOutputTokens, policy);
        if (teacherHeld.tokens + tokens > policy.teacherDailyTokens || teacherHeld.costMicroCny + cost > policy.teacherDailyCostMicroCny) {
          throw new AiBudgetError('teacher_limit', '可用 AI 额度不足，请稍后或额度更新后重试；待核对调用继续占用额度，已保存资料仍可使用');
        }
        if (platformHeld.tokens + tokens > policy.platformDailyTokens || platformHeld.costMicroCny + cost > policy.platformDailyCostMicroCny) {
          throw new AiBudgetError('platform_limit', '平台本日 AI 额度不足，已保存资料仍可使用');
        }
        return tx.aiBudgetReservation.create({ data: { id: input.id, teacherId: input.teacherId,
          model: input.model, settingsVersion: input.settingsVersion, dayKey,
          maxInputTokens: policy.maxInputTokens, maxOutputTokens: policy.maxOutputTokens,
          inputMicroCnyPerMillion: policy.inputMicroCnyPerMillion, outputMicroCnyPerMillion: policy.outputMicroCnyPerMillion,
          reservedTokens: tokens, reservedCostMicroCny: cost, heldTokens: tokens, heldCostMicroCny: cost,
          taskId: metadata.taskId || null, executionId: metadata.executionId || null,
          channel: metadata.channel || null, functionCategory: metadata.functionCategory || null } });
      }, { timeout: 10_000, maxWait: 10_000 });
    },
    async settle(id: string, teacherId: string, usage: { promptTokens: number; completionTokens: number } | null) {
      if (usage && ([usage.promptTokens, usage.completionTokens].some(value => !Number.isSafeInteger(value) || value < 0)
        || !Number.isSafeInteger(usage.promptTokens + usage.completionTokens))) throw new AiBudgetError('invalid', '供应商用量无效，额度继续保留');
      return prisma.$transaction(async tx => {
        await lock(tx);
        const row = await tx.aiBudgetReservation.findFirst({ where: { id, teacherId } });
        if (!row) throw new AiBudgetError('invalid', '调用登记不存在');
        if (row.state === 'reported' || row.state === 'overrun' || row.state === 'reconciled') {
          if (!usage || row.promptTokens !== usage.promptTokens || row.completionTokens !== usage.completionTokens) throw new AiBudgetError('changed', '用量结算结果不一致');
          return row;
        }
        const clock = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
        if (!usage) return tx.aiBudgetReservation.update({ where: { id }, data: { state: 'unknown', settledAtTs: clock[0].now } });
        const overrun = usage.promptTokens > row.maxInputTokens || usage.completionTokens > row.maxOutputTokens;
        return tx.aiBudgetReservation.update({ where: { id }, data: {
          promptTokens: usage.promptTokens, completionTokens: usage.completionTokens,
          state: overrun ? 'overrun' : 'reported', heldTokens: usage.promptTokens + usage.completionTokens,
          heldCostMicroCny: budgetCost(usage.promptTokens, usage.completionTokens, row), settledAtTs: clock[0].now } });
      });
    },
    async unresolved(cursor?: string) {
      if (cursor !== undefined && (typeof cursor !== 'string' || cursor.length > 160)) throw new AiBudgetError('invalid', '页码无效');
      return prisma.$transaction(async tx => {
        const rows = await tx.aiBudgetReservation.findMany({ where: { state: { in: ['reserved', 'unknown', 'overrun'] } },
          orderBy: [{ createdAtTs: 'asc' }, { id: 'asc' }], ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), take: 51,
          select: { id: true, teacherId: true, model: true, state: true, createdAtTs: true, heldTokens: true,
            heldCostMicroCny: true, promptTokens: true, completionTokens: true } });
        return { items: rows.slice(0, 50), nextCursor: rows.length > 50 ? rows[49].id : null };
      });
    },
    async reconcile(input: { id: string; expectedState: string; promptTokens: number; completionTokens: number; reference: string }, actorEmail: string) {
      if (!input || typeof input.id !== 'string' || typeof input.reference !== 'string'
        || input.reference.trim().length < 3 || input.reference.length > 300 || !actorEmail.trim()
        || [input.promptTokens, input.completionTokens].some(value => !Number.isSafeInteger(value) || value < 0 || value > 1_000_000_000)) {
        throw new AiBudgetError('invalid', '请提供核实后的完整用量和供应商凭证编号');
      }
      return prisma.$transaction(async tx => {
        await lock(tx);
        const row = await tx.aiBudgetReservation.findUnique({ where: { id: input.id } });
        if (!row || row.state !== input.expectedState || !['reserved', 'unknown', 'overrun'].includes(row.state)) {
          throw new AiBudgetError('changed', '该调用状态已变化，请刷新核对');
        }
        const clock = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
        // Never let an operator release a fresh hold for a live invocation.
        if (row.createdAtTs.getTime() > clock[0].now.getTime() - 15 * 60_000) throw new AiBudgetError('invalid', '调用仍可能处理中，请至少等待十五分钟并核对供应商凭证');
        const result = await tx.aiBudgetReservation.update({ where: { id: row.id }, data: {
          state: 'reconciled', promptTokens: input.promptTokens, completionTokens: input.completionTokens,
          heldTokens: input.promptTokens + input.completionTokens,
          heldCostMicroCny: budgetCost(input.promptTokens, input.completionTokens, row), settledAtTs: clock[0].now,
        } });
        await tx.adminAuditLog.create({ data: { actorEmail, action: 'ai-budget.reconcile', objectType: 'AiBudgetReservation', objectId: row.id,
          detail: { reference: input.reference.trim(), before: { state: row.state, heldTokens: row.heldTokens, heldCostMicroCny: row.heldCostMicroCny },
            after: { state: result.state, promptTokens: result.promptTokens, completionTokens: result.completionTokens,
              heldTokens: result.heldTokens, heldCostMicroCny: result.heldCostMicroCny } } } });
        return { id: row.id, state: result.state };
      });
    },
    async snapshot(teacherId?: string) {
      return prisma.$transaction(async tx => {
        await lock(tx);
        const clock = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
        const { day, resetsAt } = chinaBudgetDay(clock[0].now);
        const policy = await tx.aiBudgetSettings.findUnique({ where: { id: ID } });
        if (!policy) return { configured: false as const, day, resetsAt };
        const current = await held(tx, day, teacherId);
        const tokenLimit = teacherId ? policy.teacherDailyTokens : policy.platformDailyTokens;
        const costLimit = teacherId ? policy.teacherDailyCostMicroCny : policy.platformDailyCostMicroCny;
        const overrun = await tx.aiBudgetReservation.count({ where: { state: 'overrun' } });
        return { configured: true as const, day, resetsAt, tokenLimit, costLimitMicroCny: costLimit,
          heldTokens: current.tokens, heldCostMicroCny: current.costMicroCny, unresolvedCalls: current.unresolved,
          remainingTokens: Math.max(0, tokenLimit - current.tokens), remainingCostMicroCny: Math.max(0, costLimit - current.costMicroCny),
          reconciliationRequired: overrun > 0 };
      });
    },
  };
}
export type AiBudgetService = ReturnType<typeof createAiBudgetService>;
