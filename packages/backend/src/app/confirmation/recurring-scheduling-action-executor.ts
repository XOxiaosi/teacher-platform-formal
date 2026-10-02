import type { Prisma } from '@prisma/client';
import { err, internalError, notFound, ok, validationError, type Result, type CommonError } from '@teacher-platform/contracts';
import { createSchedulingCommandService, SchedulingCommandRollback, type RecurrenceRuleInput } from '../../features/scheduling-commands/index.js';
import { parseRfc3339Instant } from '../../features/feedback/rfc3339-instant.js';
import type { FieldCipher } from '../../shared/field-encryption/index.js';
import type { ConfirmableActionExecutionResult, ConfirmableActionExecutor, ConfirmableActionExecutorInput } from './types.js';
import type { RecurringSchedulingActionName } from '../teaching-runtime/recurring-scheduling-proposals.js';
import { parseRecurringRuleInput } from '../teaching-runtime/recurring-scheduling-proposals.js';

const invalid = (message: string) => err(validationError(message, 'parameters'));
const plain = (value: unknown): value is Record<string, unknown> => Boolean(value)
  && typeof value === 'object' && !Array.isArray(value)
  && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

function validDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every(key => Object.hasOwn(value, key));
}

function successful(summary: string, type: 'Schedule' | 'RecurrenceRule', id: string) {
  return ok<ConfirmableActionExecutionResult>({ summary, references: [{ type, id }] });
}

interface RuleParameters {
  ruleId: string;
  expectedUpdatedAt: string;
}

function readRuleParameters(input: ConfirmableActionExecutorInput, expectedKeys: readonly string[]): Result<RuleParameters & Record<string, unknown>, CommonError> {
  if ((input.target.type as string) !== 'RecurrenceRule' || !plain(input.parameters)
    || !exactKeys(input.parameters, expectedKeys)
    || typeof input.parameters.ruleId !== 'string' || input.parameters.ruleId !== input.target.id
    || typeof input.parameters.expectedUpdatedAt !== 'string' || !parseRfc3339Instant(input.parameters.expectedUpdatedAt)) {
    return invalid('待确认重复规则与版本快照不匹配，请重新准备确认卡');
  }
  return ok(input.parameters as RuleParameters & Record<string, unknown>);
}

function readScheduleParameters(input: ConfirmableActionExecutorInput): Result<{ scheduleId: string; expectedUpdatedAt: string }, CommonError> {
  if (input.target.type !== 'Schedule' || !plain(input.parameters)
    || !exactKeys(input.parameters, ['scheduleId', 'expectedUpdatedAt'])
    || typeof input.parameters.scheduleId !== 'string' || input.parameters.scheduleId !== input.target.id
    || typeof input.parameters.expectedUpdatedAt !== 'string' || !parseRfc3339Instant(input.parameters.expectedUpdatedAt)) {
    return invalid('待恢复课程与版本快照不匹配，请重新准备确认卡');
  }
  return ok(input.parameters as { scheduleId: string; expectedUpdatedAt: string });
}

function service(tx: Prisma.TransactionClient, cipher?: FieldCipher) {
  return createSchedulingCommandService({ getClient: async () => tx, cipher, completionFactory: () => ({}) });
}

async function run<T>(command: () => Promise<Result<T, CommonError>>): Promise<Result<T, CommonError>> {
  try { return await command(); }
  catch (cause) {
    if (cause instanceof SchedulingCommandRollback) return cause.result as Result<T, CommonError>;
    throw cause;
  }
}

