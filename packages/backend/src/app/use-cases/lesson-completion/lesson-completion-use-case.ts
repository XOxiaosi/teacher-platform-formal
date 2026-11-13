import { Prisma, type PrismaClient } from '@prisma/client';
import { err, internalError, notFound, ok, validationError, versionConflict, type CommonError, type Result } from '@teacher-platform/contracts';
import { createLessonService } from '../../../features/lessons/index.js';
import { advanceStudentLedgerRevision, createLessonLedgerService } from '../../../features/payments/index.js';
import { createScheduleService } from '../../../features/scheduling/index.js';
import { createChangelogService, defaultChangelogFactory, runWithAutomaticChangelogSuppressed, type ChangelogFactory } from '../../../shared/changelog/index.js';
import { createFieldCipherFromEnv, type FieldCipher } from '../../../shared/field-encryption/index.js';
import type {
  LessonCompletionAttendanceInput,
  LessonCompletionOutput,
  LessonCompletionUseCase,
  LessonCompletionUseCaseOptions,
} from './types.js';

class TransactionRollback<T> extends Error {
  constructor(readonly result: Result<T, CommonError>) { super('lesson-completion transaction rollback'); }
}

const MAX_LEDGER_UNITS = 2_147_483_647;

export function createLessonCompletionUseCase(options: LessonCompletionUseCaseOptions & {
  changelogFactory?: ChangelogFactory;
  cipher?: FieldCipher;
}): LessonCompletionUseCase {
  const cipher = options.cipher ?? createFieldCipherFromEnv();
  const changelogFactory = options.changelogFactory ?? defaultChangelogFactory;

  return {
    async completeLesson(input) {
      if (!input.teacherId?.trim() || !input.scheduleId?.trim()) return err(validationError('教师和课程编号必填'));
      const prisma = await options.getClient();
      const canOpenTransaction = '$transaction' in prisma && typeof (prisma as PrismaClient).$transaction === 'function';
      const execute = async (tx: Prisma.TransactionClient): Promise<Result<LessonCompletionOutput, CommonError>> => {
        const schedules = createScheduleService({ getClient: async () => tx, cipher });
        const lessons = createLessonService({ getClient: async () => tx, cipher });
        const ledger = createLessonLedgerService({ getClient: async () => tx, cipher });
        const scheduleResult = await schedules.getOwnedSchedule({ teacherId: input.teacherId, scheduleId: input.scheduleId });
        if (!scheduleResult.ok) return scheduleResult;
        const schedule = scheduleResult.value;

        if (schedule.status === 'completed') {
          const existing = await tx.lesson.findMany({ where: { teacherId: input.teacherId, scheduleId: schedule.id } });
          if (existing.length !== schedule.participantIds.length) return err(validationError('已完成课程的出勤记录不完整，请在课时核对中处理', 'scheduleId'));
          return ok({ schedule, participants: [] });
        }
        if (schedule.status !== 'planned' && schedule.status !== 'extra') return err(validationError('仅待上课课程可以确认完课', 'scheduleId'));
        if (schedule.type !== 'lesson' || schedule.participantIds.length === 0) return err(validationError('课程缺少有效参与人', 'scheduleId'));
        const priorLessons = await tx.lesson.findMany({ where: { teacherId: input.teacherId, scheduleId: schedule.id },
          include: { lessonLedgerEntries: true } });
        if (priorLessons.some(lesson => lesson.status !== 'pending' || !schedule.participantIds.includes(lesson.studentId)
          || lesson.lessonLedgerEntries.length === 0 || lesson.lessonLedgerEntries.some(entry => entry.teacherId !== input.teacherId || entry.studentId !== lesson.studentId
            || !['attendance_deduction', 'attendance_reversal'].includes(entry.entryType))
          || lesson.lessonLedgerEntries.reduce((sum, entry) => sum + entry.lessonDelta, 0) !== 0))
          return err(validationError('课程已有出勤记录，未执行完课；请刷新后核对', 'scheduleId'));

        const attendance = validateAttendance(input.attendance, schedule.participantIds);
        if (!attendance.ok) return attendance;
        const students = await tx.student.findMany({ where: { teacherId: input.teacherId, id: { in: schedule.participantIds } }, select: { id: true, name: true } });
        if (students.length !== schedule.participantIds.length) return err(notFound('课程参与学生不存在'));

        const balances = new Map<string, number>();
        for (const studentId of [...schedule.participantIds].sort()) {
          const revision = await advanceStudentLedgerRevision(tx, input.teacherId, studentId);
          if (!revision.ok) return revision;
        }
        for (const item of attendance.value) {
          const balance = await ledger.calculateBalance({ teacherId: input.teacherId, studentId: item.studentId });
          if (!balance.ok) return balance;
          balances.set(item.studentId, balance.value.remaining);
          if (item.expectedBalance !== balance.value.remaining) {
            return err({ ...versionConflict(), message: '学生课时余额已变化，请重新预览并核对后再确认' });
          }
          // Attendance is a historical fact. An unpaid balance becomes debt;
          // the frozen balance/CAS checks still protect concurrent changes.
        }

        const completed = await schedules.updateScheduleStatus({ teacherId: input.teacherId, scheduleId: schedule.id, targetStatus: 'completed' });
        if (!completed.ok) return completed;

        const participantResults: LessonCompletionOutput['participants'] = [];
        for (const item of attendance.value) {
          const prior = priorLessons.find(row => row.studentId === item.studentId);
          if (prior) await tx.lesson.update({ where: { id: prior.id }, data: { status: item.status, billingExempt: item.status === 'attended' && item.deductionUnits === 0 } });
          const lesson = prior ? await lessons.getOwnedLesson({ teacherId: input.teacherId, lessonId: prior.id }) : await lessons.createLesson({
            teacherId: input.teacherId,
            studentId: item.studentId,
            scheduleId: schedule.id,
            date: schedule.scheduledStart,
            status: item.status,
            ...(item.status === 'attended' && item.deductionUnits === 0 ? { billingExempt: true } : {}),
          });
          if (!lesson.ok) return lesson;

          let ledgerEntryId: string | undefined;
          if (item.status === 'attended' && item.deductionUnits > 0) {
            const entry = await ledger.recordConfirmedCompletionDeduction({ teacherId: input.teacherId, lessonId: lesson.value.id, deductionUnits: item.deductionUnits });
            if (!entry.ok) return entry;
            ledgerEntryId = entry.value.id;
          }

          const balanceBefore = balances.get(item.studentId)!;
          const balanceAfter = balanceBefore - item.deductionUnits;
          if (ledgerEntryId) {
            await tx.scheduleCompletionSnapshot.create({ data: {
              teacherId: input.teacherId,
              scheduleId: schedule.id,
              studentId: item.studentId,
              lessonId: lesson.value.id,
              lessonLedgerEntryId: ledgerEntryId,
              balanceBefore,
              balanceAfter,
            } });
          }
          const lessonAudit = await createChangelogService(tx, cipher).recordChange({
            teacherId: input.teacherId,
            module: 'lessons',
            action: 'create',
            targetType: 'Lesson',
            targetId: lesson.value.id,
            before: null,
            after: { id: lesson.value.id, scheduleId: schedule.id, studentId: item.studentId, status: item.status, deductionUnits: item.deductionUnits },
            source: 'manual',
          });
          if (!lessonAudit.ok) return err(internalError('课程出勤审计写入失败'));
          participantResults.push({ lesson: lesson.value, deductionUnits: item.deductionUnits, balanceBefore, balanceAfter });
        }

        const scheduleAudit = await changelogFactory(tx).recordChange({
          teacherId: input.teacherId,
          module: 'scheduling',
          action: 'update',
          targetType: 'Schedule',
          targetId: schedule.id,
          before: scheduleAuditData(schedule),
          after: scheduleAuditData(completed.value),
          source: 'manual',
        });
        if (!scheduleAudit.ok) return err(internalError('课程完课审计写入失败'));

        for (const result of participantResults) {
          const current = await ledger.calculateBalance({ teacherId: input.teacherId, studentId: result.lesson.studentId });
          if (!current.ok) return current;
          if (current.value.remaining !== result.balanceAfter) return err(versionConflict());
        }
        return ok({ schedule: completed.value, participants: participantResults });
      };

      const run = async (tx: Prisma.TransactionClient) => {
        const result = await execute(tx);
        if (!result.ok) throw new TransactionRollback(result);
        return result;
      };
      try {
        return await runWithAutomaticChangelogSuppressed(() => (
          canOpenTransaction
            ? (prisma as PrismaClient).$transaction(run, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
            : run(prisma as Prisma.TransactionClient)
        ));
      } catch (caught) {
        if (caught instanceof TransactionRollback) {
          return caught.result;
        }
        if (caught instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(caught.code)) return err(versionConflict());
        return err(internalError('完课未保存，请刷新课程和课时余额后重试'));
      }
    },
  };
}

function validateAttendance(value: LessonCompletionAttendanceInput[], participantIds: string[]) {
  if (!Array.isArray(value) || value.length !== participantIds.length) return err(validationError('必须逐一确认课程中的每位学生', 'attendance'));
  const byId = new Map<string, LessonCompletionAttendanceInput>();
  for (const item of value) {
    if (!item || typeof item.studentId !== 'string' || byId.has(item.studentId)) return err(validationError('出勤名单包含重复或无效学生', 'attendance'));
    if (item.status !== 'attended' && item.status !== 'absent') return err(validationError('每位学生都必须明确选择出勤或缺勤', 'attendance'));
    if (!Number.isSafeInteger(item.deductionUnits) || item.deductionUnits < 0 || item.deductionUnits > MAX_LEDGER_UNITS) return err(validationError('扣课量必须是 0 到账本上限之间的整数', 'deductionUnits'));
    if (!Number.isSafeInteger(item.expectedBalance)) return err(validationError('余额预览快照无效，请重新加载', 'expectedBalance'));
    if (item.status === 'absent' && item.deductionUnits !== 0) return err(validationError('缺勤学生的扣课量必须为 0', 'deductionUnits'));
    byId.set(item.studentId, item);
  }
  if (participantIds.some((id) => !byId.has(id)) || [...byId.keys()].some((id) => !participantIds.includes(id))) return err(validationError('出勤名单必须与当前课程参与人完全一致', 'attendance'));
  return ok(participantIds.map((id) => byId.get(id)!));
}

function scheduleAuditData(schedule: LessonCompletionOutput['schedule']) {
  return {
    id: schedule.id, teacherId: schedule.teacherId, studentId: schedule.studentId, type: schedule.type,
    participantIds: schedule.participantIds, location: schedule.location, classFormat: schedule.classFormat,
    operationalNote: schedule.operationalNote, scheduledStartTs: schedule.scheduledStart, scheduledEndTs: schedule.scheduledEnd,
    status: schedule.status, confidence: schedule.confidence, pendingFields: schedule.pendingFields,
    sourceInput: schedule.sourceInput, parentId: schedule.parentId, createdAtTs: schedule.createdAt, updatedAtTs: schedule.updatedAt,
  };
}
