import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { ok } from '@teacher-platform/contracts';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createFieldCipher, decryptFieldValue, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createPaymentService, createLessonLedgerService } from '../../../src/features/payments/index.js';
import { createScheduleService } from '../../../src/features/scheduling/index.js';
import { createTeachingRegistry } from '../../../src/app/teaching-runtime/create-teaching-registry.js';
import { createTeachingTaskRuntimeRunner } from '../../../src/app/teaching-runtime/task-runtime-runner.js';
import { registerTeachingProposals } from '../../../src/app/teaching-runtime/teaching-proposals.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';
import { createCancelPendingActionUseCase } from '../../../src/app/use-cases/cancel-pending-action/index.js';

let database: IsolatedPostgres;
let prisma: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: 'synthetic-lesson-status-proposal-secret-32' });

beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });

async function setup() {
  const teacherId = `lesson-status-proposal-${randomUUID()}`;
  const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
  const conversation = await tasks.createConversation({ teacherId });
  if (!conversation.ok) throw new Error('conversation');
  const student = await prisma.student.create({ data: { teacherId, name: '更正合成学生', grade: '高一' } });
  const payments = createPaymentService({ getClient: async () => prisma, cipher });
  const payment = await payments.createPayment({ teacherId, studentId: student.id, clientRequestId: randomUUID(), amount: 500, lessonCount: 5, paidAt: new Date('2090-09-01T00:00:00+08:00') });
  if (!payment.ok) throw new Error('payment');
  const created = await createScheduleService({ getClient: async () => prisma, cipher }).createSchedule({
    teacherId, clientRequestId: randomUUID(), type: 'lesson', participantIds: [student.id], classFormat: 'one_to_one',
    location: '合成教室', scheduledStart: new Date('2090-09-23T02:00:00Z'), scheduledEnd: new Date('2090-09-23T03:00:00Z'),
  });
  if (!created.ok) throw new Error('schedule');
  await prisma.schedule.update({ where: { id: created.value.schedule.id }, data: { status: 'completed' } });
  const lesson = await prisma.lesson.create({ data: {
    teacherId, studentId: student.id, scheduleId: created.value.schedule.id,
    dateTs: new Date('2090-09-23T02:00:00Z'), status: 'absent',
  } });
  const registry = createTeachingRegistry(async () => prisma);
  registerTeachingProposals(registry, { getClient: async () => prisma, teacherId, conversationId: conversation.value.id, signer, cipher });
  const transaction = createConfirmationTransactionPort({ rawPrisma: prisma, cipher });
  const confirm = createConfirmPendingActionUseCase({ actionTokenSigner: signer, transaction });
  const cancel = createCancelPendingActionUseCase({ transaction });
  return { teacherId, conversationId: conversation.value.id, student, lesson, registry, confirm, cancel, tasks };
}

async function confirmationInput(teacherId: string, pendingActionId: string) {
  const token = signer.sign(pendingActionId);
  if (!token.ok) throw new Error('action token');
  return { teacherId, pendingActionId, actionToken: token.value };
}

async function prepareAssistantCard(s: Awaited<ReturnType<typeof setup>>, attemptDirect = false) {
  const received = await s.tasks.receiveMessage({ teacherId: s.teacherId, conversationId: s.conversationId,
    clientRequestId: randomUUID(), message: '把更正合成学生的缺勤更正为出勤，扣2次，原因是登记错误。先给我核对卡，我确认后再保存。' });
  if (!received.ok) throw new Error('receive');
  const args = { lessonId: s.lesson.id, targetStatus: 'attended', deductionUnits: 2, reason: '登记错误' };
  const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks: s.tasks, actionTokenSigner: signer,
    driver: { availability: 'test', runtimeVersion: 'dsh-v1', async run(input) {
      if (attemptDirect) {
        expect(await input.tools.execute('lessons.correctAttendance', args)).toMatchObject({ ok: false });
      }
      expect(await input.tools.execute('lessons.statusCorrection.prepare', { ...args, intentResolution: 'clear' }))
        .toMatchObject({ ok: true, value: { status: 'pending_confirmation', saved: false } });
      return ok({ reply: '请核对更正。', status: 'succeeded', sessionRef: 'synthetic-correction-review', checkpoint: null,
        cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: attemptDirect ? 2 : 1, synthetic: true } });
    } } });
  await runner.run({ teacherId: s.teacherId, taskId: received.value.task.id });
  return prisma.pendingAction.findFirstOrThrow({ where: { teacherId: s.teacherId, actionName: 'assistant.intent', status: 'pending' } });
}

