import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createActionTokenSigner, createPendingActionService } from '../../../src/features/pending-action/index.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createConversationService } from '../../../src/features/conversation/index.js';
import { createScheduleService } from '../../../src/features/scheduling/index.js';
import { createPaymentService, createLessonLedgerService } from '../../../src/features/payments/index.js';
import { createLessonStatusFixUseCase } from '../../../src/app/use-cases/lesson-status-fix/index.js';
import { createToolRegistry } from '../../../src/shared/tool-registry/tool-registry.js';
import { registerTeachingProposals } from '../../../src/app/teaching-runtime/teaching-proposals.js';
import { createTeachingRegistry } from '../../../src/app/teaching-runtime/create-teaching-registry.js';
import { createTeachingQueryTools } from '../../../src/app/teaching-runtime/teaching-query-tools.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';

let database: IsolatedPostgres;
let prisma: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: 'synthetic-member-zero-secret-32-chars' });
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });

const sessions = [
  { day: '2026-09-05', start: '10:00', end: '12:00' },
  { day: '2026-09-12', start: '10:00', end: '12:00' },
  { day: '2026-09-26', start: '10:00', end: '12:00' },
];

async function setup() {
  const teacherId = `member-zero-${randomUUID()}`;
  const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
  const conversation = await tasks.createConversation({ teacherId });
  if (!conversation.ok) throw new Error('conversation');
  const conversationId = conversation.value.id;
  const anchor = await prisma.student.create({ data: { teacherId, name: '合成甲', grade: '高一' } });
  const payment = await createPaymentService({ getClient: async () => prisma, cipher }).createPayment({
    teacherId, studentId: anchor.id, clientRequestId: randomUUID(), amount: 3900,
    lessonCount: 15, paidAt: new Date('2026-09-29T00:00:00+08:00'),
  });
  if (!payment.ok) throw new Error('payment');
  const scheduling = createScheduleService({ getClient: async () => prisma, cipher });
  const ledger = createLessonLedgerService({ getClient: async () => prisma, cipher });
  for (const item of sessions.slice(1)) {
    const schedule = await scheduling.createSchedule({ teacherId, clientRequestId: randomUUID(), type: 'lesson',
      participantIds: [anchor.id], classFormat: 'small_group', location: '待补充',
      scheduledStart: new Date(`${item.day}T${item.start}:00+08:00`),
      scheduledEnd: new Date(`${item.day}T${item.end}:00+08:00`) });
    if (!schedule.ok) throw new Error('schedule');
    await prisma.schedule.update({ where: { id: schedule.value.schedule.id }, data: { status: 'completed' } });
    const lesson = await prisma.lesson.create({ data: { teacherId, scheduleId: schedule.value.schedule.id,
      studentId: anchor.id, dateTs: new Date(`${item.day}T${item.start}:00+08:00`), status: 'attended' } });
    const deduction = await ledger.recordAttendanceDeduction({ teacherId, lessonId: lesson.id });
    if (!deduction.ok) throw new Error('deduction');
  }
  const registry = createToolRegistry();
  registerTeachingProposals(registry, { getClient: async () => prisma, teacherId, conversationId, signer, cipher });
  const runtimeTools = createTeachingQueryTools(registry, teacherId);
  const pending = createPendingActionService({ prisma, cipher, actionTokenSigner: signer,
    conversationOwner: { getOwnedConversation: input =>
      createConversationService({ prisma, cipher }).getConversation(input) } });
  const confirm = createConfirmPendingActionUseCase({ actionTokenSigner: signer,
    transaction: createConfirmationTransactionPort({ rawPrisma: prisma }) });
  const args = { studentName: '合成乙', studentGrade: '高一', anchorStudentId: anchor.id,
    sessions, deductionPerSession: 0 };
  async function prepare(input: unknown = args) {
    const result = await runtimeTools.execute('lessons.backfillMemberZero.prepare', input);
    if (!result.ok) return { result };
    const pendingActionId = (result.value as { pendingActionId?: string }).pendingActionId;
    if (!pendingActionId) return { result };
    const action = await pending.getPendingAction({ teacherId, pendingActionId });
    if (!action.ok) throw new Error('action');
    return { result, action: action.value, input: { teacherId, pendingActionId,
      actionToken: action.value.actionToken } };
  }
  return { teacherId, conversationId, anchor, runtimeTools, args, prepare, confirm, ledger };
}

