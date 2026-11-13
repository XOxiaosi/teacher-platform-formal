import type { Prisma } from '@prisma/client';
import { createHistoricalCompletionExecutor } from '../teaching-runtime/historical-completion-proposal.js';
import { createLessonLedgerService } from '../../features/payments/index.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import { createSchedulingCommandService } from '../../features/scheduling-commands/scheduling-command-service.js';
import { createLessonCompletionUseCase } from '../use-cases/lesson-completion/index.js';
import { createHash } from 'node:crypto';

type ExcelLesson = { day?: unknown; start?: unknown; end?: unknown; format?: unknown; status?: unknown; deduction?: unknown };

/** Imports explicit, ended one-to-one sessions with a stated attendance and deduction. */
export async function importExcelLesson(tx: Prisma.TransactionClient, teacherId: string, studentId: string, requestId: string, raw: unknown): Promise<'created' | 'invalid'> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'invalid';
  const lesson = raw as ExcelLesson, { day, start, end, format, status, deduction } = lesson;
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`)) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day
    || typeof start !== 'string' || typeof end !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(start) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(end) || start >= end
    || format !== '一对一' || !['已出勤', '出勤', '已上课', '缺勤', '未出勤'].includes(String(status))
    || !Number.isSafeInteger(deduction) || (deduction as number) < 0 || (deduction as number) > 2147483647) return 'invalid';
  const begins = new Date(`${day}T${start}:00+08:00`), ends = new Date(`${day}T${end}:00+08:00`);
  const now = await createDatabaseTrustedClock(tx).now();
  if (!now.ok) throw new Error('IMPORT_CLOCK_FAILED');
  if (ends > now.value) return 'invalid';
  const conflicts = await tx.schedule.count({ where: { teacherId, type: 'lesson', status: { not: 'cancelled' }, scheduledStartTs: { lt: ends }, scheduledEndTs: { gt: begins } } });
  if (conflicts) return 'invalid';
  const student = await tx.student.findFirst({ where: { id: studentId, teacherId }, select: { updatedAtTs: true } });
  const balance = await createLessonLedgerService(tx).calculateBalance({ teacherId, studentId });
  if (!student || !balance.ok) throw new Error('IMPORT_BALANCE_FAILED');
  if (['缺勤', '未出勤'].includes(String(status)) || deduction !== 1) {
    const scheduler = createSchedulingCommandService({ getClient: async () => tx, completionFactory: options => createLessonCompletionUseCase(options) });
    const key = createHash('sha256').update(requestId).digest('hex');
    const result = await scheduler.saveCompletedOnce(teacherId, { day, start, end, format: '一对一', location: '待补充', note: 'Excel 导入的历史上课记录', participants: [studentId],
      attendance: [{ studentId, status: ['缺勤', '未出勤'].includes(String(status)) ? 'absent' : 'attended', deductionUnits: deduction as number, expectedBalance: balance.value.remaining }], clientRequestId: `excel-${key}` });
    if (!result.ok) throw new Error('IMPORT_LESSON_FAILED');
    return 'created';
  }
  const candidate = { studentId, expectedStudentUpdatedAt: student.updatedAtTs.toISOString(), expectedBalance: balance.value,
    expectedBalanceAfter: { ...balance.value, attended: balance.value.attended + 1, remaining: balance.value.remaining - 1 },
    sessions: [{ day, start, end, scheduledStart: begins.toISOString(), scheduledEnd: ends.toISOString(), snapshot: null }],
    format, location: '待补充', note: 'Excel 导入的历史上课记录', deductionPerSession: 1 };
  const result = await createHistoricalCompletionExecutor(tx).execute({ teacherId, target: { type: 'Student', id: studentId }, pendingActionId: requestId, importSource: 'excel', parameters: { candidate } });
  if (!result.ok) throw new Error('IMPORT_LESSON_FAILED');
  return 'created';
}
