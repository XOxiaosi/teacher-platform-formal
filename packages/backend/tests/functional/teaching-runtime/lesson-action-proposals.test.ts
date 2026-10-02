import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { err, internalError, ok } from '@teacher-platform/contracts';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createPaymentService, createLessonLedgerService } from '../../../src/features/payments/index.js';
import { createScheduleService } from '../../../src/features/scheduling/index.js';
import { createTeachingRegistry } from '../../../src/app/teaching-runtime/create-teaching-registry.js';
import { registerTeachingProposals } from '../../../src/app/teaching-runtime/teaching-proposals.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { createDatabaseConfirmableActionRegistry } from '../../../src/app/confirmation/database-confirmable-action-registry.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';

let database: IsolatedPostgres;
let prisma: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: 'synthetic-lesson-action-proposal-secret-32' });

beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });

async function setup() {
  const teacherId = `lesson-proposal-${randomUUID()}`;
  const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
  const conversation = await tasks.createConversation({ teacherId });
  if (!conversation.ok) throw new Error('conversation');
  const students = await Promise.all(['完课合成甲', '完课合成乙', '完课合成丙'].map(name =>
    prisma.student.create({ data: { teacherId, name, grade: '高一' } })));
  const payments = createPaymentService({ getClient: async () => prisma, cipher });
  for (const [index, lessonCount] of [5, 2].entries()) {
    const payment = await payments.createPayment({ teacherId, studentId: students[index]!.id, clientRequestId: randomUUID(),
      amount: lessonCount * 100, lessonCount, paidAt: new Date('2090-09-01T00:00:00+08:00') });
    if (!payment.ok) throw new Error('payment');
  }
  const created = await createScheduleService({ getClient: async () => prisma, cipher }).createSchedule({
    teacherId, clientRequestId: randomUUID(), type: 'lesson', participantIds: students.map(student => student.id),
    classFormat: 'small_group', location: '合成教室', scheduledStart: new Date('2090-09-23T02:00:00Z'),
    scheduledEnd: new Date('2090-09-23T04:00:00Z'),
  });
  if (!created.ok) throw new Error('schedule');

  const registry = createTeachingRegistry(async () => prisma);
  registerTeachingProposals(registry, { getClient: async () => prisma, teacherId, conversationId: conversation.value.id, signer, cipher });
  const transaction = createConfirmationTransactionPort({ rawPrisma: prisma, cipher });
  const confirm = createConfirmPendingActionUseCase({ actionTokenSigner: signer, transaction });
  return { teacherId, conversationId: conversation.value.id, students, schedule: created.value.schedule, registry, confirm };
}

async function prepare(s: Awaited<ReturnType<typeof setup>>, attendance: unknown) {
  return s.registry.execute('lessons.complete.prepare', { scheduleId: s.schedule.id, attendance }, { teacherId: s.teacherId });
}

async function confirmationInput(teacherId: string, pendingActionId: string) {
  const token = signer.sign(pendingActionId);
  if (!token.ok) throw new Error('action token');
  return { teacherId, pendingActionId, actionToken: token.value };
}

