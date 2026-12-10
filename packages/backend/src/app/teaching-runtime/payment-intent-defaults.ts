import type { PrismaClient, Prisma } from '@prisma/client';
import { ok, err, validationError } from '@teacher-platform/contracts';
import { inferPaymentLessons } from '../../features/payments/payment-service.js';
import { hasSourceNumber, NUMBER_WORD } from './source-numbers.js';
import { sourcePaymentDay, paymentLocalDay } from './source-payment-day.js';

/** Freeze defaults from the database clock and owned price before planning a write. */
export async function paymentIntentDefaults(db: Prisma.TransactionClient, teacherId: string, source: string, args: Record<string, unknown>, now: Date) {
  const proof = { ...args };
  const day = sourcePaymentDay(source, now);
  if (!day) return err(validationError('请核对原话中的具体付款日期', 'paidAt'));
  if (args.paidAt === undefined) {
    args.paidAt = `${day}T00:00:00+08:00`;
    proof.paidAt = args.paidAt;
  } else {
    const localDay = paymentLocalDay(args.paidAt);
    if (!localDay) return err(validationError('付款日期格式无效', 'paidAt'));
    if (localDay !== day) return err(validationError('付款日期与教师原话不符', 'paidAt'));
  }
  const explicitLessons = new RegExp(`${NUMBER_WORD}\\s*(?:节|次|课时)`, 'u').test(source);
  if (!explicitLessons && typeof args.amount === 'number' && typeof args.studentId === 'string') {
    const inferred = await inferPaymentLessons(db as PrismaClient, teacherId, args.studentId, args.amount);
    if (!inferred.ok) return inferred;
    if (args.lessonCount !== undefined && args.lessonCount !== inferred.value.lessonCount) return err(validationError('课时数与正式单价推算不符', 'lessonCount'));
    args.lessonCount = inferred.value.lessonCount;
    const note = typeof args.note === 'string' ? args.note : '';
    args.note = note.includes(inferred.value.explanation) ? note : [note, inferred.value.explanation].filter(Boolean).join('；');
    delete proof.lessonCount;
  } else if (args.lessonCount !== undefined && !hasSourceNumber(source, args.lessonCount)) return err(validationError('课时数与原话不符', 'lessonCount'));
  return ok(proof);
}
