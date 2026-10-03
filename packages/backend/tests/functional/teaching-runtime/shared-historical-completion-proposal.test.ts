import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { err, internalError, notFound, ok } from '@teacher-platform/contracts';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createPaymentService, createLessonLedgerService } from '../../../src/features/payments/index.js';
import { createScheduleService } from '../../../src/features/scheduling/index.js';
import { createToolRegistry } from '../../../src/shared/tool-registry/tool-registry.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';
import { createSharedHistoricalCompletionExecutor, registerSharedHistoricalCompletionProposal, SHARED_HISTORICAL_COMPLETION_ACTION, SHARED_HISTORICAL_COMPLETION_TOOL } from '../../../src/app/teaching-runtime/shared-historical-completion-proposal.js';

let database: IsolatedPostgres;
let prisma: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: 'synthetic-shared-history-secret-at-least-32' });
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });

async function setup() {
  const teacherId = `shared-history-${randomUUID()}`;
  const conversation = await createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' }).createConversation({ teacherId });
  if (!conversation.ok) throw new Error('conversation');
  const students = await Promise.all(['合成小a', '合成小吧'].map(name => prisma.student.create({ data: { teacherId, name, grade: '高二' } })));
  for (const [i, count] of [10, 15].entries()) {
    const saved = await createPaymentService({ getClient: async () => prisma, cipher }).createPayment({ teacherId, studentId: students[i]!.id, clientRequestId: randomUUID(), amount: 260 * count, lessonCount: count, paidAt: new Date('2020-01-01T00:00:00+08:00') });
    if (!saved.ok) throw new Error('payment');
  }
  const registry = createToolRegistry();
  registerSharedHistoricalCompletionProposal(registry, { getClient: async () => prisma, teacherId, conversationId: conversation.value.id, signer, cipher });
  const makeConfirm = (failAfter = false) => createConfirmPendingActionUseCase({ actionTokenSigner: signer,
    transaction: createConfirmationTransactionPort({ rawPrisma: prisma, cipher, registryFactory: tx => ({ get(name) {
      if (name !== SHARED_HISTORICAL_COMPLETION_ACTION) return err(notFound('unknown'));
      const executor = createSharedHistoricalCompletionExecutor(tx, cipher);
      return ok({ async execute(input) { const result = await executor.execute(input); return result.ok && failAfter ? err(internalError('synthetic post-execution failure')) : result; } });
    } }) }),
  });
  const request = (absent = false) => ({ sessions: ['2020-09-05', '2020-09-12', '2020-09-19'].map((day, i) => ({ day, start: '14:00', end: '16:00',
    attendances: [{ studentId: students[0]!.id, status: 'attended' }, ...(i > 0 ? [{ studentId: students[1]!.id, status: 'attended' }] : absent ? [{ studentId: students[1]!.id, status: 'absent' }] : [])],
  })) });
  const prepare = (args: unknown = request()) => registry.execute(SHARED_HISTORICAL_COMPLETION_TOOL, args, { teacherId });
  const preparedInput = async (args?: unknown) => {
    const prepared = await prepare(args); expect(prepared.ok).toBe(true);
    if (!prepared.ok) throw new Error(JSON.stringify(prepared.error));
    const id = (prepared.value as { pendingActionId: string }).pendingActionId;
    const token = signer.sign(id); if (!token.ok) throw new Error('token');
    return { teacherId, pendingActionId: id, actionToken: token.value };
  };
  const balances = () => Promise.all(students.map(student => createLessonLedgerService({ getClient: async () => prisma, cipher }).calculateBalance({ teacherId, studentId: student.id })));
  return { teacherId, students, registry, request, prepare, preparedInput, makeConfirm, balances };
}

