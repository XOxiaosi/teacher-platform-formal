import { type Prisma, type PrismaClient } from '@prisma/client';
import { err, internalError, notFound, ok, validationError, versionConflict, type CommonError, type Result } from '@teacher-platform/contracts';
import { advanceStudentLedgerRevision, createLessonLedgerService } from '../../features/payments/index.js';
import { createChangelogService } from '../../shared/changelog/index.js';
import { decryptFieldValue, encryptFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';

type Db = PrismaClient | Prisma.TransactionClient;
type Row = { lessonId: string; studentId: string; studentName: string; lessonVersion: string; status: string; refund: number; balance: number };
export type CompletedScheduleVoidPreview = { scheduleId: string; scheduleVersion: string; scheduledStart: string; scheduledEnd: string; rows: Row[] };

export function parseCompletedScheduleVoid(value: unknown, scheduleId: string): CompletedScheduleVoidPreview | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  if (Object.keys(data).sort().join(',') !== 'rows,scheduleId,scheduleVersion,scheduledEnd,scheduledStart' || data.scheduleId !== scheduleId
    || typeof data.scheduleVersion !== 'string' || !Number.isFinite(Date.parse(data.scheduleVersion)) || !Array.isArray(data.rows) || !data.rows.length) return null;
  if (typeof data.scheduledStart !== 'string' || !Number.isFinite(Date.parse(data.scheduledStart)) || typeof data.scheduledEnd !== 'string' || !Number.isFinite(Date.parse(data.scheduledEnd))) return null;
  const rows: Row[] = [];
  for (const item of data.rows) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const r = item as Record<string, unknown>;
    if (Object.keys(r).sort().join(',') !== 'balance,lessonId,lessonVersion,refund,status,studentId,studentName'
      || typeof r.lessonId !== 'string' || !r.lessonId || typeof r.studentId !== 'string' || !r.studentId
      || typeof r.studentName !== 'string' || typeof r.lessonVersion !== 'string' || !Number.isFinite(Date.parse(r.lessonVersion))
      || !['attended', 'absent'].includes(String(r.status)) || !Number.isSafeInteger(r.refund) || (r.refund as number) < 0
      || (r.refund as number) > 2_147_483_647 || !Number.isSafeInteger(r.balance)) return null;
    rows.push(r as Row);
  }
  if (new Set(rows.map(r => r.lessonId)).size !== rows.length || new Set(rows.map(r => r.studentId)).size !== rows.length) return null;
  return { scheduleId, scheduleVersion: data.scheduleVersion, scheduledStart: data.scheduledStart, scheduledEnd: data.scheduledEnd, rows };
}

/** Reads actual lessons and net ledger effects. No write occurs during preview. */
export async function previewCompletedScheduleVoid(db: Db, teacherId: string, scheduleId: string, cipher: FieldCipher | undefined): Promise<Result<CompletedScheduleVoidPreview, CommonError>> {
  const schedule = await db.schedule.findFirst({ where: { id: scheduleId, teacherId }, include: { participants: true } });
  if (!schedule) return err(notFound('课程不存在'));
  if (schedule.status !== 'completed') return err(validationError('只有已完成课程可使用此操作', 'scheduleId'));
  const lessons = await db.lesson.findMany({ where: { teacherId, scheduleId }, include: { student: true, lessonLedgerEntries: true }, orderBy: { studentId: 'asc' } });
  if (!lessons.length || new Set(lessons.map(l => l.studentId)).size !== lessons.length) return err(validationError('出勤记录不完整，请先核对课程', 'scheduleId'));
  const participants = schedule.participants.map(p => p.studentId).sort();
  if (participants.length && JSON.stringify(participants) !== JSON.stringify(lessons.map(l => l.studentId).sort())) return err(validationError('课程名单与历史出勤不一致，请先核对', 'scheduleId'));
  const ledger = createLessonLedgerService({ getClient: async () => db, cipher });
  const rows: Row[] = [];
  for (const lesson of lessons) {
    if (lesson.student.teacherId !== teacherId || !['attended', 'absent'].includes(lesson.status)) return err(validationError('课次归属或出勤状态不明确，请先核对', 'scheduleId'));
    if (lesson.lessonLedgerEntries.some(e => e.teacherId !== teacherId || e.studentId !== lesson.studentId)) return err(validationError('课时流水归属异常，请先核对', 'scheduleId'));
    const net = lesson.lessonLedgerEntries.filter(e => e.entryType === 'attendance_deduction' || e.entryType === 'attendance_reversal').reduce((sum, e) => sum + e.lessonDelta, 0);
    if (!Number.isSafeInteger(net) || net > 0 || ((lesson.status !== 'attended' || lesson.billingExempt) && net !== 0)) return err(validationError('课时流水状态不一致，请先核对', 'scheduleId'));
    const refund = lesson.status === 'attended' && !lesson.billingExempt ? (lesson.lessonLedgerEntries.length === 0 ? 1 : -net) : 0;
    if (!Number.isSafeInteger(refund) || refund > 2_147_483_647) return err(validationError('退回课时超出范围', 'scheduleId'));
    const balance = await ledger.calculateBalance({ teacherId, studentId: lesson.studentId });
    if (!balance.ok) return balance;
    rows.push({ lessonId: lesson.id, studentId: lesson.studentId, studentName: decryptFieldValue(cipher, lesson.student.name), lessonVersion: lesson.updatedAtTs.toISOString(), status: lesson.status, refund, balance: balance.value.remaining });
  }
  return ok({ scheduleId, scheduleVersion: schedule.updatedAtTs.toISOString(), scheduledStart: schedule.scheduledStartTs.toISOString(), scheduledEnd: schedule.scheduledEndTs.toISOString(), rows });
}