describe('formal lesson status correction proposal', () => {
  it.each([false, true])('holds an explicitly requested review before writing (%s attempts a direct tool first)', async attemptDirect => {
    const s = await setup();
    const action = await prepareAssistantCard(s, attemptDirect);
    expect(action.status).toBe('pending');
    expect(decryptFieldValue(cipher, action.afterSummary)).toContain('课时余额 5→3');
    expect(await prisma.lesson.findUniqueOrThrow({ where: { id: s.lesson.id } })).toMatchObject({ status: 'absent' });
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, lessonId: s.lesson.id } })).toBe(0);
    const confirmation = await confirmationInput(s.teacherId, action.id);
    const saved = await s.confirm.confirm(confirmation);
    expect(saved).toMatchObject({ ok: true });
    expect(await s.confirm.confirm(confirmation)).toEqual(saved);
    expect(await prisma.lesson.findUniqueOrThrow({ where: { id: s.lesson.id } })).toMatchObject({ status: 'attended' });
    expect(await prisma.lessonLedgerEntry.findMany({ where: { teacherId: s.teacherId, lessonId: s.lesson.id },
      select: { lessonDelta: true } })).toEqual([{ lessonDelta: -2 }]);
  });

  it('rejects an assistant review when another operation changes the displayed balance', async () => {
    const s = await setup();
    const action = await prepareAssistantCard(s);
    const paid = await createPaymentService({ getClient: async () => prisma, cipher }).createPayment({
      teacherId: s.teacherId, studentId: s.student.id, clientRequestId: randomUUID(), amount: 100, lessonCount: 1,
      paidAt: new Date('2090-09-02T00:00:00+08:00'),
    });
    expect(paid.ok).toBe(true);
    const result = await s.confirm.confirm(await confirmationInput(s.teacherId, action.id));
    expect(result).toMatchObject({ ok: false, error: { message: expect.stringContaining('重新核对') } });
    expect(await prisma.lesson.findUniqueOrThrow({ where: { id: s.lesson.id } })).toMatchObject({ status: 'absent' });
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, lessonId: s.lesson.id } })).toBe(0);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(1);

    const refreshed = await prepareAssistantCard(s);
    expect(refreshed.id).not.toBe(action.id);
    expect(decryptFieldValue(cipher, refreshed.afterSummary)).toContain('课时余额 6→4');
    expect(await s.confirm.confirm(await confirmationInput(s.teacherId, refreshed.id))).toMatchObject({ ok: true });
    expect(await prisma.lessonLedgerEntry.findMany({ where: { teacherId: s.teacherId, lessonId: s.lesson.id },
      select: { lessonDelta: true } })).toEqual([{ lessonDelta: -2 }]);
  });

  it('previews without creating a correction, then applies exact ledger change in generic confirmation transaction', async () => {
    const s = await setup();
    const proposed = await s.registry.execute('lessons.statusCorrection.prepare', {
      lessonId: s.lesson.id, targetStatus: 'attended', deductionUnits: 3, reason: '核对后恢复出勤',
    }, { teacherId: s.teacherId });
    expect(proposed).toMatchObject({ ok: true, value: { status: 'pending_confirmation', saved: false,
      summary: expect.stringContaining('课时余额 5→2') } });
    expect(await prisma.lessonStatusCorrectionConfirmation.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await prisma.lesson.findUniqueOrThrow({ where: { id: s.lesson.id } })).toMatchObject({ status: 'absent' });

    const action = await prisma.pendingAction.findFirstOrThrow({ where: { teacherId: s.teacherId, actionName: 'lessons.correctStatus' } });
    const confirmation = await s.confirm.confirm(await confirmationInput(s.teacherId, action.id));
    expect(confirmation).toMatchObject({ ok: true, value: { result: {
      summary: expect.stringContaining('出勤'),
      references: expect.arrayContaining([{ type: 'Lesson', id: s.lesson.id }, { type: 'Student', id: s.student.id }]),
    } } });
    expect(await prisma.lesson.findUniqueOrThrow({ where: { id: s.lesson.id } })).toMatchObject({ status: 'attended' });
    const correction = await prisma.lessonStatusCorrectionConfirmation.findFirstOrThrow({ where: { teacherId: s.teacherId } });
    expect(correction).toMatchObject({ status: 'confirmed', fromStatus: 'absent', toStatus: 'attended', deductionUnits: 3 });
    expect(await prisma.lessonLedgerEntry.findMany({ where: { teacherId: s.teacherId, lessonId: s.lesson.id }, select: { lessonDelta: true, statusCorrectionConfirmationId: true } }))
      .toEqual([{ lessonDelta: -3, statusCorrectionConfirmationId: correction.id }]);
    await expect(createLessonLedgerService({ getClient: async () => prisma, cipher }).calculateBalance({ teacherId: s.teacherId, studentId: s.student.id }))
      .resolves.toMatchObject({ ok: true, value: { remaining: 2 } });
    expect(await s.confirm.confirm(await confirmationInput(s.teacherId, action.id))).toEqual(confirmation);
    expect(await prisma.lessonStatusCorrectionConfirmation.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, lessonId: s.lesson.id } })).toBe(1);
  });

  it('creates no dedicated correction when a generic action is cancelled', async () => {
    const s = await setup();
    const proposed = await s.registry.execute('lessons.statusCorrection.prepare', {
      lessonId: s.lesson.id, targetStatus: 'attended', deductionUnits: 2, reason: '修正登记错误',
    }, { teacherId: s.teacherId });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;
    const action = await prisma.pendingAction.findFirstOrThrow({ where: { id: proposed.value.pendingActionId } });
    expect((await s.cancel.cancel({ teacherId: s.teacherId, pendingActionId: action.id })).ok).toBe(true);
    expect(await prisma.lessonStatusCorrectionConfirmation.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.lesson.findUniqueOrThrow({ where: { id: s.lesson.id } })).toMatchObject({ status: 'absent' });
  });

  it('reports legacy balance projection separately from formal ledger entries', async () => {
    const s = await setup();
    await prisma.lesson.update({ where: { id: s.lesson.id }, data: { status: 'attended' } });
    const proposed = await s.registry.execute('lessons.statusCorrection.prepare', {
      lessonId: s.lesson.id, targetStatus: 'absent', reason: '更正历史误记出勤',
    }, { teacherId: s.teacherId });
    expect(proposed).toMatchObject({ ok: true, value: {
      summary: expect.stringContaining('课时余额 4→5（余额变化 +1 次；兼容旧记录的余额投影，无账本流水）'),
    } });
    if (!proposed.ok) return;
    const action = await prisma.pendingAction.findFirstOrThrow({ where: { id: proposed.value.pendingActionId } });
    const confirmation = await s.confirm.confirm(await confirmationInput(s.teacherId, action.id));
    expect(confirmation).toMatchObject({ ok: true, value: { result: {
      summary: expect.stringContaining('课时余额 4→5（余额变化 +1 次；兼容旧记录的余额投影，无账本流水）'),
    } } });
  });

  it('rejects a stale balance snapshot and rolls the generic action claim back', async () => {
    const s = await setup();
    const proposed = await s.registry.execute('lessons.statusCorrection.prepare', {
      lessonId: s.lesson.id, targetStatus: 'attended', deductionUnits: 2, reason: '修正登记错误',
    }, { teacherId: s.teacherId });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;
    const action = await prisma.pendingAction.findFirstOrThrow({ where: { id: proposed.value.pendingActionId } });
    const addedPayment = await createPaymentService({ getClient: async () => prisma, cipher }).createPayment({
      teacherId: s.teacherId, studentId: s.student.id, clientRequestId: randomUUID(), amount: 100, lessonCount: 1, paidAt: new Date('2090-09-02T00:00:00+08:00'),
    });
    expect(addedPayment.ok).toBe(true);
    expect((await s.confirm.confirm(await confirmationInput(s.teacherId, action.id))).ok).toBe(false);
    expect(await prisma.pendingAction.findUniqueOrThrow({ where: { id: action.id } })).toMatchObject({ status: 'pending' });
    expect(await prisma.lessonStatusCorrectionConfirmation.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.lesson.findUniqueOrThrow({ where: { id: s.lesson.id } })).toMatchObject({ status: 'absent' });
  });

  it('requires explicit units when legacy attendance has no trustworthy deduction history', async () => {
    const s = await setup();
    const result = await s.registry.execute('lessons.statusCorrection.prepare', {
      lessonId: s.lesson.id, targetStatus: 'attended', reason: '补正历史出勤',
    }, { teacherId: s.teacherId });
    expect(result).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.lessonStatusCorrectionConfirmation.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });
});
