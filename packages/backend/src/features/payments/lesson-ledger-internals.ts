import { Prisma, type PrismaClient } from '@prisma/client';
import { err, ok, validationError, type CommonError, type Result } from '@teacher-platform/contracts';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import { decryptFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import type {
  CreateLedgerAdjustmentInput,
  LedgerAdjustmentConfirmationData,
  LessonLedgerBalance,
  LessonLedgerEntryData,
  PreparedLedgerAdjustmentData,
  RecordLessonStatusTransitionInput,
} from './types.js';

type LedgerPrismaClient = PrismaClient | Prisma.TransactionClient;

/** Internal balance, adjustment, and row-projection helpers for LessonLedgerService. */
export async function clientFor(prisma: LedgerPrismaClient) {
  return { prisma, clock: createDatabaseTrustedClock(prisma) };
}

export async function calculateBalanceFor(
  prisma: LedgerPrismaClient,
  teacherId: string,
  studentId: string,
): Promise<LessonLedgerBalance> {
  const [entries, legacyPayments, legacyLessons] = await Promise.all([
    prisma.lessonLedgerEntry.findMany({ where: { teacherId, studentId }, select: { entryType: true, lessonDelta: true } }),
    prisma.payment.aggregate({ where: { teacherId, studentId, status: 'normal', lessonLedgerEntries: { none: {} } }, _sum: { lessonCount: true } }),
    prisma.lesson.count({ where: { teacherId, studentId, status: 'attended', billingExempt: false,
      lessonLedgerEntries: { none: {} } } }),
  ]);
  const legacyPurchased = legacyPayments._sum.lessonCount ?? 0;
  const purchased = legacyPurchased + entries.filter((x) => x.entryType === 'purchase').reduce((sum, x) => sum + x.lessonDelta, 0);
  const attended = legacyLessons - entries
    .filter((x) => x.entryType === 'attendance_deduction' || x.entryType === 'attendance_reversal')
    .reduce((sum, x) => sum + x.lessonDelta, 0);
  const adjustments = entries
    .filter((x) => !['purchase', 'attendance_deduction', 'attendance_reversal'].includes(x.entryType))
    .reduce((sum, x) => sum + x.lessonDelta, 0);
  return { purchased, attended, adjustments, remaining: purchased - attended + adjustments };
}

export function sameAdjustment(row: any, input: CreateLedgerAdjustmentInput, cipher: FieldCipher | undefined) {
  return row.studentId === input.studentId
    && row.entryType === input.entryType
    && row.lessonDelta === input.lessonDelta
    && decryptFieldValue(cipher, row.reasonCiphertext) === input.reason;
}

export function preparedAdjustment(
  confirmation: any,
  balanceBefore: LessonLedgerBalance,
  cipher: FieldCipher | undefined,
): PreparedLedgerAdjustmentData {
  const delta = confirmation.status === 'pending' ? confirmation.lessonDelta : 0;
  return {
    confirmation: toConfirmation(confirmation, cipher),
    balanceBefore,
    balanceAfter: {
      ...balanceBefore,
      adjustments: balanceBefore.adjustments + delta,
      remaining: balanceBefore.remaining + delta,
    },
  };
}

export function validateAdjustment(input: CreateLedgerAdjustmentInput): Result<true, CommonError> {
  if (!input.studentId?.trim()) return err(validationError('studentId 必填', 'studentId'));
  if (!input.clientRequestId?.trim()) return err(validationError('clientRequestId 必填', 'clientRequestId'));
  if (!input.reason?.trim()) return err(validationError('调整原因必填', 'reason'));
  if (
    !Number.isSafeInteger(input.lessonDelta)
    || input.lessonDelta === 0
    || input.lessonDelta < -2_147_483_648
    || input.lessonDelta > 2_147_483_647
  ) return err(validationError('课时调整必须是非零整数', 'lessonDelta'));
  if (!['refund', 'gift', 'manual_adjustment'].includes(input.entryType)) return err(validationError('不支持的账本类型', 'entryType'));
  if (input.entryType === 'refund' && input.lessonDelta >= 0) return err(validationError('退款课时必须为负数', 'lessonDelta'));
  if (input.entryType === 'gift' && input.lessonDelta <= 0) return err(validationError('赠课课时必须为正数', 'lessonDelta'));
  return ok(true);
}

export function isUnique(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

export function ledgerAudit(entry: {
  studentId: string;
  entryType: string;
  lessonDelta: number;
  paymentId?: string | null;
  lessonId?: string | null;
  adjustmentConfirmationId?: string | null;
  statusCorrectionConfirmationId?: string | null;
}) {
  return { studentId: entry.studentId, entryType: entry.entryType, lessonDelta: entry.lessonDelta,
    paymentId: entry.paymentId ?? null, lessonId: entry.lessonId ?? null,
    adjustmentConfirmationId: entry.adjustmentConfirmationId ?? null,
    statusCorrectionConfirmationId: entry.statusCorrectionConfirmationId ?? null };
}

export function attendanceTransitionPlan(input: RecordLessonStatusTransitionInput) {
  if (input.fromStatus === 'attended' && input.toStatus === 'absent') {
    return ok({ entryType: 'attendance_reversal' as const, lessonDelta: 1, reason: '课次状态由完成改为缺席，回退 1 课时' });
  }
  if (input.fromStatus === 'absent' && input.toStatus === 'attended') {
    if (!Number.isSafeInteger(input.deductionUnits) || input.deductionUnits === undefined || input.deductionUnits < 1 || input.deductionUnits > 2_147_483_647) {
      return err(validationError('缺席改为已出勤时必须提供已确认的正整数扣课次数', 'deductionUnits'));
    }
    return ok({ entryType: 'attendance_deduction' as const, lessonDelta: -input.deductionUnits,
      reason: `课次状态由缺席改为完成，补扣 ${input.deductionUnits} 课时` });
  }
  return err(validationError('课次状态账本只接受完成与缺席之间的更正', 'status'));
}

export function toEntry(row: any, cipher: FieldCipher | undefined): LessonLedgerEntryData {
  return { id: row.id, teacherId: row.teacherId, studentId: row.studentId, entryType: row.entryType,
    lessonDelta: row.lessonDelta, amount: row.amount ?? null, amountCents: row.amountCents ?? null, occurredAt: row.occurredAtTs ?? null,
    reason: row.reasonCiphertext == null ? null : decryptFieldValue(cipher, row.reasonCiphertext),
    paymentId: row.paymentId ?? null, lessonId: row.lessonId ?? null,
    adjustmentConfirmationId: row.adjustmentConfirmationId ?? null,
    statusCorrectionConfirmationId: row.statusCorrectionConfirmationId ?? null,
    clientRequestId: row.clientRequestId ?? null, createdAt: row.createdAtTs };
}

export function toConfirmation(row: any, cipher: FieldCipher | undefined): LedgerAdjustmentConfirmationData {
  return { id: row.id, teacherId: row.teacherId, studentId: row.studentId, entryType: row.entryType,
    lessonDelta: row.lessonDelta, reason: decryptFieldValue(cipher, row.reasonCiphertext),
    clientRequestId: row.clientRequestId, status: row.status, confirmedAt: row.confirmedAtTs ?? null,
    createdAt: row.createdAtTs, updatedAt: row.updatedAtTs,
    entry: row.ledgerEntry ? toEntry(row.ledgerEntry, cipher) : null };
}
