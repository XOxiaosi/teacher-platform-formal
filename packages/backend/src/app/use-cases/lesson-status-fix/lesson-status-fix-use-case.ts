import { Prisma, type PrismaClient } from '@prisma/client';
import { err, internalError, notFound, ok, validationError, versionConflict, type CommonError, type Result } from '@teacher-platform/contracts';
import { createLessonService } from '../../../features/lessons/index.js';
import { advanceStudentLedgerRevision, createLessonLedgerService } from '../../../features/payments/index.js';
import type { LessonLedgerBalance, LessonLedgerEntryData } from '../../../features/payments/types.js';
import { createChangelogService } from '../../../shared/changelog/index.js';
import { createFieldCipherFromEnv, decryptFieldValue, encryptFieldValue, type FieldCipher } from '../../../shared/field-encryption/index.js';
import { createDatabaseTrustedClock } from '../../../shared/trusted-clock/index.js';
import type { ConfirmedLessonStatusCorrectionData, ConfirmLessonStatusCorrectionInput, CorrectableLessonStatus, ExecuteConfirmedLessonStatusCorrectionInput, LessonBalance, LessonStatusCorrectionConfirmationData, LessonStatusFixUseCase, PlannedLessonLedgerEntry, PreparedLessonStatusCorrectionData, PrepareLessonStatusCorrectionInput, PreviewLessonStatusCorrectionInput, LessonStatusCorrectionPreviewData } from './types.js';

type Db = PrismaClient | Prisma.TransactionClient;
class Rollback<T> extends Error { constructor(readonly result: Result<T, CommonError>) { super('lesson-status-fix rollback'); } }

export interface LessonStatusFixUseCaseOptions { getClient: () => Promise<Db>; cipher?: FieldCipher; }
function isOptions(value: PrismaClient | LessonStatusFixUseCaseOptions): value is LessonStatusFixUseCaseOptions {
  return typeof value === 'object' && value !== null && typeof (value as LessonStatusFixUseCaseOptions).getClient === 'function';
}
function correctable(value: string): value is CorrectableLessonStatus { return value === 'attended' || value === 'absent'; }
const CLIENT_REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const MAX_REASON_LENGTH = 500;
function toBalance(value: LessonLedgerBalance): LessonBalance { return { purchased: value.purchased, attended: value.attended, adjustments: value.adjustments, remaining: value.remaining }; }
function projectedBalance(before: LessonBalance, ledgerDelta: number): LessonBalance {
  return { ...before, attended: before.attended - ledgerDelta, remaining: before.remaining + ledgerDelta };
}
function plannedEntry(from: CorrectableLessonStatus, to: CorrectableLessonStatus, priorDelta: number, deductionUnits?: number): PlannedLessonLedgerEntry | null {
  if (from === 'absent' && to === 'attended' && deductionUnits !== undefined && deductionUnits > 0) return { entryType: 'attendance_deduction', lessonDelta: -deductionUnits };
  return from === 'attended' && to === 'absent' && priorDelta < 0 ? { entryType: 'attendance_reversal', lessonDelta: -priorDelta } : null;
}
function toEntry(row: any, cipher: FieldCipher | undefined): LessonLedgerEntryData {
  return { id: row.id, teacherId: row.teacherId, studentId: row.studentId, entryType: row.entryType, lessonDelta: row.lessonDelta, amount: row.amount ?? null, reason: row.reasonCiphertext == null ? null : decryptFieldValue(cipher, row.reasonCiphertext), paymentId: row.paymentId ?? null, lessonId: row.lessonId ?? null, adjustmentConfirmationId: row.adjustmentConfirmationId ?? null, statusCorrectionConfirmationId: row.statusCorrectionConfirmationId ?? null, clientRequestId: row.clientRequestId ?? null, createdAt: row.createdAtTs };
}
function toConfirmation(row: any, cipher: FieldCipher | undefined): LessonStatusCorrectionConfirmationData {
  return { id: row.id, teacherId: row.teacherId, lessonId: row.lessonId, studentId: row.studentId, fromStatus: row.fromStatus as CorrectableLessonStatus, toStatus: row.toStatus as CorrectableLessonStatus, ...(row.deductionUnits !== null && row.deductionUnits !== undefined ? { deductionUnits: row.deductionUnits } : {}), reason: decryptFieldValue(cipher, row.reasonCiphertext), clientRequestId: row.clientRequestId, status: row.status as 'pending' | 'confirmed' | 'expired', expectedLessonUpdatedAt: row.expectedLessonUpdatedAtTs, expectedBalanceBefore: row.expectedBalanceBefore ?? null, confirmedAt: row.confirmedAtTs ?? null, createdAt: row.createdAtTs, updatedAt: row.updatedAtTs, entry: row.ledgerEntry ? toEntry(row.ledgerEntry, cipher) : null };
}

