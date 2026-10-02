import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { ok } from '@teacher-platform/contracts';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createSchedulingCommandService, type RecurrenceRuleInput } from '../../../src/features/scheduling-commands/index.js';
import { registerRecurringSchedulingProposals } from '../../../src/app/teaching-runtime/recurring-scheduling-proposals.js';
import { createRecurringSchedulingActionExecutors } from '../../../src/app/confirmation/recurring-scheduling-action-executor.js';
import { createTeachingRegistry } from '../../../src/app/teaching-runtime/create-teaching-registry.js';
import { createDatabaseConfirmableActionRegistry } from '../../../src/app/confirmation/database-confirmable-action-registry.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';

let database: IsolatedPostgres;
let prisma: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: 'synthetic-recurring-scheduling-secret-32' });

beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; }, 60_000);
afterAll(async () => { await database?.cleanup(); });

const command = () => createSchedulingCommandService({ getClient: async () => prisma, cipher, completionFactory: () => ({}) });

async function setup() {
  const teacherId = `recurring-proposal-${randomUUID()}`;
  const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
  const conversation = await tasks.createConversation({ teacherId });
  if (!conversation.ok) throw new Error('conversation');
  const student = await prisma.student.create({ data: { teacherId, name: '周期合成学生', grade: '高一' } });
  const initialRule: RecurrenceRuleInput = {
    startDate: '2090-09-23', weekdays: [new Date('2090-09-23T00:00:00Z').getUTCDay() || 7], endDate: '2090-10-01',
    start: '10:00', end: '11:00', location: '合成教室', participants: [student.id], format: '一对一', note: '原规则',
  };
  const created = await command().createRule(teacherId, { ...initialRule, clientRequestId: randomUUID() });
  if (!created.ok) throw new Error(created.error.message);
  const registry = createTeachingRegistry(async () => prisma);
  registerRecurringSchedulingProposals(registry, { getClient: async () => prisma, teacherId,
    conversationId: conversation.value.id, signer, cipher });
  const transaction = createConfirmationTransactionPort({ rawPrisma: prisma, cipher, registryFactory(tx) {
    const base = createDatabaseConfirmableActionRegistry(tx, { cipher });
    const extra = createRecurringSchedulingActionExecutors(tx, cipher);
    return { get(actionName: string) {
      const executor = (extra as Record<string, typeof extra[keyof typeof extra]>)[actionName];
      return executor ? ok(executor) : base.get(actionName);
    } };
  } });
  const confirm = createConfirmPendingActionUseCase({ actionTokenSigner: signer, transaction });
  return { teacherId, conversationId: conversation.value.id, student, rule: created.value.recurrenceRules[0]!, registry, confirm };
}

async function propose(s: Awaited<ReturnType<typeof setup>>, name: string, args: unknown) {
  return s.registry.execute(name, args, { teacherId: s.teacherId });
}

async function confirmProposal(s: Awaited<ReturnType<typeof setup>>, pendingActionId: string) {
  const token = signer.sign(pendingActionId);
  if (!token.ok) throw new Error('action token');
  return s.confirm.confirm({ teacherId: s.teacherId, pendingActionId, actionToken: token.value });
}

async function createCancelledOccurrence(s: Awaited<ReturnType<typeof setup>>, day = '2090-11-03') {
  const schedules = command();
  const created = await schedules.saveOnce(s.teacherId, { day, start: '10:00', end: '11:00', location: '合成教室',
    participants: [s.student.id], format: '一对一', note: '', clientRequestId: randomUUID() });
  if (!created.ok) throw new Error(created.error.message);
  const schedule = created.value.schedules.find(item => item.day === day)!;
  const cancelled = await schedules.cancel(s.teacherId, schedule.id, { clientRequestId: randomUUID(), expectedUpdatedAt: schedule.updatedAt });
  if (!cancelled.ok) throw new Error(cancelled.error.message);
  return schedule;
}

