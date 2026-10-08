import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { err, notFound, ok, validationError } from '@teacher-platform/contracts';
import { createSchedulingCommandService, type RecurrenceRuleInput, type RecurrenceRuleView, type ScheduleView } from '../../features/scheduling-commands/index.js';
import { createPendingActionService, type ActionTokenSigner, type ConfirmableActionName, type PendingActionTargetType } from '../../features/pending-action/index.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import type { FieldCipher } from '../../shared/field-encryption/index.js';
import type { ToolRegistry } from '../../shared/tool-registry/types.js';

export const RECURRING_SCHEDULING_ACTIONS = [
  'scheduling.rule.setEnabled',
  'scheduling.rule.replaceFrom',
  'scheduling.rule.endFrom',
  'scheduling.restore',
] as const;

export type RecurringSchedulingActionName = (typeof RECURRING_SCHEDULING_ACTIONS)[number];

type Operation = 'set-enabled' | 'replace-from' | 'end-from' | 'restore';

export interface RecurringSchedulingProposalOptions {
  getClient: () => Promise<PrismaClient>;
  teacherId: string;
  conversationId: string;
  signer: ActionTokenSigner;
  cipher: FieldCipher;
}

interface PreparedAction {
  operation: Operation;
  actionName: RecurringSchedulingActionName;
  targetType: PendingActionTargetType;
  targetId: string;
  parameters: Record<string, unknown>;
  beforeSummary: string;
  afterSummary: string;
}

const invalid = (message: string) => err(validationError(message, 'arguments'));
const plain = (value: unknown): value is Record<string, unknown> => Boolean(value)
  && typeof value === 'object' && !Array.isArray(value)
  && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

function validDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function exactKeys(value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean {
  const keys = Object.keys(value);
  return required.every(key => Object.hasOwn(value, key))
    && keys.every(key => required.includes(key) || optional.includes(key));
}

/** Strict closed-shape parser shared with the confirmation executor. */
export function parseRecurringRuleInput(value: unknown): RecurrenceRuleInput | null {
  if (!plain(value) || !exactKeys(value,
    ['startDate', 'weekdays', 'start', 'end', 'location', 'participants', 'format'],
    ['endDate', 'enabled', 'note'])) return null;
  if (!validDay(value.startDate)
    || (value.endDate !== undefined && (!validDay(value.endDate) || value.endDate < value.startDate))
    || (value.enabled !== undefined && typeof value.enabled !== 'boolean')
    || typeof value.start !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/u.test(value.start)
    || typeof value.end !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/u.test(value.end) || value.end <= value.start
    || typeof value.location !== 'string' || !value.location.trim() || value.location.length > 500
    || (value.note !== undefined && (typeof value.note !== 'string' || value.note.length > 2_000))
    || (value.format !== '一对一' && value.format !== '小班')
    || !Array.isArray(value.weekdays) || value.weekdays.length < 1 || value.weekdays.length > 7
    || value.weekdays.some(day => !Number.isSafeInteger(day) || (day as number) < 1 || (day as number) > 7)
    || new Set(value.weekdays).size !== value.weekdays.length
    || !Array.isArray(value.participants) || value.participants.length < 1 || value.participants.length > 100
    || value.participants.some(id => typeof id !== 'string' || !id.trim() || id.length > 128)
    || new Set(value.participants).size !== value.participants.length
    || (value.format === '一对一' && value.participants.length !== 1)) return null;
  return {
    startDate: value.startDate,
    weekdays: [...value.weekdays] as number[],
    ...(value.endDate !== undefined ? { endDate: value.endDate as string } : {}),
    ...(value.enabled !== undefined ? { enabled: value.enabled as boolean } : {}),
    start: value.start,
    end: value.end,
    location: value.location,
    participants: [...value.participants] as string[],
    format: value.format,
    ...(value.note !== undefined ? { note: value.note as string } : {}),
  };
}

function dateTimeSummary(day: string, start: string, end: string) { return `${day} ${start}–${end}`; }
function ruleSummary(rule: RecurrenceRuleView) {
  const days = rule.weekdays.map(day => `周${['', '一', '二', '三', '四', '五', '六', '日'][day]}`).join('、');
  return `${days} ${rule.start}–${rule.end}，${rule.participants.length} 位学生，${rule.location}`;
}

function schemas(operation: Operation) {
  const string = { type: 'string' };
  const rule = {
    type: 'object', additionalProperties: false,
    properties: {
      startDate: { type: 'string', description: '北京时间 YYYY-MM-DD' },
      weekdays: { type: 'array', minItems: 1, maxItems: 7, items: { type: 'integer', minimum: 1, maximum: 7 } },
      endDate: { type: 'string', description: '可选结束日期 YYYY-MM-DD' },
      enabled: { type: 'boolean' }, start: { type: 'string', description: 'HH:mm' }, end: { type: 'string', description: 'HH:mm' },
      location: { type: 'string' }, participants: { type: 'array', minItems: 1, items: { type: 'string' } },
      format: { type: 'string', enum: ['一对一', '小班'] }, note: { type: 'string' },
    },
    required: ['startDate', 'weekdays', 'start', 'end', 'location', 'participants', 'format'],
  };
  if (operation === 'set-enabled') return { type: 'object', additionalProperties: false,
    properties: { ruleId: string, enabled: { type: 'boolean', description: 'false 暂停规则，true 恢复规则' } }, required: ['ruleId', 'enabled'] };
  if (operation === 'replace-from') return { type: 'object', additionalProperties: false,
    properties: { ruleId: string, fromDate: { type: 'string', description: '从该日期起替换后续重复安排，YYYY-MM-DD' }, rule }, required: ['ruleId', 'fromDate', 'rule'] };
  if (operation === 'end-from') return { type: 'object', additionalProperties: false,
    properties: { ruleId: string, fromDate: { type: 'string', description: '从该日期起结束重复安排，YYYY-MM-DD' } }, required: ['ruleId', 'fromDate'] };
  return { type: 'object', additionalProperties: false,
    properties: { scheduleId: string }, required: ['scheduleId'] };
}

function readArgs(operation: Operation, value: unknown): Record<string, unknown> | null {
  if (!plain(value)) return null;
  const shape = operation === 'set-enabled' ? ['ruleId', 'enabled']
    : operation === 'replace-from' ? ['ruleId', 'fromDate', 'rule']
      : operation === 'end-from' ? ['ruleId', 'fromDate'] : ['scheduleId'];
  if (!exactKeys(value, shape)) return null;
  if (operation === 'restore') return typeof value.scheduleId === 'string' && value.scheduleId.trim() && value.scheduleId.length <= 128 ? value : null;
  if (typeof value.ruleId !== 'string' || !value.ruleId.trim() || value.ruleId.length > 128) return null;
  if (operation === 'set-enabled') return typeof value.enabled === 'boolean' ? value : null;
  if (!validDay(value.fromDate)) return null;
  if (operation === 'replace-from' && !parseRecurringRuleInput(value.rule)) return null;
  return value;
}

function createCommandService(db: PrismaClient, options: RecurringSchedulingProposalOptions) {
  return createSchedulingCommandService({ getClient: async () => db, cipher: options.cipher, completionFactory: () => ({}) });
}

function actionFor(operation: Operation): RecurringSchedulingActionName {
  switch (operation) {
    case 'set-enabled': return 'scheduling.rule.setEnabled';
    case 'replace-from': return 'scheduling.rule.replaceFrom';
    case 'end-from': return 'scheduling.rule.endFrom';
    case 'restore': return 'scheduling.restore';
  }
}

function prepareAction(operation: Operation, args: Record<string, unknown>, rules: RecurrenceRuleView[], schedules: ScheduleView[]): PreparedAction | null {
  const actionName = actionFor(operation);
  if (operation === 'restore') {
    const schedule = schedules.find(item => item.id === args.scheduleId);
    if (!schedule) return null;
    if (schedule.status !== '已取消') throw new Error('该课程不是已取消状态，无需恢复');
    return { operation, actionName, targetType: 'Schedule', targetId: schedule.id,
      parameters: { scheduleId: schedule.id, expectedUpdatedAt: schedule.updatedAt },
      beforeSummary: `${dateTimeSummary(schedule.day, schedule.start, schedule.end)}；状态：已取消`,
      afterSummary: `恢复该次课程：${dateTimeSummary(schedule.day, schedule.start, schedule.end)}` };
  }
  const rule = rules.find(item => item.id === args.ruleId);
  if (!rule) return null;
  const base = { ruleId: rule.id, expectedUpdatedAt: rule.updatedAt };
  if (operation === 'set-enabled') {
    const enabled = args.enabled as boolean;
    if (rule.enabled === enabled) throw new Error(enabled ? '重复规则已经恢复，无需修改' : '重复规则已经暂停，无需修改');
    return { operation, actionName, targetType: 'RecurrenceRule' as PendingActionTargetType, targetId: rule.id,
      parameters: { ...base, enabled }, beforeSummary: `重复规则：${ruleSummary(rule)}；${rule.enabled ? '运行中' : '已暂停'}`,
      afterSummary: `${enabled ? '恢复' : '暂停'}重复规则：${ruleSummary(rule)}` };
  }
  const fromDate = args.fromDate as string;
  if (fromDate < rule.startDate) throw new Error('作用日期不能早于重复规则开始日期');
  if (operation === 'end-from') return { operation, actionName, targetType: 'RecurrenceRule' as PendingActionTargetType, targetId: rule.id,
    parameters: { ...base, fromDate }, beforeSummary: `重复规则：${ruleSummary(rule)}；开始日期 ${rule.startDate}${rule.endDate ? `；结束日期 ${rule.endDate}` : '；无结束日期'}`,
    afterSummary: `从 ${fromDate} 起结束重复规则：${ruleSummary(rule)}` };
  const parsed = parseRecurringRuleInput(args.rule);
  if (!parsed) return null;
  if (parsed.startDate < fromDate) throw new Error('替换规则开始日期不能早于所选作用日期');
  // Keep the current pause state unless the teacher explicitly changes it.
  const replacement = { ...parsed, enabled: parsed.enabled ?? rule.enabled };
  return { operation, actionName, targetType: 'RecurrenceRule' as PendingActionTargetType, targetId: rule.id,
    parameters: { ...base, fromDate, rule: replacement }, beforeSummary: `重复规则：${ruleSummary(rule)}；${rule.enabled ? '运行中' : '已暂停'}`,
    afterSummary: `从 ${fromDate} 起替换为：${ruleSummary({ ...rule, ...replacement, id: rule.id })}；${replacement.enabled ? '运行中' : '已暂停'}` };
}

async function createPending(options: RecurringSchedulingProposalOptions, db: PrismaClient, action: PreparedAction) {
  const now = await createDatabaseTrustedClock(db).now();
  if (!now.ok) return now;
  const key = `proposal:${createHash('sha256').update(JSON.stringify([
    options.teacherId, options.conversationId, action.actionName, action.parameters,
  ])).digest('hex')}`;
  const previous = await db.pendingAction.findMany({ where: {
    teacherId: options.teacherId, conversationId: options.conversationId, toolCallId: { startsWith: key },
  }, orderBy: { createdAtTs: 'desc' }, select: { toolCallId: true, status: true, expiresAtTs: true } });
  const reusable = previous.find(row => row.status === 'consumed' || row.status === 'executing'
    || (row.status === 'pending' && row.expiresAtTs > now.value));
  const toolCallId = reusable?.toolCallId ?? `${key}:${previous.length}`;
  const pendingActions = createPendingActionService({ prisma: db, cipher: options.cipher, actionTokenSigner: options.signer,
    conversationOwner: { async getOwnedConversation(input) {
      const row = await db.conversation.findFirst({ where: { id: input.conversationId, teacherId: input.teacherId, status: 'active' }, select: { id: true, status: true } });
      return row ? ok({ id: row.id, status: row.status }) : err(notFound('会话不存在'));
    } },
  });
  const created = await pendingActions.createPendingAction({
    teacherId: options.teacherId, conversationId: options.conversationId, toolCallId,
    actionName: action.actionName as ConfirmableActionName,
    target: { type: action.targetType, id: action.targetId }, parameters: action.parameters,
    beforeSummary: action.beforeSummary, afterSummary: action.afterSummary,
  });
  if (!created.ok) return created;
  return ok({ pendingActionId: created.value.pendingAction.id, toolCallId: created.value.pendingAction.toolCallId, summary: action.afterSummary,
    status: created.value.pendingAction.status === 'consumed' ? 'already_saved'
      : created.value.pendingAction.status === 'pending' ? 'pending_confirmation' : created.value.pendingAction.status,
    saved: created.value.pendingAction.status === 'consumed' });
}

const SPECS: Array<{ operation: Operation; name: string; description: string }> = [
  { operation: 'set-enabled', name: 'scheduling.rule.setEnabled.prepare', description: '准备暂停或恢复一条重复排课规则的确认卡；确认前不修改排课。恢复时会检查冲突。' },
  { operation: 'replace-from', name: 'scheduling.rule.replaceFrom.prepare', description: '准备从指定日期起替换重复排课规则的确认卡；只影响本次及以后，不改动既往历史；确认前不修改排课。' },
  { operation: 'end-from', name: 'scheduling.rule.endFrom.prepare', description: '准备从指定日期起结束重复排课规则的确认卡；确认前不修改排课。' },
  { operation: 'restore', name: 'scheduling.restore.prepare', description: '准备恢复一条已取消课程的确认卡；确认前不修改课程，恢复时会检查冲突。' },
];

/** Registers teacher-scoped confirmation proposals; preparation only reads business data. */
export function registerRecurringSchedulingProposals(registry: ToolRegistry, options: RecurringSchedulingProposalOptions): void {
  registry.register({ name: 'scheduling.rules.list', sideEffect: 'read',
    description: '查询当前老师的每周重复排课规则，包括规则编号、暂停状态、星期、范围和时间；用于管理前核对目标',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
  }, async (_args, context) => {
    if (context.teacherId !== options.teacherId) return err(notFound('会话不存在'));
    if (!plain(_args) || Object.keys(_args).length > 0) return invalid('重复规则查询不接受额外参数');
    const db = await options.getClient();
    const state = await createCommandService(db, options).state(options.teacherId);
    if (!state.ok) return state;
    return ok({ rules: state.value.recurrenceRules });
  });
  for (const spec of SPECS) registry.register({ name: spec.name, sideEffect: 'create', description: spec.description,
    parameters: schemas(spec.operation),
  }, async (raw, context) => {
    if (context.teacherId !== options.teacherId) return err(notFound('会话不存在'));
    const args = readArgs(spec.operation, raw);
    if (!args) return invalid('重复排课参数无效，请重新核对规则、日期和参与人');
    const db = await options.getClient();
    const state = await createCommandService(db, options).state(options.teacherId);
    if (!state.ok) return state;
    let action: PreparedAction | null;
    try { action = prepareAction(spec.operation, args, state.value.recurrenceRules, state.value.schedules); }
    catch (cause) { return invalid(cause instanceof Error ? cause.message : '重复排课参数无效'); }
    if (!action) return err(notFound(spec.operation === 'restore' ? '已取消课程不存在' : '重复规则不存在'));
    return createPending(options, db, action);
  });
}