/** A formal attendance correction can only move through prepare then confirm. */
export function createLessonStatusFixUseCase(prismaOrOptions: PrismaClient | LessonStatusFixUseCaseOptions): LessonStatusFixUseCase {
  const getClient = isOptions(prismaOrOptions) ? prismaOrOptions.getClient : async () => prismaOrOptions;
  const cipher = isOptions(prismaOrOptions) ? (prismaOrOptions.cipher ?? createFieldCipherFromEnv()) : createFieldCipherFromEnv();
  async function transact<T>(work: (tx: Db) => Promise<Result<T, CommonError>>): Promise<Result<T, CommonError>> {
    const prisma = await getClient(); const opens = '$transaction' in prisma && typeof (prisma as PrismaClient).$transaction === 'function';
    const run = async (tx: Db) => { const result = await work(tx); if (!result.ok) throw new Rollback(result); return result; };
    // Per-key advisory locks provide the serialization boundary. Read Committed
    // gives a waiter a fresh snapshot after it acquires that lock, so it can
    // replay the winner instead of surfacing a PostgreSQL serialization error.
    // Cross-key confirmations still rely on the Lesson compare-and-set below.
    try { if (opens) return await (prisma as PrismaClient).$transaction(run, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }); return await run(prisma); }
    catch (caught) {
      if (caught instanceof Rollback) { if (!opens) throw caught; return caught.result; }
      if (!opens) throw caught;
      if (caught instanceof Prisma.PrismaClientKnownRequestError && (caught.code === 'P2002' || caught.code === 'P2034')) return err(versionConflict());
      return err(internalError('课次状态更正保存失败'));
    }
  }
  async function balanceFor(tx: Db, teacherId: string, studentId: string) {
    return createLessonLedgerService({ getClient: async () => tx, cipher }).calculateBalance({ teacherId, studentId });
  }
  async function attendanceDelta(tx: Db, teacherId: string, lessonId: string) {
    const aggregate = await tx.lessonLedgerEntry.aggregate({ where: { teacherId, lessonId, entryType: { in: ['attendance_deduction', 'attendance_reversal'] } }, _sum: { lessonDelta: true } });
    return aggregate._sum.lessonDelta ?? 0;
  }
  async function knownDeductionUnits(tx: Db, teacherId: string, lessonId: string): Promise<number | undefined> {
    const snapshot = await tx.scheduleCompletionSnapshot.findFirst({
      where: { teacherId, lessonId },
      select: { balanceBefore: true, balanceAfter: true },
    });
    if (snapshot) {
      const units = snapshot.balanceBefore - snapshot.balanceAfter;
      return Number.isSafeInteger(units) && units >= 0 && units <= 2_147_483_647 ? units : undefined;
    }
    const entries = await tx.lessonLedgerEntry.findMany({
      where: { teacherId, lessonId, entryType: { in: ['attendance_deduction', 'attendance_reversal'] } },
      select: { lessonDelta: true },
    });
    const amounts = new Set(entries.map((entry) => Math.abs(entry.lessonDelta)));
    if (amounts.size !== 1) return undefined;
    const units = [...amounts][0];
    return Number.isSafeInteger(units) && units > 0 && units <= 2_147_483_647 ? units : undefined;
  }
  function resolveDeductionUnits(input: {
    fromStatus: CorrectableLessonStatus;
    toStatus: CorrectableLessonStatus;
    billingExempt: boolean;
    knownUnits: number | undefined;
    suppliedUnits: number | undefined;
  }): Result<number | undefined, CommonError> {
    if (input.toStatus !== 'attended' || input.fromStatus !== 'absent') {
      return input.suppliedUnits === undefined
        ? ok(undefined)
        : err(validationError('只有更正为已出勤时才需要提供扣课次数', 'deductionUnits'));
    }
    const knownUnits = input.billingExempt ? 0 : input.knownUnits;
    if (knownUnits !== undefined && input.suppliedUnits !== undefined && input.suppliedUnits !== knownUnits) {
      return err(validationError(`课次历史记录显示原扣课量为 ${knownUnits} 次，请按原数量更正`, 'deductionUnits'));
    }
    const units = knownUnits ?? input.suppliedUnits;
    if (units === undefined) return err(validationError('无法从历史记录确认原扣课量，请明确填写本次扣课次数', 'deductionUnits'));
    if (!Number.isSafeInteger(units) || units < 0 || units > 2_147_483_647) {
      return err(validationError('扣课次数必须是 0 到 2147483647 之间的整数', 'deductionUnits'));
    }
    return ok(units);
  }
  async function lock(tx: Db, key: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
  }
  async function previewInTransaction(
    tx: Db,
    input: PreviewLessonStatusCorrectionInput,
    expectedFromStatus?: CorrectableLessonStatus,
    expectedLessonUpdatedAt?: Date,
  ): Promise<Result<LessonStatusCorrectionPreviewData, CommonError>> {
    if (!input.lessonId?.trim()) return err(validationError('lessonId 必填', 'lessonId'));
    if (!correctable(input.targetStatus)) return err(validationError('仅可在已上课与缺席之间更正', 'targetStatus'));
    if (input.deductionUnits !== undefined && (!Number.isSafeInteger(input.deductionUnits) || input.deductionUnits < 0 || input.deductionUnits > 2_147_483_647)) return err(validationError('扣课次数必须是 0 到 2147483647 之间的整数', 'deductionUnits'));
    const lessons = createLessonService({ getClient: async () => tx });
    const lesson = await lessons.getOwnedLesson({ teacherId: input.teacherId, lessonId: input.lessonId });
    if (!lesson.ok) return lesson;
    if (!correctable(lesson.value.status)) return err(validationError('仅已生成且已上课或缺席的课次可更正', 'lessonId'));
    if (lesson.value.status === input.targetStatus) return err(validationError('更正前后状态不能相同', 'targetStatus'));
    if (expectedFromStatus !== undefined && lesson.value.status !== expectedFromStatus) return err(versionConflict());
    if (expectedLessonUpdatedAt !== undefined && lesson.value.updatedAt.getTime() !== expectedLessonUpdatedAt.getTime()) return err(versionConflict());
    await lock(tx, `lesson-status-correction:balance:${input.teacherId}:${lesson.value.studentId}`);
    const lessonBilling = await tx.lesson.findFirst({ where: { id: lesson.value.id, teacherId: input.teacherId }, select: { billingExempt: true } });
    if (!lessonBilling) return err(notFound('课次不存在'));
    const schedule = await tx.schedule.findFirst({ where: { id: lesson.value.scheduleId, teacherId: input.teacherId }, select: { status: true } });
    if (!schedule || schedule.status !== 'completed') return err(validationError('仅已完成课程可以更正出勤', 'lessonId'));
    const fromStatus = lesson.value.status as CorrectableLessonStatus;
    const priorDelta = await attendanceDelta(tx, input.teacherId, lesson.value.id);
    const knownUnits = fromStatus === 'absent' && input.targetStatus === 'attended'
      ? await knownDeductionUnits(tx, input.teacherId, lesson.value.id)
      : undefined;
    const resolved = resolveDeductionUnits({
      fromStatus, toStatus: input.targetStatus, billingExempt: lessonBilling.billingExempt,
      knownUnits, suppliedUnits: input.deductionUnits,
    });
    if (!resolved.ok) return resolved;
    const plannedLedgerEntry = lessonBilling.billingExempt ? null : plannedEntry(fromStatus, input.targetStatus, priorDelta, resolved.value);
    const balance = await balanceFor(tx, input.teacherId, lesson.value.studentId);
    if (!balance.ok) return balance;
    const before = toBalance(balance.value);
    const balanceDelta = lessonBilling.billingExempt ? 0 : plannedLedgerEntry?.lessonDelta
      ?? (fromStatus === 'attended' && input.targetStatus === 'absent' && priorDelta >= 0 ? 1 : 0);
    if (plannedLedgerEntry?.entryType === 'attendance_deduction' && -plannedLedgerEntry.lessonDelta > before.remaining) return err(validationError('课时余额不足，无法恢复为已出勤', 'deductionUnits'));
    return ok({ lesson: lesson.value, fromStatus, toStatus: input.targetStatus, expectedLessonUpdatedAt: lesson.value.updatedAt,
      billingExempt: lessonBilling.billingExempt,
      ...(resolved.value !== undefined ? { deductionUnits: resolved.value } : {}), balanceBefore: before,
      balanceAfter: projectedBalance(before, balanceDelta), plannedLedgerEntry });
  }

  return {
    async previewLessonStatusCorrection(input: PreviewLessonStatusCorrectionInput): Promise<Result<LessonStatusCorrectionPreviewData, CommonError>> {
      const client = await getClient();
      return previewInTransaction(client, input);
    },

    async executeConfirmedLessonStatusCorrection(input: ExecuteConfirmedLessonStatusCorrectionInput): Promise<Result<ConfirmedLessonStatusCorrectionData, CommonError>> {
      if (!CLIENT_REQUEST_ID_PATTERN.test(input.clientRequestId?.trim() ?? '')) return err(validationError('clientRequestId 格式无效', 'clientRequestId'));
      if (!input.reason?.trim() || input.reason.trim().length > MAX_REASON_LENGTH) return err(validationError('更正原因必填且不能超过 500 个字符', 'reason'));
      if (!(input.expectedLessonUpdatedAt instanceof Date) || Number.isNaN(input.expectedLessonUpdatedAt.getTime())) return err(validationError('课次版本无效，请重新预览', 'expectedLessonUpdatedAt'));
      if (!Number.isSafeInteger(input.expectedBalanceBefore)) return err(validationError('余额快照无效，请重新预览', 'expectedBalanceBefore'));
      if (input.expectedPlannedLedgerEntry !== null
        && (!input.expectedPlannedLedgerEntry || !['attendance_deduction', 'attendance_reversal'].includes(input.expectedPlannedLedgerEntry.entryType)
          || !Number.isSafeInteger(input.expectedPlannedLedgerEntry.lessonDelta))) return err(validationError('扣课计划快照无效，请重新预览', 'expectedPlannedLedgerEntry'));
      const tx = await getClient();
      if ('$transaction' in tx && typeof (tx as PrismaClient).$transaction === 'function') return err(validationError('课次状态更正必须在确认事务中执行'));
      await lock(tx, `lesson-status-correction:lesson:${input.teacherId}:${input.lessonId}`);
      const target = await tx.lesson.findFirst({ where: { id: input.lessonId, teacherId: input.teacherId }, select: { studentId: true } });
      if (!target) return err(notFound('课次不存在'));
      const revision = await advanceStudentLedgerRevision(tx as Prisma.TransactionClient, input.teacherId, target.studentId);
      if (!revision.ok) return revision;
      const preview = await previewInTransaction(tx, input, input.expectedFromStatus, input.expectedLessonUpdatedAt);
      if (!preview.ok) return preview;
      const planned = preview.value.plannedLedgerEntry;
      if (preview.value.balanceBefore.remaining !== input.expectedBalanceBefore
        || (planned?.entryType ?? null) !== (input.expectedPlannedLedgerEntry?.entryType ?? null)
        || (planned?.lessonDelta ?? null) !== (input.expectedPlannedLedgerEntry?.lessonDelta ?? null)) {
        return err({ ...versionConflict(), message: '课时余额或扣课计划已变化，请重新预览并核对后再确认' });
      }
      const now = await createDatabaseTrustedClock(tx).now();
      if (!now.ok) return now;
      const created = await tx.lessonStatusCorrectionConfirmation.create({ data: {
        teacherId: input.teacherId, lessonId: preview.value.lesson.id, studentId: preview.value.lesson.studentId,
        fromStatus: preview.value.fromStatus, toStatus: preview.value.toStatus,
        ...(preview.value.deductionUnits !== undefined ? { deductionUnits: preview.value.deductionUnits } : {}),
        reasonCiphertext: encryptFieldValue(cipher, input.reason.trim()), clientRequestId: input.clientRequestId.trim(),
        expectedLessonUpdatedAtTs: preview.value.expectedLessonUpdatedAt, createdAtTs: now.value, updatedAtTs: now.value,
      }, include: { ledgerEntry: true } });
      const changed = await tx.lesson.updateMany({ where: {
        id: preview.value.lesson.id, teacherId: input.teacherId, status: preview.value.fromStatus,
        updatedAtTs: preview.value.expectedLessonUpdatedAt,
      }, data: {
        status: preview.value.toStatus,
        ...(preview.value.toStatus === 'attended' && preview.value.deductionUnits === 0 ? { billingExempt: true } : {}),
        updatedAtTs: now.value,
      } });
      if (changed.count !== 1) return err(versionConflict());
      const ledger = createLessonLedgerService({ getClient: async () => tx, cipher });
      const entry = await ledger.recordLessonStatusTransition({
        teacherId: input.teacherId, lessonId: preview.value.lesson.id,
        fromStatus: preview.value.fromStatus, toStatus: preview.value.toStatus,
        ...(preview.value.deductionUnits !== undefined ? { deductionUnits: preview.value.deductionUnits } : {}),
        reason: input.reason.trim(), statusCorrectionConfirmationId: created.id,
      });
      if (!entry.ok) return entry;
      const confirmed = await tx.lessonStatusCorrectionConfirmation.updateMany({
        where: { id: created.id, teacherId: input.teacherId, status: 'pending' },
        data: { status: 'confirmed', confirmedAtTs: now.value, updatedAtTs: now.value },
      });
      if (confirmed.count !== 1) return err(versionConflict());
      const lessonAudit = await createChangelogService(tx, cipher).recordChange({
        teacherId: input.teacherId, module: 'lessons', action: 'update', targetType: 'Lesson', targetId: preview.value.lesson.id,
        before: { status: preview.value.fromStatus },
        after: { status: preview.value.toStatus, billingExempt: preview.value.toStatus === 'attended' && preview.value.deductionUnits === 0 ? true : preview.value.billingExempt, correctionConfirmationId: created.id },
        source: 'manual',
      });
      if (!lessonAudit.ok) return err(internalError('课次更正审计写入失败'));
      const confirmationAudit = await createChangelogService(tx, cipher).recordChange({
        teacherId: input.teacherId, module: 'lessons', action: 'update', targetType: 'LessonStatusCorrectionConfirmation', targetId: created.id,
        before: { status: 'pending' }, after: { status: 'confirmed', deductionUnits: preview.value.deductionUnits, ledgerEntryId: entry.value?.id ?? null },
        source: 'manual',
      });
      if (!confirmationAudit.ok) return err(internalError('课次更正确认审计写入失败'));
      const lessons = createLessonService({ getClient: async () => tx });
      const savedLesson = await lessons.getOwnedLesson({ teacherId: input.teacherId, lessonId: preview.value.lesson.id });
      if (!savedLesson.ok) return savedLesson;
      const savedConfirmation = await tx.lessonStatusCorrectionConfirmation.findFirst({ where: { id: created.id, teacherId: input.teacherId }, include: { ledgerEntry: true } });
      if (!savedConfirmation) return err(internalError('课次更正确认读取失败'));
      const balance = await balanceFor(tx, input.teacherId, preview.value.lesson.studentId);
      return balance.ok ? ok({ confirmation: toConfirmation(savedConfirmation, cipher), lesson: savedLesson.value, balance: toBalance(balance.value) }) : balance;
    },

    async prepareLessonStatusCorrection(input: PrepareLessonStatusCorrectionInput): Promise<Result<PreparedLessonStatusCorrectionData, CommonError>> {
      if (!input.lessonId?.trim()) return err(validationError('lessonId 必填', 'lessonId'));
      if (!CLIENT_REQUEST_ID_PATTERN.test(input.clientRequestId?.trim() ?? '')) return err(validationError('clientRequestId 格式无效', 'clientRequestId'));
      if (!input.reason?.trim() || input.reason.trim().length > MAX_REASON_LENGTH) return err(validationError('更正原因必填且不能超过 500 个字符', 'reason'));
      if (!correctable(input.targetStatus)) return err(validationError('仅可在已上课与缺席之间更正', 'targetStatus'));
      if (input.deductionUnits !== undefined && (!Number.isSafeInteger(input.deductionUnits) || input.deductionUnits < 0 || input.deductionUnits > 2_147_483_647)) return err(validationError('扣课次数必须是 0 到 2147483647 之间的整数', 'deductionUnits'));
      if (input.targetStatus === 'absent' && input.deductionUnits !== undefined) return err(validationError('只有更正为已出勤时才需要提供扣课次数', 'deductionUnits'));
      return transact(async (tx) => {
        await lock(tx, `lesson-status-correction:prepare:${input.teacherId}:${input.clientRequestId.trim()}`);
        const existing = await tx.lessonStatusCorrectionConfirmation.findFirst({ where: { teacherId: input.teacherId, clientRequestId: input.clientRequestId.trim() }, include: { ledgerEntry: true } });
        if (existing) {
          if (existing.lessonId !== input.lessonId || existing.toStatus !== input.targetStatus || decryptFieldValue(cipher, existing.reasonCiphertext) !== input.reason.trim()) return err(versionConflict());
          if (existing.deductionUnits !== null && existing.deductionUnits !== undefined && input.deductionUnits !== undefined && existing.deductionUnits !== input.deductionUnits) return err(versionConflict());
          const existingLesson = await tx.lesson.findFirst({ where: { id: existing.lessonId, teacherId: input.teacherId }, select: { billingExempt: true } });
          if (!existingLesson) return err(notFound('课次不存在'));
          if (existing.status === 'pending') {
            const current = await tx.lesson.findFirst({ where: { id: existing.lessonId, teacherId: input.teacherId }, select: { status: true, updatedAtTs: true } });
            if (!current || current.status !== existing.fromStatus || current.updatedAtTs.getTime() !== existing.expectedLessonUpdatedAtTs.getTime()) return err(versionConflict());
            await lock(tx, `lesson-status-correction:balance:${input.teacherId}:${existing.studentId}`);
          }
          const balance = await balanceFor(tx, input.teacherId, existing.studentId); if (!balance.ok) return balance;
          const before = toBalance(balance.value);
          if (existing.status === 'pending' && (existing.expectedBalanceBefore == null || existing.expectedBalanceBefore !== before.remaining)) {
            return err({ ...versionConflict(), message: '课时余额已变化或缺少余额快照，请重新预览后再确认' });
          }
          const priorDelta = await attendanceDelta(tx, input.teacherId, existing.lessonId);
          const knownUnits = existing.fromStatus === 'absent' && existing.toStatus === 'attended'
            ? await knownDeductionUnits(tx, input.teacherId, existing.lessonId)
            : undefined;
          const resolved = resolveDeductionUnits({
            fromStatus: existing.fromStatus as CorrectableLessonStatus,
            toStatus: existing.toStatus as CorrectableLessonStatus,
            billingExempt: existingLesson.billingExempt,
            knownUnits,
            suppliedUnits: input.deductionUnits ?? existing.deductionUnits ?? undefined,
          });
          if (!resolved.ok) return resolved;
          if (existing.deductionUnits !== null && existing.deductionUnits !== undefined && existing.deductionUnits !== resolved.value) return err(versionConflict());
          let current = existing;
          if (existing.status === 'pending' && resolved.value !== undefined && existing.deductionUnits !== resolved.value) {
            const updated = await tx.lessonStatusCorrectionConfirmation.updateMany({
              where: { id: existing.id, teacherId: input.teacherId, status: 'pending', deductionUnits: null },
              data: { deductionUnits: resolved.value },
            });
            if (updated.count !== 1) return err(versionConflict());
            const audit = await createChangelogService(tx, cipher).recordChange({
              teacherId: input.teacherId,
              module: 'lessons',
              action: 'update',
              targetType: 'LessonStatusCorrectionConfirmation',
              targetId: existing.id,
              before: { status: 'pending', deductionUnits: null },
              after: { status: 'pending', deductionUnits: resolved.value },
              source: 'manual',
            });
            if (!audit.ok) return err(internalError('课次扣课次数审计写入失败'));
            const saved = await tx.lessonStatusCorrectionConfirmation.findFirst({ where: { id: existing.id, teacherId: input.teacherId }, include: { ledgerEntry: true } });
            if (!saved) return err(internalError('课次更正读取失败'));
            current = saved;
          }
          const confirmation = toConfirmation(current, cipher);
          if (confirmation.status === 'confirmed') return ok({ confirmation, balanceBefore: before, balanceAfter: before, plannedLedgerEntry: confirmation.entry ? { entryType: confirmation.entry.entryType as PlannedLessonLedgerEntry['entryType'], lessonDelta: confirmation.entry.lessonDelta } : null });
          const correction = plannedEntry(confirmation.fromStatus, confirmation.toStatus, priorDelta, resolved.value);
          const plannedLedgerEntry = existingLesson.billingExempt ? null : correction;
          const balanceDelta = existingLesson.billingExempt ? 0 : plannedLedgerEntry?.lessonDelta
            ?? (confirmation.fromStatus === 'attended' && confirmation.toStatus === 'absent' && priorDelta >= 0 ? 1 : 0);
          if (plannedLedgerEntry?.entryType === 'attendance_deduction' && -plannedLedgerEntry.lessonDelta > before.remaining) return err(validationError('课时余额不足，无法恢复为已出勤', 'deductionUnits'));
          return ok({ confirmation, balanceBefore: before, balanceAfter: projectedBalance(before, balanceDelta), plannedLedgerEntry });
        }
        const preview = await previewInTransaction(tx, input);
        if (!preview.ok) return preview;
        const now = await createDatabaseTrustedClock(tx).now(); if (!now.ok) return now;
        const created = await tx.lessonStatusCorrectionConfirmation.create({ data: {
          teacherId: input.teacherId, lessonId: preview.value.lesson.id, studentId: preview.value.lesson.studentId,
          fromStatus: preview.value.fromStatus, toStatus: preview.value.toStatus,
          ...(preview.value.deductionUnits !== undefined ? { deductionUnits: preview.value.deductionUnits } : {}),
          reasonCiphertext: encryptFieldValue(cipher, input.reason.trim()), clientRequestId: input.clientRequestId.trim(),
          expectedLessonUpdatedAtTs: preview.value.expectedLessonUpdatedAt,
          expectedBalanceBefore: preview.value.balanceBefore.remaining,
          createdAtTs: now.value, updatedAtTs: now.value,
        }, include: { ledgerEntry: true } });
        const audit = await createChangelogService(tx, cipher).recordChange({ teacherId: input.teacherId, module: 'lessons', action: 'create', targetType: 'LessonStatusCorrectionConfirmation', targetId: created.id, before: null, after: { lessonId: created.lessonId, studentId: created.studentId, fromStatus: created.fromStatus, toStatus: created.toStatus, deductionUnits: created.deductionUnits, expectedBalanceBefore: created.expectedBalanceBefore, status: 'pending' }, source: 'manual' });
        if (!audit.ok) return err(internalError('课次更正审计写入失败'));
        return ok({ confirmation: toConfirmation(created, cipher), balanceBefore: preview.value.balanceBefore,
          balanceAfter: preview.value.balanceAfter, plannedLedgerEntry: preview.value.plannedLedgerEntry });
      });
    },

    async confirmLessonStatusCorrection(input: ConfirmLessonStatusCorrectionInput): Promise<Result<ConfirmedLessonStatusCorrectionData, CommonError>> {
      if (!input.confirmationId?.trim()) return err(validationError('confirmationId 必填', 'confirmationId'));
      return transact(async (tx) => {
        await lock(tx, `lesson-status-correction:confirm:${input.teacherId}:${input.confirmationId.trim()}`);
        const confirmation = await tx.lessonStatusCorrectionConfirmation.findFirst({ where: { id: input.confirmationId.trim(), teacherId: input.teacherId }, include: { ledgerEntry: true } });
        if (!confirmation) return err(notFound('课次状态更正确认不存在'));
        const lessons = createLessonService({ getClient: async () => tx });
        if (confirmation.status === 'confirmed') {
          const lesson = await lessons.getOwnedLesson({ teacherId: input.teacherId, lessonId: confirmation.lessonId }); if (!lesson.ok) return lesson;
          const balance = await balanceFor(tx, input.teacherId, confirmation.studentId); return balance.ok ? ok({ confirmation: toConfirmation(confirmation, cipher), lesson: lesson.value, balance: toBalance(balance.value) }) : balance;
        }
        if (confirmation.status !== 'pending' || !correctable(confirmation.fromStatus) || !correctable(confirmation.toStatus)) return err(validationError('该课次更正不能确认', 'confirmationId'));
        await lock(tx, `lesson-status-correction:balance:${input.teacherId}:${confirmation.studentId}`);
        const revision = await advanceStudentLedgerRevision(tx as Prisma.TransactionClient, input.teacherId, confirmation.studentId);
        if (!revision.ok) return revision;
        if (confirmation.expectedBalanceBefore == null || !Number.isSafeInteger(confirmation.expectedBalanceBefore)) {
          return err({ ...versionConflict(), message: '更正请求缺少余额快照，请重新预览后再确认' });
        }
        const balanceBefore = await balanceFor(tx, input.teacherId, confirmation.studentId);
        if (!balanceBefore.ok) return balanceBefore;
        if (balanceBefore.value.remaining !== confirmation.expectedBalanceBefore) {
          return err({ ...versionConflict(), message: '课时余额已变化，请重新预览并核对后再确认' });
        }
        const lessonRow = await tx.lesson.findFirst({ where: { id: confirmation.lessonId, teacherId: input.teacherId }, select: { billingExempt: true, schedule: { select: { status: true } } } });
        if (!lessonRow || lessonRow.schedule.status !== 'completed') return err(validationError('仅已完成课程可以更正出勤', 'confirmationId'));
        let deductionUnits = confirmation.deductionUnits ?? undefined;
        if (confirmation.fromStatus === 'absent' && confirmation.toStatus === 'attended' && deductionUnits === undefined) {
          const knownUnits = await knownDeductionUnits(tx, input.teacherId, confirmation.lessonId);
          const resolved = resolveDeductionUnits({ fromStatus: 'absent', toStatus: 'attended', billingExempt: lessonRow.billingExempt, knownUnits, suppliedUnits: undefined });
          if (!resolved.ok || resolved.value === undefined) return resolved.ok ? err(validationError('更正预览缺少已确认扣课次数，请重新核对后重试', 'deductionUnits')) : resolved;
          deductionUnits = resolved.value;
          const stored = await tx.lessonStatusCorrectionConfirmation.updateMany({ where: { id: confirmation.id, teacherId: input.teacherId, status: 'pending', deductionUnits: null }, data: { deductionUnits } });
          if (stored.count !== 1) return err(versionConflict());
        }
        if (!lessonRow.billingExempt && confirmation.fromStatus === 'absent' && confirmation.toStatus === 'attended'
          && (deductionUnits ?? 0) > balanceBefore.value.remaining) {
          return err(validationError('课时余额不足，无法恢复为已出勤', 'deductionUnits'));
        }
        const now = await createDatabaseTrustedClock(tx).now(); if (!now.ok) return now;
        const changed = await tx.lesson.updateMany({ where: { id: confirmation.lessonId, teacherId: input.teacherId, status: confirmation.fromStatus, updatedAtTs: confirmation.expectedLessonUpdatedAtTs }, data: { status: confirmation.toStatus, ...(confirmation.toStatus === 'attended' && deductionUnits === 0 ? { billingExempt: true } : {}), updatedAtTs: now.value } });
        if (changed.count !== 1) return err(versionConflict());
        const ledger = createLessonLedgerService({ getClient: async () => tx, cipher });
        const entry = await ledger.recordLessonStatusTransition({ teacherId: input.teacherId, lessonId: confirmation.lessonId, fromStatus: confirmation.fromStatus as CorrectableLessonStatus, toStatus: confirmation.toStatus as CorrectableLessonStatus, ...(deductionUnits !== undefined ? { deductionUnits } : {}), reason: decryptFieldValue(cipher, confirmation.reasonCiphertext), statusCorrectionConfirmationId: confirmation.id });
        if (!entry.ok) return entry;
        const confirmed = await tx.lessonStatusCorrectionConfirmation.updateMany({ where: { id: confirmation.id, teacherId: input.teacherId, status: 'pending' }, data: { status: 'confirmed', confirmedAtTs: now.value, updatedAtTs: now.value } });
        if (confirmed.count !== 1) return err(versionConflict());
        const lessonAudit = await createChangelogService(tx, cipher).recordChange({ teacherId: input.teacherId, module: 'lessons', action: 'update', targetType: 'Lesson', targetId: confirmation.lessonId, before: { status: confirmation.fromStatus, billingExempt: lessonRow.billingExempt }, after: { status: confirmation.toStatus, billingExempt: confirmation.toStatus === 'attended' && deductionUnits === 0 ? true : lessonRow.billingExempt, correctionConfirmationId: confirmation.id }, source: 'manual' });
        if (!lessonAudit.ok) return err(internalError('课次更正审计写入失败'));
        const confirmationAudit = await createChangelogService(tx, cipher).recordChange({ teacherId: input.teacherId, module: 'lessons', action: 'update', targetType: 'LessonStatusCorrectionConfirmation', targetId: confirmation.id, before: { status: 'pending' }, after: { status: 'confirmed', deductionUnits, expectedBalanceBefore: confirmation.expectedBalanceBefore, ledgerEntryId: entry.value?.id ?? null }, source: 'manual' });
        if (!confirmationAudit.ok) return err(internalError('课次更正确认审计写入失败'));
        const lesson = await lessons.getOwnedLesson({ teacherId: input.teacherId, lessonId: confirmation.lessonId }); if (!lesson.ok) return lesson;
        const saved = await tx.lessonStatusCorrectionConfirmation.findFirst({ where: { id: confirmation.id, teacherId: input.teacherId }, include: { ledgerEntry: true } });
        if (!saved) return err(internalError('课次更正确认读取失败'));
        const balance = await balanceFor(tx, input.teacherId, confirmation.studentId); return balance.ok ? ok({ confirmation: toConfirmation(saved, cipher), lesson: lesson.value, balance: toBalance(balance.value) }) : balance;
      });
    },
  };
}
