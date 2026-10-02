import type { Prisma, PrismaClient } from '@prisma/client';

export interface UsageCostReportInput {
  from?: unknown;
  to?: unknown;
  teacherId?: unknown;
  channel?: unknown;
  functionCategory?: unknown;
}

export interface UsageCostMetrics {
  calls: number;
  knownUsageCalls: number;
  unresolvedCalls: number;
  overrunCalls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostMicroCny: number;
  heldCostMicroCny: number;
  failedExecutions: number;
  cancelledExecutions: number;
  unknownExecutions: number;
}

export interface UsageCostBreakdown extends UsageCostMetrics {
  key: string;
}

export interface UsageCostTaskBreakdown extends UsageCostMetrics {
  taskId: string | null;
  teacherId: string;
  channel: string;
  functionCategory: string;
}

export interface UsageCostReport {
  from: string;
  to: string;
  filters: { teacherId?: string; channel?: string; functionCategory?: string };
  totals: UsageCostMetrics;
  byDay: UsageCostBreakdown[];
  byTeacher: UsageCostBreakdown[];
  byChannel: UsageCostBreakdown[];
  byFunction: UsageCostBreakdown[];
  byTask: UsageCostTaskBreakdown[];
  otherOperatingCosts: { status: 'unregistered'; amountMicroCny: null };
}

export class UsageCostReportError extends Error {
  constructor(message: string, readonly code: 'invalid' | 'unavailable' = 'invalid') {
    super(message);
    this.name = 'UsageCostReportError';
  }
}

type Reservation = Awaited<ReturnType<PrismaClient['aiBudgetReservation']['findMany']>>[number];
type Outcome = 'failed' | 'cancelled' | 'outcome_unknown' | 'other';

const PAGE_SIZE = 500;
const MAX_RANGE_MS = 366 * 24 * 60 * 60 * 1000;
const UNCLASSIFIED = 'unclassified';
const zeroMetrics = (): UsageCostMetrics => ({
  calls: 0, knownUsageCalls: 0, unresolvedCalls: 0, overrunCalls: 0,
  promptTokens: 0, completionTokens: 0, totalTokens: 0,
  estimatedCostMicroCny: 0, heldCostMicroCny: 0,
  failedExecutions: 0, cancelledExecutions: 0, unknownExecutions: 0,
});

function parseDate(value: unknown, field: string): Date {
  if (typeof value !== 'string' || value.trim() === '') throw new UsageCostReportError(`${field} 必填（ISO 时间）`);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new UsageCostReportError(`${field} 必须是合法 ISO 时间`);
  return date;
}

function parseFilter(value: unknown, field: string): string | undefined {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string' || value.length > 160 || !/^[a-zA-Z0-9:_-]+$/.test(value)) {
    throw new UsageCostReportError(`${field} 筛选值无效`);
  }
  return value;
}