function runRuleCommand(
  tx: Prisma.TransactionClient,
  cipher: FieldCipher | undefined,
  operation: 'set-enabled' | 'replace-from' | 'end-from',
): ConfirmableActionExecutor {
  return { async execute(input) {
    const expected = operation === 'set-enabled' ? ['ruleId', 'expectedUpdatedAt', 'enabled']
      : operation === 'replace-from' ? ['ruleId', 'expectedUpdatedAt', 'fromDate', 'rule']
        : ['ruleId', 'expectedUpdatedAt', 'fromDate'];
    const parsed = readRuleParameters(input, expected);
    if (!parsed.ok) return parsed;
    const common = { clientRequestId: `agent-confirmed:${input.pendingActionId}`, expectedUpdatedAt: parsed.value.expectedUpdatedAt };
    if (operation === 'set-enabled') {
      if (typeof parsed.value.enabled !== 'boolean') return invalid('重复规则状态无效');
      const result = await run(() => service(tx, cipher).setRuleEnabled(input.teacherId, parsed.value.ruleId,
        { ...common, enabled: parsed.value.enabled as boolean }));
      if (!result.ok) return result;
      const rule = result.value.recurrenceRules.find(item => item.id === parsed.value.ruleId);
      return rule ? successful(`重复规则已${rule.enabled ? '恢复' : '暂停'}`, 'RecurrenceRule', rule.id)
        : err(internalError('重复规则保存后回读缺失'));
    }
    if (!validDay(parsed.value.fromDate)) return invalid('作用日期无效');
    if (operation === 'end-from') {
      const result = await run(() => service(tx, cipher).endRule(input.teacherId, parsed.value.ruleId,
        { ...common, fromDate: parsed.value.fromDate as string }));
      if (!result.ok) return result;
      const rule = result.value.recurrenceRules.find(item => item.id === parsed.value.ruleId);
      return rule ? successful(`已从 ${parsed.value.fromDate} 起结束重复规则`, 'RecurrenceRule', rule.id)
        : err(internalError('重复规则保存后回读缺失'));
    }
    const rule = parseRecurringRuleInput(parsed.value.rule);
    if (!rule || rule.startDate < (parsed.value.fromDate as string)) return invalid('替换规则参数无效');
    const result = await run(() => service(tx, cipher).replaceRuleFrom(input.teacherId, parsed.value.ruleId,
      { ...common, fromDate: parsed.value.fromDate as string, rule: rule as RecurrenceRuleInput }));
    if (!result.ok) return result;
    const replacement = await tx.recurrenceRule.findFirst({ where: {
      teacherId: input.teacherId, clientRequestId: common.clientRequestId,
    }, select: { id: true } });
    return replacement ? successful(`已从 ${parsed.value.fromDate} 起替换重复规则`, 'RecurrenceRule', replacement.id)
      : err(internalError('替换后的重复规则保存回执缺失'));
  } };
}

function restoreExecutor(tx: Prisma.TransactionClient, cipher?: FieldCipher): ConfirmableActionExecutor {
  return { async execute(input) {
    const parsed = readScheduleParameters(input);
    if (!parsed.ok) return parsed;
    const result = await run(() => service(tx, cipher).restore(input.teacherId, parsed.value.scheduleId, {
      clientRequestId: `agent-confirmed:${input.pendingActionId}`,
      expectedUpdatedAt: parsed.value.expectedUpdatedAt,
    }));
    if (!result.ok) return result;
    const schedule = result.value.schedules.find(item => item.id === parsed.value.scheduleId);
    return schedule?.status === '已排期'
      ? successful('已恢复这次课程', 'Schedule', schedule.id)
      : err(internalError('课程恢复后回读缺失'));
  } };
}

/** Executors run inside the generic serializable confirmation transaction. */
export function createRecurringSchedulingActionExecutors(tx: Prisma.TransactionClient, cipher?: FieldCipher): Readonly<Record<RecurringSchedulingActionName, ConfirmableActionExecutor>> {
  return Object.freeze({
    'scheduling.rule.setEnabled': runRuleCommand(tx, cipher, 'set-enabled'),
    'scheduling.rule.replaceFrom': runRuleCommand(tx, cipher, 'replace-from'),
    'scheduling.rule.endFrom': runRuleCommand(tx, cipher, 'end-from'),
    'scheduling.restore': restoreExecutor(tx, cipher),
  });
}
