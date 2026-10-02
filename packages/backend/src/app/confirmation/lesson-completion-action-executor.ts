import type { Prisma } from '@prisma/client';
import { err, notFound, ok, validationError, versionConflict } from '@teacher-platform/contracts';
import { createScheduleService } from '../../features/scheduling/index.js';
import { createLessonCompletionUseCase } from '../use-cases/lesson-completion/index.js';
import type { ConfirmableActionExecutor, ConfirmableActionExecutorInput } from './types.js';
import type { FieldCipher } from '../../shared/field-encryption/index.js';

const MAX_LEDGER_UNITS = 2_147_483_647;

interface CompletionParameters {
  scheduleId: string;
  expectedScheduleUpdatedAt: string;
  participantIds: string[];
  attendance: Array<{ studentId: string; status: 'attended' | 'absent'; deductionUnits: number; expectedBalance: number }>;
}

function plain(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseParameters(value: unknown): CompletionParameters | null {
  if (!plain(value) || Object.keys(value).some(key => !['scheduleId', 'expectedScheduleUpdatedAt', 'participantIds', 'attendance'].includes(key))
    || typeof value.scheduleId !== 'string' || !value.scheduleId.trim() || value.scheduleId.length > 128
    || typeof value.expectedScheduleUpdatedAt !== 'string' || Number.isNaN(Date.parse(value.expectedScheduleUpdatedAt))
    || !Array.isArray(value.participantIds) || value.participantIds.length < 1 || value.participantIds.length > 100
    || !value.participantIds.every(id => typeof id === 'string' && id.trim().length > 0 && id.length <= 128)
    || new Set(value.participantIds).size !== value.participantIds.length
    || !Array.isArray(value.attendance) || value.attendance.length !== value.participantIds.length) return null;
  const seen = new Set<string>();
  for (const raw of value.attendance) {
    if (!plain(raw) || Object.keys(raw).some(key => !['studentId', 'status', 'deductionUnits', 'expectedBalance'].includes(key))
      || typeof raw.studentId !== 'string' || !raw.studentId.trim() || raw.studentId.length > 128 || seen.has(raw.studentId)
      || (raw.status !== 'attended' && raw.status !== 'absent')
      || !Number.isSafeInteger(raw.deductionUnits) || (raw.deductionUnits as number) < 0 || (raw.deductionUnits as number) > MAX_LEDGER_UNITS
      || !Number.isSafeInteger(raw.expectedBalance)
      || (raw.status === 'absent' && raw.deductionUnits !== 0)) return null;
    seen.add(raw.studentId);
  }
  if (value.participantIds.some(id => !seen.has(id as string))) return null;
  const canonicalInstant = new Date(value.expectedScheduleUpdatedAt).toISOString();
  if (canonicalInstant !== value.expectedScheduleUpdatedAt) return null;
  return value as unknown as CompletionParameters;
}

function timeLabel(start: Date, end: Date): string {
  const date = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium' }).format(start);
  const time = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return `${date} ${time.format(start)}–${time.format(end)}（北京时间）`;
}

export function createLessonCompletionActionExecutor(tx: Prisma.TransactionClient, cipher?: FieldCipher): ConfirmableActionExecutor {
  const schedules = createScheduleService({ getClient: async () => tx, cipher });
  const completion = createLessonCompletionUseCase({ getClient: async () => tx, cipher });
  return {
    async execute(input: ConfirmableActionExecutorInput) {
      const parameters = parseParameters(input.parameters);
      if (!parameters || input.target.type !== 'Schedule' || input.target.id !== parameters.scheduleId) {
        return err(validationError('待确认完课参数无效或课程编号不一致', 'parameters'));
      }
      const current = await schedules.getOwnedSchedule({ teacherId: input.teacherId, scheduleId: parameters.scheduleId });
      if (!current.ok) return current;
      if (current.value.updatedAt.toISOString() !== parameters.expectedScheduleUpdatedAt
        || current.value.type !== 'lesson' || !['planned', 'extra'].includes(current.value.status)
        || current.value.participantIds.length !== parameters.participantIds.length
        || current.value.participantIds.some(id => !parameters.participantIds.includes(id))) return err(versionConflict());

      const completed = await completion.completeLesson({
        teacherId: input.teacherId,
        scheduleId: parameters.scheduleId,
        attendance: parameters.attendance,
      });
      if (!completed.ok) return completed;
      if (completed.value.participants.length !== parameters.attendance.length) return err(versionConflict());

      const students = await tx.student.findMany({
        where: { teacherId: input.teacherId, id: { in: parameters.participantIds } }, select: { id: true, name: true },
      });
      if (students.length !== parameters.participantIds.length) return err(notFound('课程参与学生不存在'));
      const names = new Map(students.map(student => [student.id, student.name]));
      const attendance = new Map(parameters.attendance.map(item => [item.studentId, item]));
      const lines = completed.value.participants.map(item => {
        const selected = attendance.get(item.lesson.studentId)!;
        return `${names.get(item.lesson.studentId) ?? '学生'}${selected.status === 'attended' ? '出勤' : '缺勤'}，本次扣 ${item.deductionUnits} 次，余额 ${item.balanceBefore}→${item.balanceAfter}`;
      });
      return ok({
        summary: `已完课 ${timeLabel(completed.value.schedule.scheduledStart, completed.value.schedule.scheduledEnd)}；${lines.join('；')}`,
        references: [
          { type: 'Schedule' as const, id: completed.value.schedule.id },
          ...completed.value.participants.flatMap(item => [
            { type: 'Lesson' as const, id: item.lesson.id },
            { type: 'Student' as const, id: item.lesson.studentId },
          ]),
        ],
      });
    },
  };
}
