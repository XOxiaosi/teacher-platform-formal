import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createTeachingTaskRuntimeRunner } from '../../../src/app/teaching-runtime/task-runtime-runner.js';
import type { TeachingRuntimeDriver } from '../../../src/app/teaching-runtime/runtime-driver.js';
import { createActionTokenSigner, createPendingActionService } from '../../../src/features/pending-action/index.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';
import { createConversationService } from '../../../src/features/conversation/index.js';
import { extractToolCallIds } from '../../../src/app/routes/conversation-response.js';
import { createPaymentService, createLessonLedgerService } from '../../../src/features/payments/index.js';
import { createScheduleService } from '../../../src/features/scheduling/index.js';

let database: IsolatedPostgres;
let prisma: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: 'synthetic-historical-completion-secret-32' });

beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });

const request = (studentId: string) => ({
  studentId,
  sessions: [
    { day: '2026-09-12', start: '10:00', end: '12:00' },
    { day: '2026-09-26', start: '10:00', end: '12:00' },
  ],
  format: '小班',
  location: '待补充',
  deductionPerSession: 1,
});

async function setup() {
  const teacherId = `historical-completion-${randomUUID()}`;
  const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
  const conversation = await tasks.createConversation({ teacherId });
  if (!conversation.ok) throw new Error('conversation');
  const conversationId = conversation.value.id;
  const student = await prisma.student.create({ data: { teacherId, name: '合成朱翔', grade: '高一' } });
  const payment = await createPaymentService({ getClient: async () => prisma, cipher }).createPayment({
    teacherId, studentId: student.id, clientRequestId: randomUUID(), amount: 3900,
    lessonCount: 15, paidAt: new Date('2026-09-29T00:00:00+08:00'),
  });
  if (!payment.ok) throw new Error('payment');
  const conversations = createConversationService({ prisma, cipher });
  const pending = createPendingActionService({ prisma, cipher, actionTokenSigner: signer,
    conversationOwner: { getOwnedConversation: input => conversations.getConversation(input) } });
  const transaction = createConfirmationTransactionPort({ rawPrisma: prisma });
  const confirm = createConfirmPendingActionUseCase({ actionTokenSigner: signer, transaction });

  async function prepare() {
    const received = await tasks.receiveMessage({ teacherId, conversationId, clientRequestId: randomUUID(),
      message: '补录两次历史小班课，确认完课并各扣 1 次课时' });
    if (!received.ok) throw new Error('receipt');
    const driver: TeachingRuntimeDriver = { availability: 'test', runtimeVersion: 'dsh-v1', async run(input) {
      const prepared = await input.tools.execute('lessons.backfillComplete.prepare', request(student.id));
      if (!prepared.ok) return { ok: false, error: { ...prepared.error, retryable: false } };
      return { ok: true, value: { reply: '请核对一次确认卡。', sessionRef: `synthetic:${input.taskId}`,
        status: 'waiting_input', checkpoint: null,
        cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 1, synthetic: true } } };
    } };
    const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks, driver, actionTokenSigner: signer });
    const result = await runner.run({ teacherId, taskId: received.value.task.id });
    const turns = await conversations.listConversationTurnsPage({ teacherId, conversationId });
    if (!turns.ok) throw new Error('turns');
    const actions = await pending.listForConversationToolCalls({ teacherId, conversationId,
      toolCallIds: extractToolCallIds(turns.value.items) });
    if (!actions.ok || actions.value.length !== 1) throw new Error('confirmation');
    const action = actions.value[0];
    return { result, action, input: { teacherId, pendingActionId: action.pendingAction.id, actionToken: action.actionToken } };
  }

  return { teacherId, student, prepare, confirm };
}

