import type { Prisma } from '@prisma/client';
import { createStudentService, normalizeStudentName } from '../../features/students/index.js';
import { createPaymentService } from '../../features/payments/index.js';
import { createHash } from 'node:crypto';
import { paymentAmountCents } from '../../features/payments/payment-amount.js';
import { importExcelLesson } from './student-excel-lesson.js';
import { createLessonLedgerService } from '../../features/payments/index.js';
import { importExcelExtra } from './student-excel-extra.js';
import { importExcelGroup, type GroupMember } from './student-excel-group.js';

type ImportRow = { row: number; name: string; grade: string; source?: string; stageGoal?: string; unitPrice?: unknown; payment?: { amount: number; lessonCount: number; paidAt: string }; lesson?: unknown; balance?: unknown; extra?: unknown };
export type StudentImportResult = { row: number; status: 'created' | 'duplicate' | 'invalid'; unitPrice?: 'created' | 'invalid'; payment?: 'created' | 'invalid'; lesson?: 'created' | 'invalid'; balance?: 'created' | 'matched' | 'invalid' | 'mismatch'; extra?: 'created' | 'invalid' }[];

/** Caller owns the teacher-scoped advisory lock and the idempotent transaction. */
export async function importStudentRows(tx: Prisma.TransactionClient, teacherId: string, rows: unknown, requestId: string): Promise<StudentImportResult> {
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 100) throw new Error('INVALID_IMPORT_ROWS');
  const parsed: (ImportRow | null)[] = rows.map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const row = value as Record<string, unknown>;
    if (!Number.isSafeInteger(row.row) || (row.row as number) < 1 || typeof row.name !== 'string' || !row.name.trim() || row.name.trim().length > 120
      || typeof row.grade !== 'string' || row.grade.trim().length > 120
      || (row.source !== undefined && (typeof row.source !== 'string' || row.source.length > 120))
      || (row.stageGoal !== undefined && (typeof row.stageGoal !== 'string' || row.stageGoal.length > 1000))) return null;
    const payment = row.payment && typeof row.payment === 'object' && !Array.isArray(row.payment) ? row.payment as ImportRow['payment'] : undefined;
    return { row: row.row as number, name: row.name.trim(), grade: row.grade.trim(),
      ...(row.source ? { source: (row.source as string).trim() } : {}), ...(row.stageGoal ? { stageGoal: (row.stageGoal as string).trim() } : {}), ...(row.unitPrice !== undefined ? { unitPrice: row.unitPrice } : {}), ...(payment ? { payment } : {}), ...(row.lesson ? { lesson: row.lesson } : {}), ...(row.balance !== undefined ? { balance: row.balance } : {}), ...(row.extra !== undefined ? { extra: row.extra } : {}) };
  });
  const names = parsed.flatMap(row => row ? [row.name] : []);
  const existing = new Set((await tx.student.findMany({ where: { teacherId }, select: { name: true } })).map(row => normalizeStudentName(row.name)));
  const counts = new Map<string, number>(); for (const name of names) { const key = normalizeStudentName(name); counts.set(key, (counts.get(key) ?? 0) + 1); }
  const groupExpected = new Map<string, number>();
  for (const row of rows) {
    const lesson = row && typeof row === 'object' && !Array.isArray(row) ? (row as Record<string, unknown>).lesson : undefined;
    if (!lesson || typeof lesson !== 'object' || Array.isArray(lesson) || (lesson as Record<string, unknown>).format !== '小班') continue;
    const l = lesson as Record<string, unknown>, key = JSON.stringify([l.day, l.start, l.end]);
    groupExpected.set(key, (groupExpected.get(key) ?? 0) + 1);
  }
  const result: StudentImportResult = [];
  const pending: Array<{ row: ImportRow; studentId: string; outcome: StudentImportResult[number]; index: number }> = [];
  for (const [index, row] of parsed.entries()) {
    if (!row) { result.push({ row: index + 1, status: 'invalid' }); continue; }
    const normalizedName = normalizeStudentName(row.name);
    if (existing.has(normalizedName) || counts.get(normalizedName)! > 1) { result.push({ row: row.row, status: 'duplicate' }); continue; }
    const priceCents = typeof row.unitPrice === 'number' && Number.isFinite(row.unitPrice) ? Math.round(row.unitPrice * 100) : NaN;
    const priceValid = Number.isSafeInteger(priceCents) && priceCents >= 0 && priceCents <= 2147483647 && priceCents / 100 === row.unitPrice;
    const created = await createStudentService(tx).createStudent({ teacherId, name: row.name, grade: row.grade, source: row.source, stageGoal: row.stageGoal, ...(priceValid && { unitPriceCents: priceCents }) });
    if (!created.ok) throw new Error('IMPORT_CREATE_FAILED');
    const outcome: StudentImportResult[number] = { row: row.row, status: 'created' };
    if (row.unitPrice !== undefined) outcome.unitPrice = priceValid ? 'created' : 'invalid';
    if (row.payment) {
      const { amount, lessonCount, paidAt } = row.payment;
      const validDate = typeof paidAt === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(paidAt) && !Number.isNaN(Date.parse(`${paidAt}T00:00:00+08:00`)) && new Date(`${paidAt}T00:00:00Z`).toISOString().slice(0, 10) === paidAt;
      if (paymentAmountCents(amount) === undefined || !Number.isSafeInteger(lessonCount) || lessonCount <= 0 || !validDate) {
        outcome.payment = 'invalid';
      } else {
        const key = createHash('sha256').update(`${requestId}:${row.row}:${index}`).digest('hex');
        const payment = await createPaymentService(tx as unknown as import('@prisma/client').PrismaClient).createPayment({ teacherId, studentId: created.value.id, clientRequestId: `excel-${key}`, amount, lessonCount, paidAt: new Date(`${paidAt}T00:00:00+08:00`) });
        if (!payment.ok) throw new Error('IMPORT_PAYMENT_FAILED');
        outcome.payment = 'created';
      }
    }
    pending.push({ row, studentId: created.value.id, outcome, index });
    if (row.extra !== undefined) {
      if (typeof row.extra !== 'string' || !row.extra.trim() || row.extra.length > 3000) outcome.extra = 'invalid';
      else { const key = createHash('sha256').update(`${requestId}:extra:${row.row}:${index}`).digest('hex'); await importExcelExtra(tx, teacherId, created.value.id, `excel-${key}`, row.extra); outcome.extra = 'created'; }
    }
    result.push(outcome);
  }
  const groups = new Map<string, typeof pending>();
  for (const item of pending) {
    const lesson = item.row.lesson;
    if (!lesson || typeof lesson !== 'object' || Array.isArray(lesson) || (lesson as Record<string, unknown>).format !== '小班') continue;
    const l = lesson as Record<string, unknown>, key = JSON.stringify([l.day, l.start, l.end]);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  for (const [key, items] of groups) {
    const members: GroupMember[] = items.map(item => ({ studentId: item.studentId, lesson: item.row.lesson as Record<string, unknown> }));
    const status = members.length === groupExpected.get(key) ? await importExcelGroup(tx, teacherId, `${requestId}:group:${key}`, members) : 'invalid';
    for (const item of items) item.outcome.lesson = status;
  }
  for (const { row, studentId, outcome, index } of pending) {
    if (row.lesson && outcome.lesson === undefined) outcome.lesson = await importExcelLesson(tx, teacherId, studentId, `${requestId}:${row.row}:${index}`, row.lesson);
    if (row.balance !== undefined) {
      if (!Number.isSafeInteger(row.balance) || Math.abs(row.balance as number) > 2147483647) outcome.balance = 'invalid';
      else {
        const ledger = createLessonLedgerService(tx);
        const current = await ledger.calculateBalance({ teacherId, studentId });
        if (!current.ok) throw new Error('IMPORT_BALANCE_FAILED');
        if (current.value.remaining === row.balance) outcome.balance = 'matched';
        else if (row.payment || row.lesson) outcome.balance = 'mismatch';
        else {
          const key = createHash('sha256').update(`${requestId}:balance:${row.row}:${index}`).digest('hex');
          const prepared = await ledger.prepareAdjustment({ teacherId, studentId, entryType: 'manual_adjustment', lessonDelta: row.balance as number, reason: 'Excel 导入期初课时余额', clientRequestId: `excel-${key}` });
          if (!prepared.ok) throw new Error('IMPORT_BALANCE_PREPARE_FAILED');
          const confirmed = await ledger.confirmAdjustment({ teacherId, confirmationId: prepared.value.confirmation.id });
          if (!confirmed.ok) throw new Error('IMPORT_BALANCE_CONFIRM_FAILED');
          outcome.balance = 'created';
        }
      }
    }
  }
  return result;
}