describe('recurring scheduling proposals', () => {
  it('prepares pause without changing the rule, then confirms once and replays the exact receipt', async () => {
    const s = await setup();
    const prepared = await propose(s, 'scheduling.rule.setEnabled.prepare', { ruleId: s.rule.id, enabled: false });
    expect(prepared).toMatchObject({ ok: true, value: { status: 'pending_confirmation', saved: false } });
    if (!prepared.ok) return;
    expect(await prisma.recurrenceRule.findUniqueOrThrow({ where: { id: s.rule.id } })).toMatchObject({ enabled: true });
    expect(await prisma.schedulingWebMutationReceipt.count({ where: { teacherId: s.teacherId } })).toBe(1); // only original rule creation
    const action = await prisma.pendingAction.findUniqueOrThrow({ where: { id: prepared.value.pendingActionId } });
    expect(action).toMatchObject({ actionName: 'scheduling.rule.setEnabled', targetType: 'RecurrenceRule', targetId: s.rule.id });
    const confirmed = await confirmProposal(s, action.id);
    expect(confirmed).toMatchObject({ ok: true, value: { result: { summary: '重复规则已暂停', references: [{ type: 'RecurrenceRule', id: s.rule.id }] } } });
    expect(await prisma.recurrenceRule.findUniqueOrThrow({ where: { id: s.rule.id } })).toMatchObject({ enabled: false });
    expect(await prisma.conversationTurn.count({ where: { conversationId: s.conversationId,
      eventKey: `pending-action-result:${action.id}`, eventKind: 'pending_action_confirmation_result' } })).toBe(1);
    expect(await confirmProposal(s, action.id)).toEqual(confirmed);
    expect(await prisma.schedulingWebMutationReceipt.count({ where: { teacherId: s.teacherId } })).toBe(2);
    expect(await prisma.recurrenceRule.count({ where: { teacherId: s.teacherId } })).toBe(1);
  });

  it('rejects another teacher context and hides a foreign teacher rule from the proposal lookup', async () => {
    const s = await setup();
    const listed = await propose(s, 'scheduling.rules.list', {});
    expect(listed).toMatchObject({ ok: true, value: { rules: [{ id: s.rule.id }] } });
    const wrongContext = await s.registry.execute('scheduling.rule.setEnabled.prepare', { ruleId: s.rule.id, enabled: false }, { teacherId: `${s.teacherId}-other` });
    expect(wrongContext.ok).toBe(false);
    const otherTeacherId = `${s.teacherId}-other`;
    const otherStudent = await prisma.student.create({ data: { teacherId: otherTeacherId, name: '隔离学生', grade: '高一' } });
    const otherRule = await command().createRule(otherTeacherId, { ...{
      startDate: '2090-09-23', weekdays: [1], start: '12:00', end: '13:00', location: '另一教室',
      participants: [otherStudent.id], format: '一对一' as const,
    }, clientRequestId: randomUUID() });
    if (!otherRule.ok) throw new Error(otherRule.error.message);
    expect(await propose(s, 'scheduling.rules.list', {})).toMatchObject({ ok: true, value: { rules: [{ id: s.rule.id }] } });
    const foreignTarget = await propose(s, 'scheduling.rule.setEnabled.prepare', { ruleId: otherRule.value.recurrenceRules[0]!.id, enabled: false });
    expect(foreignTarget.ok).toBe(false);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.recurrenceRule.findUniqueOrThrow({ where: { id: otherRule.value.recurrenceRules[0]!.id } })).toMatchObject({ enabled: true });
  });

  it('replaces the rule only from the selected date and can end the replacement later', async () => {
    const s = await setup();
    const replacement: RecurrenceRuleInput = { startDate: '2090-09-23', weekdays: s.rule.weekdays, endDate: s.rule.endDate,
      enabled: s.rule.enabled, start: '14:00', end: '15:00', location: '新教室', participants: [s.student.id], format: '一对一', note: '替换规则' };
    const prepared = await propose(s, 'scheduling.rule.replaceFrom.prepare', { ruleId: s.rule.id, fromDate: '2090-09-23', rule: replacement });
    expect(prepared).toMatchObject({ ok: true, value: { saved: false, status: 'pending_confirmation' } });
    if (!prepared.ok) return;
    expect(await prisma.recurrenceRule.count({ where: { teacherId: s.teacherId } })).toBe(1);
    const replacementAction = await prisma.pendingAction.findUniqueOrThrow({ where: { id: prepared.value.pendingActionId } });
    const confirmed = await confirmProposal(s, replacementAction.id);
    expect(confirmed.ok).toBe(true);
    const newRule = await prisma.recurrenceRule.findFirstOrThrow({ where: { teacherId: s.teacherId, id: { not: s.rule.id } } });
    expect(newRule).toMatchObject({ startTime: '14:00', endTime: '15:00' });
    expect(await prisma.recurrenceRule.findUniqueOrThrow({ where: { id: s.rule.id } })).toMatchObject({ endDate: new Date('2090-09-22T00:00:00.000Z') });

    const end = await propose(s, 'scheduling.rule.endFrom.prepare', { ruleId: newRule.id, fromDate: '2090-09-29' });
    expect(end).toMatchObject({ ok: true, value: { saved: false, status: 'pending_confirmation' } });
    if (!end.ok) return;
    const endAction = await prisma.pendingAction.findUniqueOrThrow({ where: { id: end.value.pendingActionId } });
    expect((await confirmProposal(s, endAction.id)).ok).toBe(true);
    expect(await prisma.recurrenceRule.findUniqueOrThrow({ where: { id: newRule.id } })).toMatchObject({ endDate: new Date('2090-09-28T00:00:00.000Z') });
  });

  it('restores a cancelled occurrence on confirmation and replays its receipt', async () => {
    const s = await setup();
    const cancelled = await createCancelledOccurrence(s);
    const prepared = await propose(s, 'scheduling.restore.prepare', { scheduleId: cancelled.id });
    expect(prepared).toMatchObject({ ok: true, value: { saved: false, status: 'pending_confirmation' } });
    if (!prepared.ok) return;
    const action = await prisma.pendingAction.findUniqueOrThrow({ where: { id: prepared.value.pendingActionId } });
    expect(await prisma.schedule.findUniqueOrThrow({ where: { id: cancelled.id } })).toMatchObject({ status: 'cancelled' });
    const confirmed = await confirmProposal(s, action.id);
    expect(confirmed).toMatchObject({ ok: true, value: { result: { summary: '已恢复这次课程', references: [{ type: 'Schedule', id: cancelled.id }] } } });
    expect(await prisma.schedule.findUniqueOrThrow({ where: { id: cancelled.id } })).toMatchObject({ status: 'planned' });
    expect(await confirmProposal(s, action.id)).toEqual(confirmed);
    expect(await prisma.schedulingWebMutationReceipt.count({ where: { teacherId: s.teacherId,
      clientRequestId: `agent-confirmed:${action.id}` } })).toBe(1);
  });

  it('rolls back the confirmation claim when restoring a cancelled occurrence would conflict', async () => {
    const s = await setup();
    const cancelled = await createCancelledOccurrence(s);
    const prepared = await propose(s, 'scheduling.restore.prepare', { scheduleId: cancelled.id });
    expect(prepared).toMatchObject({ ok: true, value: { saved: false, status: 'pending_confirmation' } });
    if (!prepared.ok) return;
    const action = await prisma.pendingAction.findUniqueOrThrow({ where: { id: prepared.value.pendingActionId } });
    const conflicting = await command().saveOnce(s.teacherId, { day: cancelled.day, start: cancelled.start, end: cancelled.end,
      location: '占用教室', participants: [s.student.id], format: '一对一', note: '', clientRequestId: randomUUID() });
    expect(conflicting.ok).toBe(true);
    expect((await confirmProposal(s, action.id)).ok).toBe(false);
    expect(await prisma.pendingAction.findUniqueOrThrow({ where: { id: action.id } })).toMatchObject({ status: 'pending' });
    expect(await prisma.schedule.findUniqueOrThrow({ where: { id: cancelled.id } })).toMatchObject({ status: 'cancelled' });
    expect(await prisma.schedulingWebMutationReceipt.findMany({ where: { teacherId: s.teacherId,
      clientRequestId: `agent-confirmed:${action.id}` } })).toHaveLength(0);
  });

  it('rejects a stale rule version and leaves its pending action retryable', async () => {
    const s = await setup();
    const prepared = await propose(s, 'scheduling.rule.setEnabled.prepare', { ruleId: s.rule.id, enabled: false });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const action = await prisma.pendingAction.findUniqueOrThrow({ where: { id: prepared.value.pendingActionId } });
    await prisma.recurrenceRule.update({ where: { id: s.rule.id }, data: { updatedAtTs: new Date('2090-10-02T00:00:00.000Z') } });
    expect((await confirmProposal(s, action.id)).ok).toBe(false);
    expect(await prisma.pendingAction.findUniqueOrThrow({ where: { id: action.id } })).toMatchObject({ status: 'pending' });
    expect(await prisma.recurrenceRule.findUniqueOrThrow({ where: { id: s.rule.id } })).toMatchObject({ enabled: true });
    expect(await prisma.schedulingWebMutationReceipt.findMany({ where: { teacherId: s.teacherId,
      clientRequestId: `agent-confirmed:${action.id}` } })).toHaveLength(0);
  });
});
