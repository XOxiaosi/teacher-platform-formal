import { ok, type CommonError, type Result } from '@teacher-platform/contracts';
import type { Prisma } from '@prisma/client';
import { createLessonLedgerService } from '../../features/payments/index.js';
import { createSchedulingCommandService } from '../../features/scheduling-commands/scheduling-command-service.js';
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
      for (const member of session.attendances) {
        const balance = await ledger.calculateBalance({ teacherId, studentId: member.studentId }); if (!balance.ok) return balance;
        attendance.push({ ...member, expectedBalance: balance.value.remaining });
      }
      const saved = current.value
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