describe('shared historical small-group completion', () => {
  it.each([false, true])('records three/two attendances and 7/13 remaining with explicit absence=%s, and replays once', async absent => {
    const s = await setup(); const input = await s.preparedInput(s.request(absent));
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_deduction' } })).toBe(0);
    const confirm = s.makeConfirm(); const saved = await confirm.confirm(input);
    expect(saved).toMatchObject({ ok: true, value: { result: { summary: expect.stringContaining('剩余 7 次') } } });
    expect(saved.ok && saved.value.result.summary).toContain('剩余 13 次');
    expect(await s.balances()).toMatchObject([{ ok: true, value: { purchased: 10, attended: 3, remaining: 7 } }, { ok: true, value: { purchased: 15, attended: 2, remaining: 13 } }]);
    expect(await prisma.lesson.count({ where: { teacherId: s.teacherId, studentId: s.students[0]!.id, status: 'attended' } })).toBe(3);
    expect(await prisma.lesson.count({ where: { teacherId: s.teacherId, studentId: s.students[1]!.id, status: 'attended' } })).toBe(2);
    expect(await prisma.lesson.count({ where: { teacherId: s.teacherId, status: 'absent' } })).toBe(absent ? 1 : 0);
    const rows = () => Promise.all([prisma.schedule.count({ where: { teacherId: s.teacherId } }), prisma.lesson.count({ where: { teacherId: s.teacherId } }), prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId } }), prisma.changeLog.count({ where: { teacherId: s.teacherId } })]);
    const before = await rows(); expect(before.slice(0, 3)).toEqual([3, absent ? 6 : 5, 7]);
    expect(await confirm.confirm(input)).toEqual(saved); expect(await rows()).toEqual(before);
    expect(await s.prepare(s.request(absent))).toMatchObject({ ok: true, value: { status: 'already_saved', saved: true } });
    expect(await rows()).toEqual(before);
  });

  it('reuses an existing exact course, preserves its members, and honors edited deduction units', async () => {
    const s = await setup(); const request = s.request();
    const existing = await createScheduleService({ getClient: async () => prisma, cipher }).createSchedule({ teacherId: s.teacherId, clientRequestId: randomUUID(), type: 'lesson', participantIds: [s.students[0]!.id], classFormat: 'small_group', location: '合成教室', scheduledStart: new Date('2020-09-05T14:00:00+08:00'), scheduledEnd: new Date('2020-09-05T16:00:00+08:00') });
    expect(existing.ok).toBe(true);
    const edited = { ...request, sessions: request.sessions.map((row, i) => i === 0 ? { ...row, attendances: [{ ...row.attendances[0], deductionUnits: 2 }] } : row) };
    expect((await s.makeConfirm().confirm(await s.preparedInput(edited))).ok).toBe(true);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(3);
    expect(await s.balances()).toMatchObject([{ ok: true, value: { remaining: 6 } }, { ok: true, value: { remaining: 13 } }]);
  });

  it('refuses foreign students, wrong teacher confirmation, forged snapshots, missing dates and absent deductions', async () => {
    const s = await setup(); const other = await setup(); const request = s.request();
    expect((await s.prepare({ sessions: [{ ...request.sessions[0], attendances: [{ studentId: other.students[0]!.id, status: 'attended' }] }] })).ok).toBe(false);
    expect((await s.registry.execute(SHARED_HISTORICAL_COMPLETION_TOOL, request, { teacherId: other.teacherId })).ok).toBe(false);
    expect((await s.prepare({ ...request, expectedBalance: 100 })).ok).toBe(false);
    expect((await s.prepare({ sessions: [{ ...request.sessions[0], day: undefined }] })).ok).toBe(false);
    expect((await s.prepare({ sessions: [{ ...request.sessions[0], attendances: [{ studentId: s.students[0]!.id, status: 'absent', deductionUnits: 1 }] }] })).ok).toBe(false);
    expect((await s.prepare({ sessions: [{ ...request.sessions[0], attendances: [{ studentId: s.students[0]!.id, status: 'attended', deductionUnits: null }] }] })).ok).toBe(false);
    expect((await s.prepare({ sessions: [{ ...request.sessions[0], day: '2999-01-01' }] })).ok).toBe(false);
    expect((await s.prepare({ sessions: [request.sessions[0], request.sessions[0]] })).ok).toBe(false);
    const input = await s.preparedInput(); expect((await s.makeConfirm().confirm({ ...input, teacherId: other.teacherId })).ok).toBe(false);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });

  it('rejects a stale balance and an overlapping course without partial writes', async () => {
    const stale = await setup(); const input = await stale.preparedInput();
    await createPaymentService({ getClient: async () => prisma, cipher }).createPayment({ teacherId: stale.teacherId, studentId: stale.students[0]!.id, clientRequestId: randomUUID(), amount: 260, lessonCount: 1, paidAt: new Date('2020-01-01T00:00:00+08:00') });
    expect((await stale.makeConfirm().confirm(input)).ok).toBe(false);
    expect(await prisma.schedule.count({ where: { teacherId: stale.teacherId } })).toBe(0);
    const conflict = await setup(); const conflictInput = await conflict.preparedInput();
    await prisma.schedule.create({ data: { teacherId: conflict.teacherId, type: 'lesson', title: '合成冲突', scheduledStartTs: new Date('2020-09-19T14:30:00+08:00'), scheduledEndTs: new Date('2020-09-19T15:30:00+08:00') } });
    expect((await conflict.makeConfirm().confirm(conflictInput)).ok).toBe(false);
    expect(await prisma.schedule.count({ where: { teacherId: conflict.teacherId } })).toBe(1);
    expect(await prisma.lesson.count({ where: { teacherId: conflict.teacherId } })).toBe(0);
    expect(await prisma.pendingAction.findUnique({ where: { id: conflictInput.pendingActionId } })).toMatchObject({ status: 'pending' });
  });

  it('rolls back all courses, deductions and mutation receipts when the outer confirmation fails, then retries safely', async () => {
    const s = await setup(); const input = await s.preparedInput();
    expect((await s.makeConfirm(true).confirm(input)).ok).toBe(false);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.lesson.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_deduction' } })).toBe(0);
    expect(await prisma.schedulingWebMutationReceipt.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.pendingAction.findUnique({ where: { id: input.pendingActionId } })).toMatchObject({ status: 'pending' });
    expect((await s.makeConfirm().confirm(input)).ok).toBe(true);
    expect(await s.balances()).toMatchObject([{ ok: true, value: { remaining: 7 } }, { ok: true, value: { remaining: 13 } }]);
  });
});