describe('BUG-004 historical group member with zero deduction', () => {
  it('confirms one atomic card, creates only missing course, and reads back both unchanged balances', async () => {
    const s = await setup();
    expect(s.runtimeTools.definitions.map(tool => tool.name)).toContain('lessons.backfillMemberZero.prepare');
    const prepared = await s.prepare();
    expect(prepared.result.ok).toBe(true);
    expect(prepared.action?.pendingAction.actionName).toBe('lessons.backfillMemberZero');
    expect(prepared.action?.pendingAction.afterSummary).toContain('新建缺失课程 1 次');
    expect(prepared.action?.pendingAction.afterSummary).toContain('每节扣课 0 次');
    expect(await prisma.student.count({ where: { teacherId: s.teacherId } })).toBe(1);
    const confirmed = await s.confirm.confirm(prepared.input!);
    if (!confirmed.ok) throw new Error(JSON.stringify(confirmed.error));
    expect(confirmed).toMatchObject({ ok: true, value: { result: { summary: expect.stringContaining('每节扣课 0 次') } } });
    expect(confirmed.ok && confirmed.value.result.references).toHaveLength(4);
    const student = await prisma.student.findFirstOrThrow({ where: { teacherId: s.teacherId, name: '合成乙' } });
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId, status: 'completed' } })).toBe(3);
    expect(await prisma.scheduleParticipant.count({ where: { teacherId: s.teacherId, studentId: student.id } })).toBe(3);
    expect(await prisma.lesson.count({ where: { teacherId: s.teacherId, studentId: student.id, status: 'attended' } })).toBe(3);
    const firstLesson = await prisma.lesson.findFirstOrThrow({ where: { teacherId: s.teacherId, studentId: student.id } });
    expect(firstLesson.billingExempt).toBe(true);
    expect(await s.ledger.recordAttendanceDeduction({ teacherId: s.teacherId, lessonId: firstLesson.id }))
      .toMatchObject({ ok: true, value: null });
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, studentId: student.id } })).toBe(0);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, studentId: s.anchor.id,
      entryType: 'attendance_deduction' } })).toBe(2);
    expect(await s.ledger.calculateBalance({ teacherId: s.teacherId, studentId: s.anchor.id }))
      .toMatchObject({ ok: true, value: { purchased: 15, attended: 2, remaining: 13 } });
    expect(await s.ledger.calculateBalance({ teacherId: s.teacherId, studentId: student.id }))
      .toMatchObject({ ok: true, value: { purchased: 0, attended: 0, remaining: 0 } });
    const reads = createTeachingQueryTools(createTeachingRegistry(async () => prisma), s.teacherId);
    expect(await reads.execute('students.get', { studentId: student.id })).toMatchObject({ ok: true, value: { name: '合成乙' } });
    expect(await reads.execute('lessons.list', { studentId: student.id })).toMatchObject({ ok: true, value: { total: 3 } });
    expect(await reads.execute('students.balance', { studentId: student.id })).toMatchObject({ ok: true,
      value: { remaining: 0 } });
    expect(await s.confirm.confirm(prepared.input!)).toMatchObject({ ok: true,
      value: { result: { summary: expect.stringContaining('每节扣课 0 次'), references: expect.any(Array) } } });
    expect((await s.prepare()).result).toMatchObject({ ok: true, value: { status: 'already_saved', saved: true } });
    expect(await prisma.student.count({ where: { teacherId: s.teacherId, name: '合成乙' } })).toBe(1);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(3);
  });

  it('rejects stale course version before any write', async () => {
    const s = await setup();
    const prepared = await s.prepare();
    const existing = await prisma.schedule.findFirstOrThrow({ where: { teacherId: s.teacherId,
      scheduledStartTs: new Date('2026-09-12T10:00:00+08:00') } });
    await prisma.schedule.update({ where: { id: existing.id }, data: { updatedAtTs: new Date(existing.updatedAtTs.getTime() + 1000) } });
    expect(await s.confirm.confirm(prepared.input!)).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
    expect(await prisma.student.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(2);
  });

  it('preserves the original member of a legacy completed course without participant rows', async () => {
    const s = await setup();
    const existing = await prisma.schedule.findFirstOrThrow({ where: { teacherId: s.teacherId,
      scheduledStartTs: new Date('2026-09-12T10:00:00+08:00') } });
    await prisma.scheduleParticipant.deleteMany({ where: { scheduleId: existing.id } });
    const prepared = await s.prepare();
    expect((await s.confirm.confirm(prepared.input!)).ok).toBe(true);
    const members = await prisma.scheduleParticipant.findMany({ where: { scheduleId: existing.id },
      select: { studentId: true } });
    expect(members).toHaveLength(2);
    expect(members.map(member => member.studentId)).toContain(s.anchor.id);
    expect(await s.ledger.calculateBalance({ teacherId: s.teacherId, studentId: s.anchor.id }))
      .toMatchObject({ ok: true, value: { purchased: 15, attended: 2, remaining: 13 } });
  });

  it('keeps zero-deduction attendance exempt through later status corrections', async () => {
    const s = await setup();
    const prepared = await s.prepare();
    expect((await s.confirm.confirm(prepared.input!)).ok).toBe(true);
    const student = await prisma.student.findFirstOrThrow({ where: { teacherId: s.teacherId, name: '合成乙' } });
    const lesson = await prisma.lesson.findFirstOrThrow({ where: { teacherId: s.teacherId, studentId: student.id } });
    const statusFix = createLessonStatusFixUseCase(prisma);
    const absent = await statusFix.prepareLessonStatusCorrection({ teacherId: s.teacherId, lessonId: lesson.id,
      targetStatus: 'absent', reason: '核对历史小班出勤', clientRequestId: 'member-zero-absent' });
    expect(absent).toMatchObject({ ok: true, value: { plannedLedgerEntry: null } });
    if (!absent.ok) throw new Error(absent.error.message);
    const absenceConfirmed = await statusFix.confirmLessonStatusCorrection({ teacherId: s.teacherId,
      confirmationId: absent.value.confirmation.id });
    expect(absenceConfirmed).toMatchObject({ ok: true, value: { lesson: { status: 'absent' }, balance: { purchased: 0, attended: 0, remaining: 0 } } });
    if (!absenceConfirmed.ok) throw new Error(absenceConfirmed.error.message);

    const attended = await statusFix.prepareLessonStatusCorrection({ teacherId: s.teacherId, lessonId: lesson.id,
      targetStatus: 'attended', reason: '恢复历史小班出勤', clientRequestId: 'member-zero-attended' });
    expect(attended).toMatchObject({ ok: true, value: { confirmation: { deductionUnits: 0 }, plannedLedgerEntry: null } });
    if (!attended.ok) throw new Error(attended.error.message);
    const attendanceConfirmed = await statusFix.confirmLessonStatusCorrection({ teacherId: s.teacherId,
      confirmationId: attended.value.confirmation.id });
    expect(attendanceConfirmed).toMatchObject({ ok: true, value: { lesson: { status: 'attended' }, balance: { purchased: 0, attended: 0, remaining: 0 } } });
    if (!attendanceConfirmed.ok) throw new Error(attendanceConfirmed.error.message);
    expect((await prisma.lesson.findUniqueOrThrow({ where: { id: lesson.id } })).billingExempt).toBe(true);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, studentId: student.id } })).toBe(0);
    expect(await s.ledger.calculateBalance({ teacherId: s.teacherId, studentId: student.id }))
      .toMatchObject({ ok: true, value: { purchased: 0, attended: 0, remaining: 0 } });
  });

  it('rolls back the new student and earlier writes when the last course conflicts', async () => {
    const s = await setup();
    const prepared = await s.prepare({ ...s.args, sessions: [sessions[1], sessions[2], sessions[0]] });
    await prisma.schedule.create({ data: { teacherId: s.teacherId, type: 'lesson', title: '合成冲突',
      scheduledStartTs: new Date('2026-09-05T10:30:00+08:00'),
      scheduledEndTs: new Date('2026-09-05T11:30:00+08:00') } });
    expect((await s.confirm.confirm(prepared.input!)).ok).toBe(false);
    expect(await prisma.student.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(3);
    expect(await prisma.lesson.count({ where: { teacherId: s.teacherId } })).toBe(2);
    expect(await prisma.scheduleParticipant.count({ where: { teacherId: s.teacherId } })).toBe(2);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId,
      entryType: 'attendance_deduction' } })).toBe(2);
  });

  it('requires explicit zero and a teacher-owned anchor', async () => {
    const s = await setup();
    expect((await s.prepare({ ...s.args, deductionPerSession: 1 })).result).toMatchObject({ ok: false });
    const other = await setup();
    expect((await s.prepare({ ...s.args, anchorStudentId: other.anchor.id })).result).toMatchObject({ ok: false });
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });
});
