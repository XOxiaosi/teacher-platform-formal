import { Prisma, type PrismaClient } from '@prisma/client';
import { err, internalError, notFound, ok, validationError, versionConflict, type CommonError, type Result } from '@teacher-platform/contracts';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import { createFieldCipherFromEnv, encryptFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { createChangelogService } from '../../shared/changelog/index.js';
import type {
  ConfirmLedgerAdjustmentInput,
  CreateLedgerAdjustmentInput,
  LessonLedgerService,
  RecordPurchaseLedgerInput,
  RecordLessonStatusTransitionInput,
} from './types.js';
import {
  attendanceTransitionPlan,
  calculateBalanceFor,
  clientFor,
  isUnique,
  ledgerAudit,
  preparedAdjustment,
  sameAdjustment,
  toConfirmation,
  toEntry,
  validateAdjustment,
} from './lesson-ledger-internals.js';

type LedgerPrismaClient = PrismaClient | Prisma.TransactionClient;

class LedgerTransactionRollback<T> extends Error {
  constructor(readonly result: Result<T, CommonError>) {
    super('ledger transaction rollback');
  }
}

function isRootPrismaClient(prisma: LedgerPrismaClient): prisma is PrismaClient {
  return '$transaction' in prisma && typeof (prisma as PrismaClient).$transaction === 'function';
}

async function transactLedgerMutation<T>(
  prisma: PrismaClient,
  work: (tx: Prisma.TransactionClient) => Promise<Result<T, CommonError>>,
  failureMessage: string,
): Promise<Result<T, CommonError>> {
  try {
    return await prisma.$transaction(async (tx) => {
      const result = await work(tx);
      if (!result.ok) throw new LedgerTransactionRollback(result);
      return result;
    });
  } catch (caught) {
    if (caught instanceof LedgerTransactionRollback) return (caught as LedgerTransactionRollback<T>).result;
    return err(internalError(failureMessage));
  }
}

export interface LessonLedgerServiceOptions {
  getClient: () => Promise<LedgerPrismaClient>;
  cipher?: FieldCipher;
}

/**
 * Bumps a per-student row inside the caller's transaction before it reads a
 * balance. Concurrent ledger writers then serialize on one row; Serializable
 * transactions that waited on an older revision receive a serialization error
 * instead of validating a stale balance snapshot.
 */
export async function advanceStudentLedgerRevision(
  tx: Prisma.TransactionClient,
  teacherId: string,
  studentId: string,
): Promise<Result<void, CommonError>> {
  const updated = await tx.$executeRaw`
    UPDATE "Student"
    SET "ledgerRevision" = "ledgerRevision" + 1
    WHERE "id" = ${studentId} AND "teacherId" = ${teacherId}
  `;
  return updated === 1 ? ok(undefined) : err(notFound('学生不存在'));
}

function isOptions(value: LedgerPrismaClient | LessonLedgerServiceOptions): value is LessonLedgerServiceOptions {
  return typeof value === 'object' && value !== null && typeof (value as LessonLedgerServiceOptions).getClient === 'function';
}

export function createLessonLedgerService(
  prismaOrOptions: LedgerPrismaClient | LessonLedgerServiceOptions,
): LessonLedgerService {
  const getClient = isOptions(prismaOrOptions) ? prismaOrOptions.getClient : async () => prismaOrOptions;
  const cipher = isOptions(prismaOrOptions) ? (prismaOrOptions.cipher ?? createFieldCipherFromEnv()) : createFieldCipherFromEnv();

  async function client() {
    const prisma = await getClient();
    return { prisma, clock: createDatabaseTrustedClock(prisma) };
  }

  return {
    async recordDebt(input) {
      const { prisma, clock } = await client();
      if (!input.teacherId?.trim() || !input.studentId?.trim()) return err(validationError('需要明确学生和老师身份', 'studentId'));
      if (!Number.isInteger(input.amountCents) || input.amountCents <= 0 || input.amountCents > 2147483647) return err(validationError('欠费金额必须是有效的正整数分', 'amountCents'));
      if (input.occurredAt && (!(input.occurredAt instanceof Date) || Number.isNaN(input.occurredAt.getTime()))) return err(validationError('欠费日期不合法', 'occurredAt'));
      if (input.note !== undefined && typeof input.note !== 'string') return err(validationError('说明不合法', 'note'));
      const student = await prisma.student.findFirst({ where: { id: input.studentId, teacherId: input.teacherId }, select: { id: true } });
      if (!student) return err(notFound('学生不存在'));
      const now = await clock.now();
      if (!now.ok) return now;
      try {
        const row = await prisma.lessonLedgerEntry.create({ data: { teacherId: input.teacherId, studentId: input.studentId,
          entryType: 'debt', lessonDelta: 0, amountCents: input.amountCents, occurredAtTs: input.occurredAt ?? now.value,
          reasonCiphertext: input.note ? encryptFieldValue(cipher, input.note) : null, createdAtTs: now.value } });
        return ok(toEntry(row, cipher));
      } catch { return err(internalError('欠费记录未保存')); }
    },
    async listEntries(input: { teacherId: string; studentId?: string; from?: Date; to?: Date }) {
      const { prisma } = await client();
      if (input.studentId) {
        const student = await prisma.student.findFirst({
          where: { id: input.studentId, teacherId: input.teacherId },
          select: { id: true },
        });
        if (!student) return err(notFound('学生不存在'));
      }
      const rows = await prisma.lessonLedgerEntry.findMany({
        where: { teacherId: input.teacherId, ...(input.studentId ? { studentId: input.studentId } : {}), ...(input.from || input.to ? { createdAtTs: { ...(input.from ? { gte: input.from } : {}), ...(input.to ? { lte: input.to } : {}) } } : {}) },
        orderBy: { createdAtTs: 'desc' },
      });
      return ok(rows.map((row) => toEntry(row, cipher)));
    },
    async recordPurchase(input: RecordPurchaseLedgerInput) {
      const { prisma, clock } = await client();
      if (isRootPrismaClient(prisma)) {
        return transactLedgerMutation(
          prisma,
          (tx) => createLessonLedgerService({ getClient: async () => tx, cipher }).recordPurchase(input),
          '购课流水写入失败',
        );
      }
      const revision = await advanceStudentLedgerRevision(prisma as Prisma.TransactionClient, input.teacherId, input.studentId);
      if (!revision.ok) return revision;
      const payment = await prisma.payment.findFirst({
        where: { id: input.paymentId, teacherId: input.teacherId, studentId: input.studentId },
        select: { id: true, lessonCount: true, amount: true },
      });
      if (!payment) return err(notFound('缴费记录不存在'));
      if (payment.lessonCount !== input.lessonCount || payment.amount !== input.amount) return err(versionConflict());
      const now = await clock.now();
      if (!now.ok || !(now.value instanceof Date) || Number.isNaN(now.value?.getTime())) {
        return now.ok ? err(internalError('TrustedClock返回无效时间')) : now;
      }
      try {
        const entry = await prisma.lessonLedgerEntry.create({
          data: { teacherId: input.teacherId, studentId: input.studentId, entryType: 'purchase', lessonDelta: input.lessonCount, amount: input.amount, paymentId: input.paymentId, createdAtTs: now.value },
        });
        const audit = await createChangelogService(prisma, cipher).recordChange({
          teacherId: input.teacherId, module: 'payments', action: 'create', targetType: 'LessonLedgerEntry', targetId: entry.id,
          before: null, after: ledgerAudit(entry), source: 'manual',
        });
        if (!audit.ok) return err(internalError('课时账本审计写入失败'));
        return ok(toEntry(entry, cipher));
      } catch (caught) {
        if (isUnique(caught)) {
          const replay = await prisma.lessonLedgerEntry.findFirst({ where: { paymentId: input.paymentId, teacherId: input.teacherId } });
          if (replay) return ok(toEntry(replay, cipher));
          return err(versionConflict());
        }
        return err(internalError('购课流水写入失败'));
      }
    },

    async recordAttendanceDeduction({ teacherId, lessonId }) {
      const { prisma, clock } = await client();
      if (isRootPrismaClient(prisma)) {
        return transactLedgerMutation(prisma, async (tx) => {
          const lesson = await tx.lesson.findFirst({
            where: { id: lessonId, teacherId },
            select: { id: true, studentId: true, status: true, billingExempt: true },
          });
          if (!lesson) return err(notFound('课次不存在'));
          if (lesson.status === 'attended' && !lesson.billingExempt) {
            const revision = await advanceStudentLedgerRevision(tx, teacherId, lesson.studentId);
            if (!revision.ok) return revision;
          }
          return createLessonLedgerService({ getClient: async () => tx, cipher }).recordAttendanceDeduction({ teacherId, lessonId });
        }, '课时扣减写入失败');
      }
      const lesson = await prisma.lesson.findFirst({
        where: { id: lessonId, teacherId },
        select: { id: true, studentId: true, status: true, billingExempt: true },
      });
      if (!lesson) return err(notFound('课次不存在'));
      // 缺席不扣课；其他非出勤状态也不能从这里产生扣课流水。
      if (lesson.status !== 'attended' || lesson.billingExempt) return ok(null);
      // Schedule completion only needs one initial deduction. Later status
      // corrections use recordLessonStatusTransition and may legitimately add
      // further entries for the same lesson.
      const existing = await prisma.lessonLedgerEntry.findFirst({
        where: { teacherId, lessonId, entryType: 'attendance_deduction' },
        orderBy: { createdAtTs: 'desc' },
      });
      if (existing) return ok(toEntry(existing, cipher));
      const now = await clock.now();
      if (!now.ok || !(now.value instanceof Date) || Number.isNaN(now.value?.getTime())) {
        return now.ok ? err(internalError('TrustedClock返回无效时间')) : now;
      }
      try {
        const entry = await prisma.lessonLedgerEntry.create({
          data: { teacherId, studentId: lesson.studentId, entryType: 'attendance_deduction', lessonDelta: -1, lessonId, createdAtTs: now.value },
        });
        const audit = await createChangelogService(prisma, cipher).recordChange({
          teacherId, module: 'payments', action: 'create', targetType: 'LessonLedgerEntry', targetId: entry.id,
          before: null, after: ledgerAudit(entry), source: 'system',
        });
        if (!audit.ok) return err(internalError('课时账本审计写入失败'));
        return ok(toEntry(entry, cipher));
      } catch (caught) {
        if (isUnique(caught)) {
          const replay = await prisma.lessonLedgerEntry.findFirst({ where: { lessonId, teacherId, entryType: 'attendance_deduction' } });
          if (replay) return ok(toEntry(replay, cipher));
          return err(versionConflict());
        }
        return err(internalError('课时扣减写入失败'));
      }
    },

    async recordConfirmedCompletionDeduction({ teacherId, lessonId, deductionUnits }) {
      if (!Number.isSafeInteger(deductionUnits) || deductionUnits < 1 || deductionUnits > 2_147_483_647) {
        return err(validationError('本次扣课量必须是正整数', 'deductionUnits'));
      }
      const { prisma, clock } = await client();
      if (isRootPrismaClient(prisma)) {
        return transactLedgerMutation(prisma, async (tx) => {
          const lesson = await tx.lesson.findFirst({
            where: { id: lessonId, teacherId },
            select: { studentId: true, status: true, billingExempt: true },
          });
          if (!lesson) return err(notFound('课次不存在'));
          if (lesson.status === 'attended' && !lesson.billingExempt) {
            const revision = await advanceStudentLedgerRevision(tx, teacherId, lesson.studentId);
            if (!revision.ok) return revision;
          }
          return createLessonLedgerService({ getClient: async () => tx, cipher })
            .recordConfirmedCompletionDeduction({ teacherId, lessonId, deductionUnits });
        }, '课时扣减写入失败');
      }
      const lesson = await prisma.lesson.findFirst({
        where: { id: lessonId, teacherId },
        select: { id: true, studentId: true, status: true, billingExempt: true },
      });
      if (!lesson) return err(notFound('课次不存在'));
      if (lesson.status !== 'attended' || lesson.billingExempt) {
        return err(validationError('仅已确认出勤且需要扣课的课次可以写入扣课流水', 'lessonId'));
      }
      const existing = await prisma.lessonLedgerEntry.aggregate({
        where: { teacherId, lessonId, entryType: { in: ['attendance_deduction', 'attendance_reversal'] } },
        _sum: { lessonDelta: true },
      });
      if ((existing._sum.lessonDelta ?? 0) !== 0) return err(versionConflict());
      const now = await clock.now();
      if (!now.ok || !(now.value instanceof Date) || Number.isNaN(now.value.getTime())) {
        return now.ok ? err(internalError('TrustedClock返回无效时间')) : now;
      }
      try {
        const entry = await prisma.lessonLedgerEntry.create({
          data: {
            teacherId,
            studentId: lesson.studentId,
            entryType: 'attendance_deduction',
            lessonDelta: -deductionUnits,
            lessonId,
            reasonCiphertext: encryptFieldValue(cipher, `教师确认本次扣课 ${deductionUnits} 次`),
            createdAtTs: now.value,
          },
        });
        const audit = await createChangelogService(prisma, cipher).recordChange({
          teacherId, module: 'payments', action: 'create', targetType: 'LessonLedgerEntry', targetId: entry.id,
          before: null, after: ledgerAudit(entry), source: 'manual',
        });
        if (!audit.ok) return err(internalError('课时账本审计写入失败'));
        return ok(toEntry(entry, cipher));
      } catch (caught) {
        if (isUnique(caught)) return err(versionConflict());
        return err(internalError('课时扣减写入失败'));
      }
    },

    async recordLessonStatusTransition(input: RecordLessonStatusTransitionInput) {
      const { prisma, clock } = await client();
      if (isRootPrismaClient(prisma)) return err(validationError('课次状态流水必须与状态更正放在同一事务中', 'lessonId'));
      // The caller changes status with a compare-and-set in the same
      // transaction. Checking its new state here prevents this helper being
      // used as a free-standing ledger writer.
      const lesson = await prisma.lesson.findFirst({
        where: { id: input.lessonId, teacherId: input.teacherId, status: input.toStatus },
        select: { id: true, studentId: true, billingExempt: true },
      });
      if (!lesson) return err(notFound('课次不存在'));
      if (lesson.billingExempt) return ok(null);
      const plan = attendanceTransitionPlan(input);
      if (!plan.ok) return plan;
      // Older lessons can predate T-017 and are counted by the compatibility
      // projection. They have no deduction entry to reverse, so changing one
      // to absent must not invent a positive ledger balance.
      let transition = plan.value;
      if (plan.value.entryType === 'attendance_reversal') {
        const priorDelta = await prisma.lessonLedgerEntry.aggregate({
          where: {
            teacherId: input.teacherId,
            lessonId: lesson.id,
            entryType: { in: ['attendance_deduction', 'attendance_reversal'] },
          },
          _sum: { lessonDelta: true },
        });
        if ((priorDelta._sum.lessonDelta ?? 0) >= 0) return ok(null);
        const reversalUnits = -(priorDelta._sum.lessonDelta ?? 0);
        if (!Number.isSafeInteger(reversalUnits) || reversalUnits > 2_147_483_647) {
          return err(validationError('原扣课记录超出可回退范围，请人工核对课时账本', 'lessonId'));
        }
        transition = { ...plan.value, lessonDelta: reversalUnits, reason: `课次状态由完成改为缺席，回退 ${reversalUnits} 课时` };
      }
      const now = await clock.now();
      if (!now.ok || !(now.value instanceof Date) || Number.isNaN(now.value.getTime())) {
        return now.ok ? err(internalError('TrustedClock返回无效时间')) : now;
      }
      try {
        const entry = await prisma.lessonLedgerEntry.create({
          data: {
            teacherId: input.teacherId,
            studentId: lesson.studentId,
            entryType: transition.entryType,
            lessonDelta: transition.lessonDelta,
            lessonId: lesson.id,
            reasonCiphertext: encryptFieldValue(cipher, input.reason ?? transition.reason),
            statusCorrectionConfirmationId: input.statusCorrectionConfirmationId ?? null,
            createdAtTs: now.value,
          },
        });
        const audit = await createChangelogService(prisma, cipher).recordChange({
          teacherId: input.teacherId, module: 'payments', action: 'create', targetType: 'LessonLedgerEntry', targetId: entry.id,
          before: null, after: ledgerAudit(entry), source: 'system',
        });
        if (!audit.ok) return err(internalError('课时账本审计写入失败'));
        return ok(toEntry(entry, cipher));
      } catch (caught) {
        return err(internalError(`课次状态账本写入失败：${caught instanceof Error ? caught.message : String(caught)}`));
      }
    },

    async prepareAdjustment(input: CreateLedgerAdjustmentInput) {
      const validity = validateAdjustment(input);
      if (!validity.ok) return validity;
      const { prisma } = await client();
      try {
        return await transactLedger(prisma, async (tx) => {
          const student = await tx.student.findFirst({ where: { id: input.studentId, teacherId: input.teacherId }, select: { id: true } });
          if (!student) return err(notFound('学生不存在'));
          const existing = await tx.lessonLedgerAdjustmentConfirmation.findFirst({
            where: { teacherId: input.teacherId, clientRequestId: input.clientRequestId }, include: { ledgerEntry: true },
          });
          if (existing) {
            if (!sameAdjustment(existing, input, cipher)) return err(versionConflict());
            const balanceBefore = await calculateBalanceFor(tx, input.teacherId, input.studentId);
            return ok(preparedAdjustment(existing, balanceBefore, cipher));
          }
          const { clock } = await clientFor(tx);
          const now = await clock.now();
          if (!now.ok || !(now.value instanceof Date) || Number.isNaN(now.value?.getTime())) {
            return now.ok ? err(internalError('TrustedClock返回无效时间')) : now;
          }
          const created = await tx.lessonLedgerAdjustmentConfirmation.create({
            data: {
              teacherId: input.teacherId, studentId: input.studentId, entryType: input.entryType,
              lessonDelta: input.lessonDelta, reasonCiphertext: encryptFieldValue(cipher, input.reason),
              clientRequestId: input.clientRequestId, createdAtTs: now.value, updatedAtTs: now.value,
            }, include: { ledgerEntry: true },
          });
          const audit = await createChangelogService(tx, cipher).recordChange({
            teacherId: input.teacherId, module: 'payments', action: 'create', targetType: 'LessonLedgerAdjustmentConfirmation', targetId: created.id,
            before: null, after: { studentId: input.studentId, entryType: input.entryType, lessonDelta: input.lessonDelta, status: 'pending' }, source: 'manual',
          });
          if (!audit.ok) return err(internalError('课时调整审计写入失败'));
          const balanceBefore = await calculateBalanceFor(tx, input.teacherId, input.studentId);
          return ok(preparedAdjustment(created, balanceBefore, cipher));
        });
      } catch (caught) {
        if (caught instanceof LedgerTransactionRollback) throw caught;
        if (isUnique(caught)) {
          const replay = await prisma.lessonLedgerAdjustmentConfirmation.findFirst({
            where: { teacherId: input.teacherId, clientRequestId: input.clientRequestId },
            include: { ledgerEntry: true },
          });
          if (replay) {
            if (!sameAdjustment(replay, input, cipher)) return err(versionConflict());
            const balanceBefore = await calculateBalanceFor(prisma, input.teacherId, input.studentId);
            return ok(preparedAdjustment(replay, balanceBefore, cipher));
          }
          return err(versionConflict());
        }
        return err(internalError('课时调整确认创建失败'));
      }
    },

    async confirmAdjustment({ teacherId, confirmationId }: ConfirmLedgerAdjustmentInput) {
      const { prisma } = await client();
      const invoke = async (tx: LedgerPrismaClient) => {
        const confirmation = await tx.lessonLedgerAdjustmentConfirmation.findFirst({
          where: { id: confirmationId, teacherId }, include: { ledgerEntry: true },
        });
        if (!confirmation) return err(notFound('课时调整确认不存在'));
        if (confirmation.status === 'confirmed' && confirmation.ledgerEntry) {
          const balance = await calculateBalanceFor(tx, teacherId, confirmation.studentId);
          return ok({ confirmation: toConfirmation(confirmation, cipher), balance });
        }
        if (confirmation.status !== 'pending') return err(validationError('该课时调整不能确认', 'confirmationId'));
        const revision = await advanceStudentLedgerRevision(tx as Prisma.TransactionClient, teacherId, confirmation.studentId);
        if (!revision.ok) return revision;
        const { clock } = await clientFor(tx);
        const now = await clock.now();
        if (!now.ok || !(now.value instanceof Date) || Number.isNaN(now.value?.getTime())) {
          return now.ok ? err(internalError('TrustedClock返回无效时间')) : now;
        }
        const entry = await tx.lessonLedgerEntry.create({
          data: {
            teacherId, studentId: confirmation.studentId, entryType: confirmation.entryType, lessonDelta: confirmation.lessonDelta,
            reasonCiphertext: confirmation.reasonCiphertext, adjustmentConfirmationId: confirmation.id, createdAtTs: now.value,
          },
        });
        const updated = await tx.lessonLedgerAdjustmentConfirmation.updateMany({
          where: { id: confirmation.id, teacherId, status: 'pending' }, data: { status: 'confirmed', confirmedAtTs: now.value, updatedAtTs: now.value },
        });
        if (updated.count !== 1) return err(versionConflict());
        const audit = await createChangelogService(tx, cipher).recordChange({
          teacherId, module: 'payments', action: 'create', targetType: 'LessonLedgerEntry', targetId: entry.id,
          before: null, after: ledgerAudit(entry), source: 'manual',
        });
        if (!audit.ok) return err(internalError('课时账本审计写入失败'));
        const confirmed = await tx.lessonLedgerAdjustmentConfirmation.findFirst({ where: { id: confirmation.id, teacherId }, include: { ledgerEntry: true } });
        if (!confirmed) return err(internalError('课时调整确认读取失败'));
        const balance = await calculateBalanceFor(tx, teacherId, confirmation.studentId);
        return ok({ confirmation: toConfirmation(confirmed, cipher), balance });
      };
      try {
        return await transactLedger(prisma, invoke);
      } catch (caught) {
        if (caught instanceof LedgerTransactionRollback) throw caught;
        if (isUnique(caught)) {
          const replay = await prisma.lessonLedgerAdjustmentConfirmation.findFirst({ where: { id: confirmationId, teacherId }, include: { ledgerEntry: true } });
          if (replay?.status === 'confirmed' && replay.ledgerEntry) {
            const balance = await calculateBalanceFor(prisma, teacherId, replay.studentId);
            return ok({ confirmation: toConfirmation(replay, cipher), balance });
          }
          return err(versionConflict());
        }
        return err(internalError('课时调整确认失败'));
      }
    },

    async calculateBalance({ teacherId, studentId }) {
      const { prisma } = await client();
      const student = await prisma.student.findFirst({ where: { id: studentId, teacherId }, select: { id: true } });
      if (!student) return err(notFound('学生不存在'));
      return ok(await calculateBalanceFor(prisma, teacherId, studentId));
    },
  };
}

/**
 * A service can be injected with an outer TransactionClient. In that case a
 * failed Result must stay an exception so the caller cannot commit partial
 * adjustment/audit writes. A root PrismaClient may safely translate it back
 * to the public Result after its own transaction has rolled back.
 */
async function transactLedger<T>(
  prisma: LedgerPrismaClient,
  work: (tx: LedgerPrismaClient) => Promise<Result<T, CommonError>>,
): Promise<Result<T, CommonError>> {
  const opensTransaction = '$transaction' in prisma && typeof (prisma as PrismaClient).$transaction === 'function';
  const execute = async (tx: LedgerPrismaClient) => {
    const result = await work(tx);
    if (!result.ok) throw new LedgerTransactionRollback(result);
    return result;
  };
  try {
    if (opensTransaction) return await (prisma as PrismaClient).$transaction(execute);
    return await execute(prisma);
  } catch (caught) {
    if (caught instanceof LedgerTransactionRollback) {
      if (!opensTransaction) throw caught;
      return caught.result;
    }
    throw caught;
  }
}
