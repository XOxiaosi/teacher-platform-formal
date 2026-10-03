import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { err, internalError, notFound, ok } from '@teacher-platform/contracts';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createPaymentService, createLessonLedgerService } from '../../../src/features/payments/index.js';
import { createToolRegistry } from '../../../src/shared/tool-registry/tool-registry.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';
import { createHistoricalCompletionExecutor, registerHistoricalCompletionProposal } from '../../../src/app/teaching-runtime/historical-completion-proposal.js';

let database: IsolatedPostgres;
let prisma: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: 'synthetic-history-overlap-secret-at-least-32' });
const session = { day: '2020-09-12', start: '14:00', end: '16:00' };
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });

async function setup() {
  const teacherId = `history-overlap-${randomUUID()}`;
  const conversation = await createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' }).createConversation({ teacherId });
  if (!conversation.ok) throw new Error('conversation');
  const students = await Promise.all(['合成甲', '合成乙'].map(name => prisma.student.create({ data: { teacherId, name, grade: '高二' } })));
  for (const student of students) {
    const payment = await createPaymentService({ getClient: async () => prisma, cipher }).createPayment({ teacherId, studentId: student.id, clientRequestId: randomUUID(), amount: 3900, lessonCount: 15, paidAt: new Date('2020-01-01T00:00:00+08:00') });
    if (!payment.ok) throw new Error('payment');
  }
  const registry = createToolRegistry();
  registerHistoricalCompletionProposal(registry, { getClient: async () => prisma, teacherId, conversationId: conversation.value.id, signer, cipher });
  const prepare = (studentId = students[0]!.id, sessions = [session]) => registry.execute('lessons.backfillComplete.prepare', { studentId, sessions, format: '小班', deductionPerSession: 1 }, { teacherId });
  const preparedInput = async (studentId = students[0]!.id, sessions = [session]) => {
    const result = await prepare(studentId, sessions); expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    const pendingActionId = (result.value as { pendingActionId: string }).pendingActionId;
    const token = signer.sign(pendingActionId); if (!token.ok) throw new Error('token');
    return { teacherId, pendingActionId, actionToken: token.value };
  };
  const confirm = (failAfter = false) => createConfirmPendingActionUseCase({ actionTokenSigner: signer, transaction: createConfirmationTransactionPort({ rawPrisma: prisma, cipher,
    registryFactory: tx => ({ get(name) { if (name !== 'lessons.backfillComplete') return err(notFound('unknown'));
      const executor = createHistoricalCompletionExecutor(tx, cipher);
      return ok({ async execute(input) { const result = await executor.execute(input); return result.ok && failAfter ? err(internalError('synthetic late failure')) : result; } });
    } }),
  }) });
  return { teacherId, students, prepare, preparedInput, confirm };
}

describe('legacy single-student historical overlap guard', () => {
  it('refuses a second student at the same time as another completed course without any extra deduction', async () => {
    const s = await setup(); expect((await s.confirm().confirm(await s.preparedInput())).ok).toBe(true);
    expect((await s.prepare(s.students[1]!.id)).ok).toBe(false);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await prisma.lesson.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await createLessonLedgerService({ getClient: async () => prisma, cipher }).calculateBalance({ teacherId: s.teacherId, studentId: s.students[1]!.id })).toMatchObject({ ok: true, value: { remaining: 15 } });
  });

  it('refuses partially overlapping completed courses and overlapping windows inside a batch', async () => {
    const s = await setup(); const partial = { ...session, start: '15:00', end: '17:00' };
    expect((await s.prepare(s.students[0]!.id, [session, partial])).ok).toBe(false);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect((await s.confirm().confirm(await s.preparedInput())).ok).toBe(true);
    expect((await s.prepare(s.students[0]!.id, [partial])).ok).toBe(false);
    expect((await s.prepare(s.students[1]!.id, [partial])).ok).toBe(false);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(1);
  });

  it('keeps exact same-student replay idempotent and permits an adjacent non-overlapping lesson', async () => {
    const s = await setup(); const input = await s.preparedInput(); const confirm = s.confirm();
    const first = await confirm.confirm(input); expect(first.ok).toBe(true);
    expect(await confirm.confirm(input)).toEqual(first);
    expect(await s.prepare()).toMatchObject({ ok: true, value: { status: 'already_saved', saved: true } });
    const next = await s.preparedInput(s.students[0]!.id, [{ ...session, start: '16:00', end: '17:00' }]);
    expect((await confirm.confirm(next)).ok).toBe(true);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(2);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_deduction' } })).toBe(2);
  });

  it('allows independent teachers to use the same historical time', async () => {
    const a = await setup(); const b = await setup();
    expect((await a.confirm().confirm(await a.preparedInput())).ok).toBe(true);
    expect((await b.confirm().confirm(await b.preparedInput())).ok).toBe(true);
    expect(await prisma.schedule.count({ where: { teacherId: { in: [a.teacherId, b.teacherId] } } })).toBe(2);
  });

  it('rechecks completed overlap after preparation and preserves the entire failed batch', async () => {
    const s = await setup();
    const input = await s.preparedInput(s.students[1]!.id, [{ ...session, day: '2020-09-05' }, session]);
    expect((await s.confirm().confirm(await s.preparedInput())).ok).toBe(true);
    expect((await s.confirm().confirm(input)).ok).toBe(false);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await prisma.lesson.count({ where: { teacherId: s.teacherId, studentId: s.students[1]!.id } })).toBe(0);
    expect(await prisma.pendingAction.findUnique({ where: { id: input.pendingActionId } })).toMatchObject({ status: 'pending' });
  });

  it('rolls back both completed courses on a late failure and keeps a safe retry', async () => {
    const s = await setup(); const input = await s.preparedInput(s.students[0]!.id, [{ ...session, day: '2020-09-05' }, session]);
    expect((await s.confirm(true).confirm(input)).ok).toBe(false);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_deduction' } })).toBe(0);
    expect((await s.confirm().confirm(input)).ok).toBe(true);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(2);
  });
});