function dayInChina(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const part = (type: string) => parts.find(item => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function label(value: string | null | undefined): string {
  return value && value.trim() !== '' ? value : UNCLASSIFIED;
}

function outcomeOf(value: string | null | undefined): Outcome {
  if (value === 'failed') return 'failed';
  if (value === 'cancelled') return 'cancelled';
  if (value === 'outcome_unknown') return 'outcome_unknown';
  return 'other';
}

function emptyAccumulator() {
  const metrics = zeroMetrics();
  const executions = { failed: new Set<string>(), cancelled: new Set<string>(), unknown: new Set<string>() };
  return { metrics, executions };
}

function addReservation(
  accumulator: ReturnType<typeof emptyAccumulator>,
  row: Reservation,
  outcome: Outcome,
  identity: string,
) {
  const metrics = accumulator.metrics;
  metrics.calls += 1;
  const resolved = ['reported', 'overrun', 'reconciled'].includes(row.state)
    && row.promptTokens !== null && row.completionTokens !== null;
  if (resolved) {
    metrics.knownUsageCalls += 1;
    metrics.promptTokens += row.promptTokens!;
    metrics.completionTokens += row.completionTokens!;
    metrics.totalTokens += row.promptTokens! + row.completionTokens!;
    // The stored settled amount uses the rates accepted at reservation time.
    // It is an estimate, never a provider invoice amount.
    metrics.estimatedCostMicroCny += row.heldCostMicroCny;
  } else {
    metrics.unresolvedCalls += 1;
    metrics.heldCostMicroCny += row.heldCostMicroCny;
  }
  if (row.state === 'overrun') metrics.overrunCalls += 1;

  const executionKey = row.executionId ? JSON.stringify([row.teacherId, row.taskId, row.executionId]) : identity;
  if (outcome === 'failed' && !accumulator.executions.failed.has(executionKey)) {
    accumulator.executions.failed.add(executionKey);
    metrics.failedExecutions += 1;
  } else if (outcome === 'cancelled' && !accumulator.executions.cancelled.has(executionKey)) {
    accumulator.executions.cancelled.add(executionKey);
    metrics.cancelledExecutions += 1;
  } else if (outcome === 'outcome_unknown' && !accumulator.executions.unknown.has(executionKey)) {
    accumulator.executions.unknown.add(executionKey);
    metrics.unknownExecutions += 1;
  }
}

function breakdown<T extends string>(map: Map<T, ReturnType<typeof emptyAccumulator>>): UsageCostBreakdown[] {
  return [...map.entries()]
    .map(([key, value]) => ({ key, ...value.metrics }))
    .sort((a, b) => b.calls - a.calls || a.key.localeCompare(b.key));
}

async function loadReservations(
  prisma: Pick<PrismaClient, 'aiBudgetReservation'>,
  where: NonNullable<Parameters<PrismaClient['aiBudgetReservation']['findMany']>[0]>['where'],
): Promise<Reservation[]> {
  const rows: Reservation[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await prisma.aiBudgetReservation.findMany({
      where,
      orderBy: [{ createdAtTs: 'asc' }, { id: 'asc' }],
      take: PAGE_SIZE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    rows.push(...page);
    if (page.length < PAGE_SIZE) return rows;
    cursor = page.at(-1)!.id;
  }
}

export function createUsageCostReportService(prisma: Pick<PrismaClient, 'aiBudgetReservation' | 'providerUsage'>) {
  return {
    async report(input: UsageCostReportInput): Promise<UsageCostReport> {
      const from = parseDate(input.from, 'from');
      const to = parseDate(input.to, 'to');
      if (from >= to || to.getTime() - from.getTime() > MAX_RANGE_MS) {
        throw new UsageCostReportError('时间范围须满足 from < to 且不超过 366 天');
      }
      const teacherId = parseFilter(input.teacherId, 'teacherId');
      const channel = parseFilter(input.channel, 'channel');
      const functionCategory = parseFilter(input.functionCategory, 'functionCategory');
      const metadataFilters: Prisma.AiBudgetReservationWhereInput[] = [];
      const addMetadataFilter = (field: 'channel' | 'functionCategory', value: string | undefined) => {
        if (!value) return;
        if (value === UNCLASSIFIED) {
          metadataFilters.push({ OR: [{ [field]: null }, { [field]: '' }, { [field]: UNCLASSIFIED }] });
        } else {
          metadataFilters.push({ [field]: value });
        }
      };
      addMetadataFilter('channel', channel);
      addMetadataFilter('functionCategory', functionCategory);
      const where: Prisma.AiBudgetReservationWhereInput = {
        createdAtTs: { gte: from, lt: to },
        ...(teacherId ? { teacherId } : {}),
        ...(metadataFilters.length > 0 ? { AND: metadataFilters } : {}),
      };
      let reservations: Reservation[];
      try {
        reservations = await loadReservations(prisma, where);
      } catch (error) {
        void error;
        throw new UsageCostReportError('用量报表暂时无法读取', 'unavailable');
      }

      const executionOwners = new Map<string, { teacherId: string; taskId: string; executionId: string }>();
      for (const row of reservations) {
        // New budget-backed teaching calls always carry the trusted task and
        // execution IDs needed by the existing ProviderUsage composite index.
        if (!row.taskId || !row.executionId) continue;
        const key = JSON.stringify([row.teacherId, row.taskId, row.executionId]);
        executionOwners.set(key, { teacherId: row.teacherId, taskId: row.taskId, executionId: row.executionId });
      }
      const owners = [...executionOwners.values()];
      const outcomes = new Map<string, Outcome>();
      try {
        for (let offset = 0; offset < owners.length; offset += PAGE_SIZE) {
          const batch = owners.slice(offset, offset + PAGE_SIZE);
          const summaryRows = await prisma.providerUsage.findMany({
            where: { OR: batch.map(owner => ({ teacherId: owner.teacherId, taskId: owner.taskId, executionId: owner.executionId })) },
            select: { teacherId: true, taskId: true, executionId: true, outcome: true },
          });
          for (const row of summaryRows) {
            if (!row.taskId || !row.executionId) continue;
            const key = JSON.stringify([row.teacherId, row.taskId, row.executionId]);
            if (!executionOwners.has(key)) continue;
            const value = outcomeOf(row.outcome);
            const previous = outcomes.get(key);
            const rank = (outcome: Outcome) => outcome === 'failed' ? 3 : outcome === 'cancelled' ? 2 : outcome === 'outcome_unknown' ? 1 : 0;
            if (!previous || rank(value) > rank(previous)) outcomes.set(key, value);
          }
        }
      } catch (error) {
        void error;
        throw new UsageCostReportError('用量结果状态暂时无法读取', 'unavailable');
      }

      const totals = emptyAccumulator();
      const days = new Map<string, ReturnType<typeof emptyAccumulator>>();
      const teachers = new Map<string, ReturnType<typeof emptyAccumulator>>();
      const channels = new Map<string, ReturnType<typeof emptyAccumulator>>();
      const functions = new Map<string, ReturnType<typeof emptyAccumulator>>();
      const tasks = new Map<string, ReturnType<typeof emptyAccumulator> & { taskId: string | null; teacherId: string; channel: string; functionCategory: string }>();
      for (const row of reservations) {
        const rowChannel = label(row.channel);
        const rowFunction = label(row.functionCategory);
        const key = row.taskId && row.executionId ? JSON.stringify([row.teacherId, row.taskId, row.executionId]) : '';
        const outcome = key ? outcomes.get(key) ?? 'other' : 'other';
        const identity = row.id;
        const targets = [
          [days, dayInChina(row.createdAtTs)],
          [teachers, row.teacherId],
          [channels, rowChannel],
          [functions, rowFunction],
        ] as const;
        addReservation(totals, row, outcome, identity);
        for (const [map, key] of targets) {
          const bucket = map.get(key) ?? emptyAccumulator();
          addReservation(bucket, row, outcome, identity);
          map.set(key, bucket);
        }
        const taskKey = `${row.teacherId}:${row.taskId ?? ''}:${rowChannel}:${rowFunction}`;
        let task = tasks.get(taskKey);
        if (!task) {
          task = { ...emptyAccumulator(), taskId: row.taskId, teacherId: row.teacherId, channel: rowChannel, functionCategory: rowFunction };
          tasks.set(taskKey, task);
        }
        addReservation(task, row, outcome, identity);
      }
      const byTask = [...tasks.values()]
        .map(({ taskId, teacherId: rowTeacherId, channel: rowChannel, functionCategory: rowFunction, metrics }) => ({
          taskId, teacherId: rowTeacherId, channel: rowChannel, functionCategory: rowFunction, ...metrics,
        }))
        .sort((a, b) => b.calls - a.calls || (a.taskId ?? '').localeCompare(b.taskId ?? ''));

      return {
        from: from.toISOString(), to: to.toISOString(),
        filters: { ...(teacherId ? { teacherId } : {}), ...(channel ? { channel } : {}), ...(functionCategory ? { functionCategory } : {}) },
        totals: totals.metrics,
        byDay: breakdown(days), byTeacher: breakdown(teachers), byChannel: breakdown(channels),
        byFunction: breakdown(functions), byTask,
        otherOperatingCosts: { status: 'unregistered', amountMicroCny: null },
      };
    },
  };
}

export type UsageCostReportService = ReturnType<typeof createUsageCostReportService>;