describe('BUG-002 historical completion proposal', () => {
  it('uses one confirmation to create two completed sessions, two immutable deductions and a 15 to 13 balance', async () => {
    const s = await setup();
    const prepared = await s.prepare();
    expect(prepared.result.ok).toBe(true);
    expect(prepared.action.pendingAction.actionName).toBe('lessons.backfillComplete');
    expect(prepared.action.pendingAction.afterSummary).toContain('15 → 13');
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_deduction' } })).toBe(0);

    const confirmed = await s.confirm.confirm(prepared.input);
    expect(confirmed).toMatchObject({ ok: true, value: { result: { summary: expect.stringContaining('剩余 13 次') } } });
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId, status: 'completed' } })).toBe(2);
    expect(await prisma.lesson.count({ where: { teacherId: s.teacherId, studentId: s.student.id, status: 'attended' } })).toBe(2);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, studentId: s.student.id, entryType: 'attendance_deduction' } })).toBe(2);
    expect(await prisma.scheduleCompletionSnapshot.count({ where: { teacherId: s.teacherId, studentId: s.student.id } })).toBe(2);
    expect(await prisma.scheduleCompletionSnapshot.findMany({ where: { teacherId: s.teacherId, studentId: s.student.id },
      orderBy: { balanceBefore: 'desc' }, select: { balanceBefore: true, balanceAfter: true } })).toEqual([
      { balanceBefore: 15, balanceAfter: 14 }, { balanceBefore: 14, balanceAfter: 13 },
    ]);
    await expect(createLessonLedgerService({ getClient: async () => prisma, cipher }).calculateBalance({
      teacherId: s.teacherId, studentId: s.student.id,
    })).resolves.toMatchObject({ ok: true, value: { purchased: 15, attended: 2, remaining: 13 } });

    const replayEffects = () => Promise.all([
      prisma.lessonLedgerEntry.findMany({ where: { teacherId: s.teacherId }, orderBy: { id: 'asc' } }),
      prisma.lesson.findMany({ where: { teacherId: s.teacherId }, orderBy: { id: 'asc' } }),
      prisma.scheduleCompletionSnapshot.findMany({ where: { teacherId: s.teacherId }, orderBy: { id: 'asc' } }),
      prisma.changeLog.count({ where: { teacherId: s.teacherId } }),
      prisma.conversationTurn.count({ where: { teacherId: s.teacherId, eventKey: `pending-action-result:${prepared.input.pendingActionId}` } }),
    ]);
    const beforeReplay = await replayEffects();
    expect(await s.confirm.confirm(prepared.input)).toEqual(confirmed);
    expect(await replayEffects()).toEqual(beforeReplay);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_deduction' } })).toBe(2);
    await expect(createLessonLedgerService({ getClient: async () => prisma, cipher }).calculateBalance({
      teacherId: s.teacherId, studentId: s.student.id,
    })).resolves.toMatchObject({ ok: true, value: { purchased: 15, attended: 2, remaining: 13 } });
    const repeated = await s.prepare();
    expect(repeated.result.ok).toBe(true);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(2);
  });

  it('rolls back both sessions when a conflict appears before confirmation', async () => {
    const s = await setup();
    const prepared = await s.prepare();
    await prisma.schedule.create({ data: { teacherId: s.teacherId, type: 'lesson', title: '合成冲突课程',
      scheduledStartTs: new Date('2026-09-26T10:30:00+08:00'), scheduledEndTs: new Date('2026-09-26T11:30:00+08:00') } });

    expect((await s.confirm.confirm(prepared.input)).ok).toBe(false);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await prisma.lesson.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_deduction' } })).toBe(0);
    expect(await prisma.pendingAction.findUnique({ where: { id: prepared.input.pendingActionId } })).toMatchObject({ status: 'pending' });
  });

  it('reuses an exact existing course and refuses a stale balance snapshot', async () => {
    const reused = await setup();
    const schedules = createScheduleService({ getClient: async () => prisma, cipher });
    const existing = await schedules.createSchedule({ teacherId: reused.teacherId, clientRequestId: randomUUID(),
      type: 'lesson', participantIds: [reused.student.id], classFormat: 'small_group', location: '待补充',
      scheduledStart: new Date('2026-09-12T10:00:00+08:00'), scheduledEnd: new Date('2026-09-12T12:00:00+08:00') });
    expect(existing.ok).toBe(true);
    const prepared = await reused.prepare();
    expect((await reused.confirm.confirm(prepared.input)).ok).toBe(true);
    expect(await prisma.schedule.count({ where: { teacherId: reused.teacherId } })).toBe(2);
    expect(await prisma.schedule.findUnique({ where: { id: existing.ok ? existing.value.schedule.id : '' } })).toMatchObject({ status: 'completed' });

    const stale = await setup();
    const stalePrepared = await stale.prepare();
    await createPaymentService({ getClient: async () => prisma, cipher }).createPayment({ teacherId: stale.teacherId,
      studentId: stale.student.id, clientRequestId: randomUUID(), amount: 260, lessonCount: 1, paidAt: new Date('2026-09-29T01:00:00+08:00') });
    expect((await stale.confirm.confirm(stalePrepared.input)).ok).toBe(false);
    expect(await prisma.schedule.count({ where: { teacherId: stale.teacherId } })).toBe(0);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: stale.teacherId, entryType: 'attendance_deduction' } })).toBe(0);
  });

  it('repairs a completed attended lesson that is missing its deduction ledger entry', async () => {
    const s = await setup();
    const schedules = createScheduleService({ getClient: async () => prisma, cipher });
    const existing = await schedules.createSchedule({ teacherId: s.teacherId, clientRequestId: randomUUID(),
      type: 'lesson', participantIds: [s.student.id], classFormat: 'small_group', location: '待补充',
      scheduledStart: new Date('2026-09-12T10:00:00+08:00'), scheduledEnd: new Date('2026-09-12T12:00:00+08:00') });
    if (!existing.ok) throw new Error('schedule');
    await prisma.schedule.update({ where: { id: existing.value.schedule.id }, data: { status: 'completed' } });
    await prisma.lesson.create({ data: { teacherId: s.teacherId, studentId: s.student.id,
      scheduleId: existing.value.schedule.id, dateTs: new Date('2026-09-12T10:00:00+08:00'), status: 'attended' } });

    const prepared = await s.prepare();
    expect(prepared.action.pendingAction.afterSummary).toContain('14 → 13');
    expect((await s.confirm.confirm(prepared.input)).ok).toBe(true);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId, status: 'completed' } })).toBe(2);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, studentId: s.student.id,
      entryType: 'attendance_deduction' } })).toBe(2);
    await expect(createLessonLedgerService({ getClient: async () => prisma, cipher }).calculateBalance({
      teacherId: s.teacherId, studentId: s.student.id,
    })).resolves.toMatchObject({ ok: true, value: { purchased: 15, attended: 2, remaining: 13 } });
  });
});
