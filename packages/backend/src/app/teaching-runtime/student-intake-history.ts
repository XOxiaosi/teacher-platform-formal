import { err, ok, versionConflict, type CommonError, type Result } from '@teacher-platform/contracts';
import type { Prisma } from '@prisma/client';
import { advanceStudentLedgerRevision, createLessonLedgerService } from '../../features/payments/index.js';
import { createLessonService } from '../../features/lessons/index.js';
import { createScheduleService } from '../../features/scheduling/index.js';
import type { ScheduleData } from '../../features/scheduling/types.js';
import { createSchedulingCommandService } from '../../features/scheduling-commands/scheduling-command-service.js';
import { createChangelogService, runWithAutomaticChangelogSuppressed } from '../../shared/changelog/index.js';
import { decryptFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { createLessonCompletionUseCase } from '../use-cases/lesson-completion/index.js';
import type { ConfirmationObjectReference } from '../confirmation/types.js';
import { invalidIntake, type StudentIntakeRequest } from './student-intake-parser.js';
import { sessionStart, sessionEnd, type HistoryDb, type SharedSession, type SharedCourseSnapshot } from './shared-historical-completion-snapshot.js';

export const intakeHistoryFormat = (request: StudentIntakeRequest) => request.historyFormat ?? (request.students.length === 1 ? '一对一' as const : '小班' as const);

/** The complete intake determines class format, not attendance count on an individual day. */
export async function readIntakeCourse(db: HistoryDb, teacherId: string, session: SharedSession, request: StudentIntakeRequest, cipher?: FieldCipher): Promise<Result<SharedCourseSnapshot | null, CommonError>> {
  const rows = await db.schedule.findMany({ where: { teacherId, status: { not: 'cancelled' }, scheduledStartTs: { lt: sessionEnd(session) }, scheduledEndTs: { gt: sessionStart(session) } },
    include: { participants: true, lessons: { include: { lessonLedgerEntries: { orderBy: { id: 'asc' } } }, orderBy: { studentId: 'asc' } } } });
  if (!rows.length) return ok(null);
  if (rows.length !== 1) return invalidIntake('历史时段存在重叠课程，请先核对');
  const row = rows[0]!;
  const participants = (row.participants.length ? row.participants.map(p => p.studentId) : row.studentId ? [row.studentId] : []).sort();
  if (row.type !== 'lesson' || row.classFormat !== (intakeHistoryFormat(request) === '小班' ? 'small_group' : 'one_to_one')
    || row.scheduledStartTs.getTime() !== sessionStart(session).getTime() || row.scheduledEndTs.getTime() !== sessionEnd(session).getTime()
    || JSON.stringify(participants) !== JSON.stringify(session.attendances.map(a => a.studentId).sort()) || !['planned', 'extra', 'completed'].includes(row.status)) return invalidIntake('原历史课程的时间、形式或实际成员不一致');
  if ((row.locationCiphertext ? decryptFieldValue(cipher, row.locationCiphertext) : '待补充') !== request.location
    || (row.operationalNoteCiphertext ? decryptFieldValue(cipher, row.operationalNoteCiphertext) : '') !== request.note) return invalidIntake('原历史课程地点或备注不同，请先核对原资料');
  if (row.status !== 'completed' && row.lessons.length) return invalidIntake('待完课课程已有出勤记录，请先核对');
  if (row.status === 'completed') {
    if (row.lessons.length !== participants.length) return invalidIntake('已有完课记录不完整');
    for (const a of session.attendances) {
      const lesson = row.lessons.find(l => l.studentId === a.studentId);
      const entries = lesson?.lessonLedgerEntries.filter(e => ['attendance_deduction', 'attendance_reversal'].includes(e.entryType)) ?? [];
      if (!lesson || lesson.teacherId !== teacherId || lesson.status !== a.status || lesson.billingExempt !== (a.status === 'attended' && a.deductionUnits === 0)
        || entries.reduce((sum, e) => sum + e.lessonDelta, 0) !== -a.deductionUnits) return invalidIntake('已有完课出勤或扣次不同');
    }
  }
  return ok({ id: row.id, status: row.status, updatedAt: row.updatedAtTs.toISOString(), participants,
    lessons: row.lessons.map(l => ({ id: l.id, studentId: l.studentId, status: l.status, updatedAt: l.updatedAtTs.toISOString(), billingExempt: l.billingExempt,
      entries: l.lessonLedgerEntries.map(e => ({ id: e.id, delta: e.lessonDelta, type: e.entryType })) })) });
}

/** Called exclusively by the already-validated intake executor inside its outer transaction. */
export async function executeIntakeHistory(tx: Prisma.TransactionClient, teacherId: string, pendingActionId: string, request: StudentIntakeRequest, sessions: SharedSession[], cipher?: FieldCipher): Promise<Result<ConfirmationObjectReference[], CommonError>> {
  const ledger = createLessonLedgerService({ getClient: async () => tx, cipher });
  const completion = createLessonCompletionUseCase({ getClient: async () => tx, cipher });
  const scheduling = createSchedulingCommandService({ getClient: async () => tx, cipher, completionFactory: options => createLessonCompletionUseCase(options) });
  const references: ConfirmationObjectReference[] = [];
  for (const [index, session] of sessions.entries()) {
    const current = await readIntakeCourse(tx, teacherId, session, request, cipher); if (!current.ok) return current;
    if (current.value?.status !== 'completed') {
      const attendance = [];
      let wouldCreateDebt = false;
      for (const member of session.attendances) {
        const balance = await ledger.calculateBalance({ teacherId, studentId: member.studentId }); if (!balance.ok) return balance;
        if (member.status === 'attended' && member.deductionUnits > balance.value.remaining) wouldCreateDebt = true;
        attendance.push({ ...member, expectedBalance: balance.value.remaining });
      }
      const saved = wouldCreateDebt
        ? await completeHistoricalIntakeWithDebt(tx, teacherId, pendingActionId, index, request, session, current.value?.id, cipher)
        : current.value
          ? await completion.completeLesson({ teacherId, scheduleId: current.value.id, attendance })
          : await scheduling.saveCompletedOnce(teacherId, { day: session.day, start: session.start, end: session.end,
            format: intakeHistoryFormat(request), location: request.location, note: request.note, participants: session.attendances.map(a => a.studentId), attendance,
            clientRequestId: `agent-intake-history:${pendingActionId}:${index}` });
      if (!saved.ok) return saved;
    }
    const readback = await readIntakeCourse(tx, teacherId, session, request, cipher); if (!readback.ok) return readback;
    if (readback.value?.status !== 'completed') return invalidIntake('历史完课回读不一致');
    references.push({ type: 'Schedule', id: readback.value.id });
  }
  return ok(references);
}

/** Historical intake preserves the teacher's explicit attendance even when it creates a negative balance.
 * This isolated path is only called by the full, already-confirmed intake transaction. Ordinary future
 * lesson completion continues to enforce sufficient balance in its shared use case. */
async function completeHistoricalIntakeWithDebt(
  tx: Prisma.TransactionClient,
  teacherId: string,
  pendingActionId: string,
  index: number,
  request: StudentIntakeRequest,
  session: SharedSession,
  existingScheduleId: string | undefined,
  cipher?: FieldCipher,
): Promise<Result<unknown, CommonError>> {
  return runWithAutomaticChangelogSuppressed(async () => {
  const schedules = createScheduleService({ getClient: async () => tx, cipher });
  const lessons = createLessonService({ getClient: async () => tx, cipher });
  const ledger = createLessonLedgerService({ getClient: async () => tx, cipher });
  const fields = { day: session.day, start: session.start, end: session.end, format: intakeHistoryFormat(request), location: request.location,
    note: request.note, participants: session.attendances.map(a => a.studentId) };
  let scheduleId = existingScheduleId;
  if (!scheduleId) {
    const saved = await createSchedulingCommandService({ getClient: async () => tx, cipher,
      completionFactory: options => createLessonCompletionUseCase(options) }).saveOnce(teacherId, {
      ...fields, clientRequestId: `agent-intake-history:${pendingActionId}:${index}` });
    if (!saved.ok) return saved;
    const row = await tx.schedule.findFirst({ where: { teacherId, clientRequestId: `agent-intake-history:${pendingActionId}:${index}` }, select: { id: true } });
    if (!row) return invalidIntake('历史课程保存回执缺失');
    scheduleId = row.id;
  }
  const before = await schedules.getOwnedSchedule({ teacherId, scheduleId }); if (!before.ok) return before;
  if (before.value.status !== 'planned' && before.value.status !== 'extra') return invalidIntake('历史课程状态已变化，请重新核对');
  const actualParticipants = [...before.value.participantIds].sort();
  if (JSON.stringify(actualParticipants) !== JSON.stringify(session.attendances.map(a => a.studentId).sort())
    || before.value.scheduledStart.getTime() !== sessionStart(session).getTime() || before.value.scheduledEnd.getTime() !== sessionEnd(session).getTime()) return invalidIntake('历史课程的成员或时间已变化，请重新核对');
  const priorLessons = await tx.lesson.count({ where: { teacherId, scheduleId } });
  if (priorLessons) return invalidIntake('历史课程已有出勤记录，请先核对');
  const balances = new Map<string, number>();
  for (const studentId of [...actualParticipants].sort()) {
    const revision = await advanceStudentLedgerRevision(tx, teacherId, studentId); if (!revision.ok) return revision;
  }
  for (const member of session.attendances) {
    const balance = await ledger.calculateBalance({ teacherId, studentId: member.studentId }); if (!balance.ok) return balance;
    balances.set(member.studentId, balance.value.remaining);
  }
  const completed = await schedules.updateScheduleStatus({ teacherId, scheduleId, targetStatus: 'completed' }); if (!completed.ok) return completed;
  const changelog = createChangelogService(tx, cipher);
  const references: ConfirmationObjectReference[] = [];
  for (const member of session.attendances) {
    const balanceBefore = balances.get(member.studentId)!;
    const lesson = await lessons.createLesson({ teacherId, studentId: member.studentId, scheduleId,
      date: sessionStart(session), status: member.status, ...(member.status === 'attended' && member.deductionUnits === 0 ? { billingExempt: true } : {}) });
    if (!lesson.ok) return lesson;
    if (member.status === 'attended' && member.deductionUnits > 0) {
      const debit = await ledger.recordConfirmedCompletionDeduction({ teacherId, lessonId: lesson.value.id, deductionUnits: member.deductionUnits });
      if (!debit.ok) return debit;
      const balance = await ledger.calculateBalance({ teacherId, studentId: member.studentId }); if (!balance.ok) return balance;
      if (balance.value.remaining !== balanceBefore - member.deductionUnits) return err(versionConflict());
      const snapshot = await tx.lessonLedgerEntry.findFirst({ where: { teacherId, lessonId: lesson.value.id, entryType: 'attendance_deduction' }, select: { id: true } });
      if (!snapshot) return invalidIntake('历史扣课流水回执缺失');
      await tx.scheduleCompletionSnapshot.create({ data: { teacherId, scheduleId, studentId: member.studentId, lessonId: lesson.value.id,
        lessonLedgerEntryId: snapshot.id, balanceBefore, balanceAfter: balance.value.remaining } });
    }
    const audit = await changelog.recordChange({ teacherId, module: 'lessons', action: 'create', targetType: 'Lesson', targetId: lesson.value.id,
      before: null, after: { id: lesson.value.id, scheduleId, studentId: member.studentId, status: member.status, deductionUnits: member.deductionUnits }, source: 'manual' });
    if (!audit.ok) return audit;
  }
  const after = await schedules.getOwnedSchedule({ teacherId, scheduleId }); if (!after.ok) return after;
  const scheduleAudit = await changelog.recordChange({ teacherId, module: 'scheduling', action: 'update', targetType: 'Schedule', targetId: scheduleId,
    before: scheduleAuditData(before.value), after: scheduleAuditData(after.value), source: 'manual' });
  if (!scheduleAudit.ok) return scheduleAudit;
  references.push({ type: 'Schedule', id: scheduleId });
  return ok({ summary: '历史课程已补录并记录欠课时', references });
  });
}

function scheduleAuditData(schedule: ScheduleData) {
  return { id: schedule.id, teacherId: schedule.teacherId, studentId: schedule.studentId, participantIds: schedule.participantIds, type: schedule.type,
    title: schedule.title, location: schedule.location, classFormat: schedule.classFormat, operationalNote: schedule.operationalNote,
    scheduledStartTs: schedule.scheduledStart, scheduledEndTs: schedule.scheduledEnd, status: schedule.status, confidence: schedule.confidence,
    pendingFields: schedule.pendingFields, sourceInput: schedule.sourceInput, parentId: schedule.parentId, createdAtTs: schedule.createdAt, updatedAtTs: schedule.updatedAt };
}
