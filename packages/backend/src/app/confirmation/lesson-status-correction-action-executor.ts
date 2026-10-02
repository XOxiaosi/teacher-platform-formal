import type { Prisma } from '@prisma/client';
import { err, ok, validationError } from '@teacher-platform/contracts';
import { createLessonStatusFixUseCase } from '../use-cases/lesson-status-fix/index.js';
import type { PlannedLessonLedgerEntry } from '../use-cases/lesson-status-fix/types.js';
import type { ConfirmableActionExecutor } from './types.js';
import type { FieldCipher } from '../../shared/field-encryption/index.js';

const MAX_LEDGER_UNITS = 2_147_483_647;
const statuses = ['attended', 'absent'] as const;
const invalid = () => err(validationError('待确认的课次状态更正参数无效，请重新预览', 'parameters'));
const plain = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export function createLessonStatusCorrectionActionExecutor(tx: Prisma.TransactionClient, cipher?: FieldCipher): ConfirmableActionExecutor {
  const corrections = createLessonStatusFixUseCase({ getClient: async () => tx, cipher });
  return { async execute(input) {
    const value = input.parameters;
    if (input.target.type !== 'Lesson' || !plain(value)
      || Object.keys(value).some(key => !['lessonId', 'fromStatus', 'targetStatus', 'expectedLessonUpdatedAt', 'expectedBalance', 'plannedLedgerEntry', 'deductionUnits', 'reason'].includes(key))
      || value.lessonId !== input.target.id || typeof value.lessonId !== 'string' || !value.lessonId.trim()
      || !statuses.includes(value.fromStatus as (typeof statuses)[number])
      || !statuses.includes(value.targetStatus as (typeof statuses)[number]) || value.fromStatus === value.targetStatus
      || typeof value.expectedLessonUpdatedAt !== 'string'
      || Number.isNaN(Date.parse(value.expectedLessonUpdatedAt))
      || new Date(value.expectedLessonUpdatedAt).toISOString() !== value.expectedLessonUpdatedAt
      || !Number.isSafeInteger(value.expectedBalance)
      || typeof value.reason !== 'string' || !value.reason.trim() || value.reason.trim().length > 500
      || (value.deductionUnits !== undefined && (!Number.isSafeInteger(value.deductionUnits) || (value.deductionUnits as number) < 0 || (value.deductionUnits as number) > MAX_LEDGER_UNITS))) return invalid();
    let plannedLedgerEntry: PlannedLessonLedgerEntry | null = null;
    if (value.plannedLedgerEntry !== null) {
      if (!plain(value.plannedLedgerEntry) || Object.keys(value.plannedLedgerEntry).length !== 2
        || (value.plannedLedgerEntry.entryType !== 'attendance_deduction' && value.plannedLedgerEntry.entryType !== 'attendance_reversal')
        || !Number.isSafeInteger(value.plannedLedgerEntry.lessonDelta)) return invalid();
      plannedLedgerEntry = { entryType: value.plannedLedgerEntry.entryType, lessonDelta: value.plannedLedgerEntry.lessonDelta as number };
    } else if (value.plannedLedgerEntry !== null) return invalid();

    const result = await corrections.executeConfirmedLessonStatusCorrection({
      teacherId: input.teacherId,
      lessonId: value.lessonId,
      expectedFromStatus: value.fromStatus as (typeof statuses)[number],
      targetStatus: value.targetStatus as (typeof statuses)[number],
      expectedLessonUpdatedAt: new Date(value.expectedLessonUpdatedAt),
      expectedBalanceBefore: value.expectedBalance as number,
      expectedPlannedLedgerEntry: plannedLedgerEntry,
      ...(value.deductionUnits !== undefined ? { deductionUnits: value.deductionUnits as number } : {}),
      reason: value.reason,
      clientRequestId: `agent-confirmed:${input.pendingActionId}`,
    });
    if (!result.ok) return result;
    const from = result.value.confirmation.fromStatus === 'attended' ? '出勤' : '缺勤';
    const to = result.value.confirmation.toStatus === 'attended' ? '出勤' : '缺勤';
    const balanceDelta = result.value.balance.remaining - (value.expectedBalance as number);
    const ledgerEntry = result.value.confirmation.entry;
    const ledgerSummary = ledgerEntry
      ? `账本流水 ${ledgerEntry.lessonDelta > 0 ? '+' : ''}${ledgerEntry.lessonDelta} 次`
      : balanceDelta !== 0 ? '兼容旧记录的余额投影，无账本流水' : '无账本流水';
    return ok({
      summary: `课次状态已由${from}更正为${to}，课时余额 ${value.expectedBalance}→${result.value.balance.remaining}（余额变化 ${balanceDelta > 0 ? '+' : ''}${balanceDelta} 次；${ledgerSummary}）`,
      references: [
        { type: 'Lesson' as const, id: result.value.lesson.id },
        { type: 'Student' as const, id: result.value.lesson.studentId },
      ],
    });
  } };
}