describe('formal scheduled lesson completion proposal', () => {
  it('prepares an immutable per-student preview and commits completion, ledgers, audit and WeChat receipt once', async () => {
    const s = await setup();
    const attendance = [
      { studentId: s.students[2]!.id, status: 'absent', deductionUnits: 0 },
      { studentId: s.students[0]!.id, status: 'attended', deductionUnits: 3 },
      { studentId: s.students[1]!.id, status: 'attended', deductionUnits: 0 },
    ];
    const proposed = await prepare(s, attendance);
    expect(proposed).toMatchObject({ ok: true, value: { status: 'pending_confirmation', saved: false,
      summary: expect.stringContaining('完课合成甲出勤，本次扣 3 次，余额 5→2') } });
    if (!proposed.ok) return;
    expect(proposed.value.summary).toContain('完课合成乙出勤，本次扣 0 次，余额 2→2');
    expect(proposed.value.summary).toContain('完课合成丙缺勤，本次扣 0 次，余额 0→0');
    expect(await prisma.schedule.findUniqueOrThrow({ where: { id: s.schedule.id } })).toMatchObject({ status: 'planned' });
    expect(await prisma.lesson.count({ where: { scheduleId: s.schedule.id } })).toBe(0);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId } })).toBe(2);

    const action = await prisma.pendingAction.findFirstOrThrow({ where: { teacherId: s.teacherId, actionName: 'scheduling.complete' } });
    const input = await confirmationInput(s.teacherId, action.id);
    const confirmed = await s.confirm.confirm({ ...input, source: 'wechat' });
    expect(confirmed).toMatchObject({ ok: true, value: { result: {
      summary: expect.stringContaining('完课合成甲出勤，本次扣 3 次，余额 5→2'),
      references: expect.arrayContaining([{ type: 'Schedule', id: s.schedule.id }]),
    } } });
    expect(await prisma.schedule.findUniqueOrThrow({ where: { id: s.schedule.id } })).toMatchObject({ status: 'completed' });
    expect(await prisma.lesson.findMany({ where: { scheduleId: s.schedule.id }, orderBy: { studentId: 'asc' }, select: { studentId: true, status: true } }))
      .toEqual(expect.arrayContaining([
        { studentId: s.students[0]!.id, status: 'attended' },
        { studentId: s.students[1]!.id, status: 'attended' },
        { studentId: s.students[2]!.id, status: 'absent' },
      ]));
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_deduction' } })).toBe(1);
    expect(await prisma.scheduleCompletionSnapshot.findMany({ where: { scheduleId: s.schedule.id }, select: { balanceBefore: true, balanceAfter: true } }))
      .toEqual([{ balanceBefore: 5, balanceAfter: 2 }]);
    await expect(createLessonLedgerService({ getClient: async () => prisma, cipher }).calculateBalance({
      teacherId: s.teacherId, studentId: s.students[0]!.id,
    })).resolves.toMatchObject({ ok: true, value: { remaining: 2 } });
    expect(await prisma.conversationTurn.findMany({ where: { conversationId: s.conversationId,
      eventKey: `pending-action-result:${action.id}`, eventKind: 'pending_action_confirmation_result' } })).toHaveLength(1);

    expect(await s.confirm.confirm({ ...input, source: 'wechat' })).toEqual(confirmed);
    expect(await prepare(s, attendance)).toMatchObject({ ok: true, value: { status: 'already_saved', saved: true } });
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_deduction' } })).toBe(1);
    expect(await prisma.lesson.count({ where: { scheduleId: s.schedule.id } })).toBe(3);
  });

  it('rejects forged balance fields and refuses a stale schedule snapshot without writes', async () => {
    const s = await setup();
    const base = s.students.map(student => ({ studentId: student.id,
      status: student.id === s.students[2]!.id ? 'absent' : 'attended', deductionUnits: student.id === s.students[0]!.id ? 1 : 0 }));
    expect((await prepare(s, base.map(item => ({ ...item, expectedBalance: 100 })))).ok).toBe(false);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(0);

    expect((await prepare(s, base)).ok).toBe(true);
    const action = await prisma.pendingAction.findFirstOrThrow({ where: { teacherId: s.teacherId, actionName: 'scheduling.complete' } });
    await prisma.schedule.update({ where: { id: s.schedule.id }, data: { scheduledStartTs: new Date('2090-09-23T02:05:00Z') } });
    const confirmed = await s.confirm.confirm(await confirmationInput(s.teacherId, action.id));
    expect(confirmed.ok).toBe(false);
    expect(await prisma.schedule.findUniqueOrThrow({ where: { id: s.schedule.id } })).toMatchObject({ status: 'planned' });
    expect(await prisma.lesson.count({ where: { scheduleId: s.schedule.id } })).toBe(0);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_deduction' } })).toBe(0);
    expect(await prisma.pendingAction.findUniqueOrThrow({ where: { id: action.id } })).toMatchObject({ status: 'pending' });
  });

  it('rolls back lesson and ledger writes if a failure occurs after the executor succeeds', async () => {
    const s = await setup();
    const attendance = s.students.map(student => ({ studentId: student.id, status: 'attended',
      deductionUnits: student.id === s.students[0]!.id ? 1 : 0 }));
    expect((await prepare(s, attendance)).ok).toBe(true);
    const action = await prisma.pendingAction.findFirstOrThrow({ where: { teacherId: s.teacherId, actionName: 'scheduling.complete' } });
    const transaction = createConfirmationTransactionPort({
      rawPrisma: prisma,
      cipher,
      registryFactory: tx => {
        const base = createDatabaseConfirmableActionRegistry(tx, { cipher });
        return { get: actionName => {
          const executor = base.get(actionName);
          if (!executor.ok || actionName !== 'scheduling.complete') return executor;
          return ok({ execute: async input => {
            const completed = await executor.value.execute(input);
            return completed.ok ? err(internalError('注入执行后回滚')) : completed;
          } });
        } };
      },
    });
    const confirm = createConfirmPendingActionUseCase({ actionTokenSigner: signer, transaction });
    const result = await confirm.confirm(await confirmationInput(s.teacherId, action.id));

    expect(result.ok).toBe(false);
    expect(await prisma.schedule.findUniqueOrThrow({ where: { id: s.schedule.id } })).toMatchObject({ status: 'planned' });
    expect(await prisma.lesson.count({ where: { scheduleId: s.schedule.id } })).toBe(0);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_deduction' } })).toBe(0);
    expect(await prisma.scheduleCompletionSnapshot.count({ where: { scheduleId: s.schedule.id } })).toBe(0);
    expect(await prisma.pendingAction.findUniqueOrThrow({ where: { id: action.id } })).toMatchObject({ status: 'pending' });
    expect(await prisma.conversationTurn.count({ where: { conversationId: s.conversationId, eventKind: 'pending_action_confirmation_result' } })).toBe(0);
  });

  it('requires an exact match for every current participant and forbids deductions for absence', async () => {
    const s = await setup();
    expect((await prepare(s, [{ studentId: s.students[0]!.id, status: 'attended', deductionUnits: 1 }])).ok).toBe(false);
    expect((await prepare(s, s.students.map(student => ({ studentId: student.id,
      status: student.id === s.students[0]!.id ? 'absent' : 'attended', deductionUnits: 1 })))).ok).toBe(false);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });
});