/** Caller owns the transaction and must roll it back on any non-ok result. */
export async function executeCompletedScheduleVoid(tx: Prisma.TransactionClient, teacherId: string, expected: CompletedScheduleVoidPreview, cipher: FieldCipher | undefined): Promise<Result<true, CommonError>> {
  for (const studentId of [...new Set(expected.rows.map(r => r.studentId))].sort()) {
    const revision = await advanceStudentLedgerRevision(tx, teacherId, studentId);
    if (!revision.ok) return revision;
  }
  const fresh = await previewCompletedScheduleVoid(tx, teacherId, expected.scheduleId, cipher);
  if (!fresh.ok) return fresh;
  if (JSON.stringify(fresh.value) !== JSON.stringify(expected)) return err(versionConflict());
  const now = await createDatabaseTrustedClock(tx).now();
  if (!now.ok) return now;
  const ledger = createLessonLedgerService({ getClient: async () => tx, cipher });
  const audit = createChangelogService(tx, cipher);
  for (const row of expected.rows) {
    const lesson = await tx.lesson.findFirst({ where: { id: row.lessonId, teacherId }, include: { lessonLedgerEntries: true } });
    if (!lesson) return err(notFound('课次不存在'));
    const updated = await tx.lesson.updateMany({ where: { id: row.lessonId, teacherId, status: row.status, updatedAtTs: new Date(row.lessonVersion) }, data: { status: 'voided', updatedAtTs: now.value } });
    if (updated.count !== 1) return err(versionConflict());
    if (row.refund > 0 && lesson.lessonLedgerEntries.length > 0) {
      const entry = await tx.lessonLedgerEntry.create({ data: { teacherId, studentId: row.studentId, lessonId: row.lessonId, entryType: 'attendance_reversal', lessonDelta: row.refund, reasonCiphertext: encryptFieldValue(cipher, '删除已完成课程，退回该课实际扣课'), createdAtTs: now.value } });
      const logged = await audit.recordChange({ teacherId, module: 'payments', action: 'create', targetType: 'LessonLedgerEntry', targetId: entry.id, before: null, after: { lessonId: row.lessonId, lessonDelta: row.refund, entryType: 'attendance_reversal' }, source: 'system' });
      if (!logged.ok) return err(internalError('退课时流水审计失败'));
    }
    const logged = await audit.recordChange({ teacherId, module: 'lessons', action: 'update', targetType: 'Lesson', targetId: row.lessonId, before: { status: row.status }, after: { status: 'voided', refunded: row.refund }, source: 'system' });
    if (!logged.ok) return err(internalError('课程作废审计失败'));
    const balance = await ledger.calculateBalance({ teacherId, studentId: row.studentId });
    if (!balance.ok) return balance;
    if (balance.value.remaining !== row.balance + row.refund) return err(versionConflict());
  }
  const changed = await tx.schedule.updateMany({ where: { id: expected.scheduleId, teacherId, status: 'completed', updatedAtTs: new Date(expected.scheduleVersion) }, data: { status: 'cancelled', updatedAtTs: now.value } });
  if (changed.count !== 1) return err(versionConflict());
  const logged = await audit.recordChange({ teacherId, module: 'scheduling', action: 'cancel', targetType: 'Schedule', targetId: expected.scheduleId, before: { status: 'completed' }, after: { status: 'cancelled', voidedLessons: expected.rows.map(r => r.lessonId) }, source: 'system' });
  return logged.ok ? ok(true) : err(internalError('课程作废审计失败'));
}
