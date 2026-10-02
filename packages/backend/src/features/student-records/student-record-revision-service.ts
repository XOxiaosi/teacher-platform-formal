import { Prisma, type PrismaClient } from '@prisma/client';
import {
  err,
  internalError,
  notFound,
  ok,
  validationError,
  versionConflict,
} from '@teacher-platform/contracts';
import {
  decryptFieldValue,
  decryptJsonFieldValue,
  encryptFieldValue,
  encryptJsonFieldValue,
  type FieldCipher,
} from '../../shared/field-encryption/index.js';
import {
  requireChangelogWrite,
  runWithAutomaticChangelogSuppressed,
  type ChangelogFactory,
} from '../../shared/changelog/index.js';
import type { StudentRecordsService, SupersedeRecordInput, UpdateRecordInput } from './types.js';
import {
  AUDIT_FAILURE_PUBLIC_MESSAGE,
  CATEGORIES,
  CONFIDENCES,
  IMPORTANCES,
  isChangelogWriteFailure,
  parseExpectedVersion,
  toRecordData,
  VISIBILITIES,
  type StudentRecordsResolver,
} from './student-record-service.shared.js';

/** 修订 CAS 冲突哨兵：在事务内抛出以回滚版本与审计写入。 */
class RecordOptimisticConflictError extends Error {
  constructor(readonly recordStillExists: boolean) {
    super('record optimistic concurrency conflict');
  }
}
class RevisionSourceUnavailableError extends Error {}

export function createStudentRecordRevisionService(dependencies: {
  resolve: StudentRecordsResolver;
  cipher: FieldCipher | undefined;
  changelogFactory: ChangelogFactory;
}): Pick<StudentRecordsService, 'updateRecord' | 'supersedeRecord'> {
  const { resolve, cipher, changelogFactory } = dependencies;

  return {
    async updateRecord(input: UpdateRecordInput) {
      const { prisma, trustedClock } = await resolve();
      const expectedVersion = parseExpectedVersion(input.expectedUpdatedAt);
      if (expectedVersion === null) {
        return err(validationError('expectedUpdatedAt 必须是带时区的 RFC3339 时间', 'expectedUpdatedAt'));
      }
      if (input.category !== undefined && (!CATEGORIES.includes(input.category) || input.category === 'parent_communication')) {
        return err(validationError('该记录类别不能通过通用记录编辑器修订', 'category'));
      }
      if (input.summary !== undefined && !input.summary.trim()) {
        return err(validationError('摘要不能为空', 'summary'));
      }
      if (input.importance !== undefined && !IMPORTANCES.includes(input.importance)) {
        return err(validationError('重要性不合法', 'importance'));
      }

      const owner = { id: input.recordId, teacherId: input.teacherId, studentId: input.studentId, redactedAtTs: null };
      const before = await prisma.studentRecord.findFirst({
        where: owner,
        include: { assessment: { select: { id: true } }, communicationDetail: { select: { id: true } } },
      });
      if (!before) return err(notFound('记录不存在'));
      if (before.updatedAtTs.getTime() !== expectedVersion) return err(versionConflict());
      if (before.reviewStatus === 'superseded') return err(validationError('该记录已有新版本，请从当前版本修订'));
      if (before.category === 'parent_communication' || before.communicationDetail) {
        return err(validationError('家长沟通事实请在沟通记录中维护'));
      }
      if (before.assessment) return err(validationError('结构化成绩请使用成绩更正入口'));

      const currentSummary = decryptFieldValue(cipher, before.summary);
      const summary = input.summary?.trim() ?? currentSummary;
      const category = input.category ?? before.category;
      const occurredAt = input.occurredAt ?? before.occurredAtTs;
      const importance = input.importance ?? before.importance;
      const currentStructuredData = decryptJsonFieldValue(cipher, before.structuredData) as Record<string, unknown> | null;
      const structuredData = input.structuredData === undefined ? currentStructuredData : input.structuredData;
      const changed = summary !== currentSummary
        || category !== before.category
        || occurredAt.getTime() !== before.occurredAtTs.getTime()
        || importance !== before.importance
        || JSON.stringify(structuredData) !== JSON.stringify(currentStructuredData);
      if (!changed) return ok(toRecordData(before, cipher));

      const now = await trustedClock.now();
      if (!now.ok) return now;
      if (!(now.value instanceof Date) || Number.isNaN(now.value.getTime())) {
        return err(internalError('TrustedClock返回无效时间'));
      }

      try {
        const next = await runWithAutomaticChangelogSuppressed(() => (prisma as PrismaClient).$transaction(async (tx) => {
          const updatedAtTs = new Date(Math.max(now.value.getTime(), before.updatedAtTs.getTime() + 1));
          const claim = await tx.studentRecord.updateMany({
            where: { ...owner, updatedAtTs: before.updatedAtTs, reviewStatus: before.reviewStatus },
            data: { reviewStatus: 'superseded', updatedAtTs },
          });
          if (claim.count !== 1) {
            const current = await tx.studentRecord.findFirst({ where: owner, select: { id: true } });
            throw new RecordOptimisticConflictError(Boolean(current));
          }

          const replacement = await tx.studentRecord.create({
            data: {
              teacherId: before.teacherId,
              studentId: before.studentId,
              sourceRecordId: before.sourceRecordId,
              category,
              occurredAtTs: occurredAt,
              summary: encryptFieldValue(cipher, summary),
              structuredData: structuredData === null
                ? Prisma.JsonNull
                : encryptJsonFieldValue(cipher, structuredData) as unknown as Prisma.InputJsonValue,
              confidence: before.confidence,
              // A direct teacher edit preserves the explicit review and sharing scope.
              reviewStatus: before.reviewStatus,
              visibility: before.visibility,
              importance,
              supersedesId: before.id,
              createdAtTs: now.value,
              updatedAtTs,
            },
          });

          await requireChangelogWrite(changelogFactory(tx).recordChange({
            teacherId: input.teacherId,
            module: 'student-records',
            action: 'update',
            targetType: 'StudentRecord',
            targetId: before.id,
            before: { category: before.category, reviewStatus: before.reviewStatus, visibility: before.visibility, importance: before.importance },
            after: { category: before.category, reviewStatus: 'superseded', visibility: before.visibility, importance: before.importance },
            source: 'manual',
          }));
          await requireChangelogWrite(changelogFactory(tx).recordChange({
            teacherId: input.teacherId,
            module: 'student-records',
            action: 'create',
            targetType: 'StudentRecord',
            targetId: replacement.id,
            before: null,
            after: { category: replacement.category, reviewStatus: replacement.reviewStatus, visibility: replacement.visibility, importance: replacement.importance, supersedesId: before.id },
            source: 'manual',
          }));
          return replacement;
        }));
        return ok(toRecordData(next, cipher));
      } catch (error) {
        if (error instanceof RecordOptimisticConflictError) {
          return error.recordStillExists ? err(versionConflict()) : err(notFound('记录不存在'));
        }
        if (isChangelogWriteFailure(error)) {
          return err(internalError(AUDIT_FAILURE_PUBLIC_MESSAGE));
        }
        return err(internalError('修订学生记录失败'));
      }
    },

    async supersedeRecord(input: SupersedeRecordInput) {
      const { prisma, trustedClock } = await resolve();
      if (input.replacement.category === 'parent_communication') {
        return err(validationError('家长沟通记录必须使用专用沟通服务', 'category'));
      }
      const old = await prisma.studentRecord.findFirst({
        where: { id: input.recordId, teacherId: input.teacherId, redactedAtTs: null },
      });
      if (!old) return err(notFound('记录不存在'));

      const replacement = input.replacement;
      if (!CATEGORIES.includes(replacement.category)) {
        return err(validationError('记录类别不合法', 'category'));
      }
      if (!replacement.summary || replacement.summary.trim() === '') {
        return err(validationError('摘要不能为空', 'summary'));
      }
      const newStudentId = replacement.studentId ?? old.studentId;
      const student = await prisma.student.findFirst({
        where: { id: newStudentId, teacherId: input.teacherId },
        select: { id: true },
      });
      if (!student) return err(notFound('学生不存在'));

      if (replacement.confidence !== undefined && !CONFIDENCES.includes(replacement.confidence)) {
        return err(validationError('置信度不合法', 'confidence'));
      }
      if (replacement.visibility !== undefined && !VISIBILITIES.includes(replacement.visibility)) {
        return err(validationError('可见性不合法', 'visibility'));
      }
      if (replacement.importance !== undefined && !IMPORTANCES.includes(replacement.importance)) {
        return err(validationError('重要性不合法', 'importance'));
      }
      if (replacement.sourceRecordId) {
        const source = await prisma.studentSourceRecord.findFirst({
          where: { id: replacement.sourceRecordId, teacherId: input.teacherId, captureStatus: { not: 'deleted' } },
        });
        if (!source) return err(notFound('原始证据不存在'));
        if (source.studentId && source.studentId !== newStudentId) {
          return err(validationError('原始证据归属学生不匹配'));
        }
      }

      const now = await trustedClock.now();
      if (!now.ok) return now;
      if (!(now.value instanceof Date) || Number.isNaN(now.value.getTime())) {
        return err(internalError('TrustedClock返回无效时间'));
      }
      const occurredAt = replacement.occurredAt ?? now.value;

      try {
        const newRecord = await runWithAutomaticChangelogSuppressed(() => (prisma as PrismaClient).$transaction(async (tx) => {
          const supersededAt = new Date(Math.max(now.value.getTime(), old.updatedAtTs.getTime() + 1));
          if (replacement.sourceRecordId) {
            const sources = await tx.$queryRaw<Array<{ id: string; studentId: string | null; captureStatus: string }>>`
              SELECT "id", "studentId", "captureStatus" FROM "StudentSourceRecord"
              WHERE "id" = ${replacement.sourceRecordId} AND "teacherId" = ${input.teacherId}
              FOR SHARE
            `;
            const source = sources[0];
            if (!source || source.captureStatus === 'deleted'
              || (source.studentId && source.studentId !== newStudentId)) throw new RevisionSourceUnavailableError();
          }
          const claim = await tx.studentRecord.updateMany({
            where: { id: input.recordId, teacherId: input.teacherId, updatedAtTs: old.updatedAtTs,
              reviewStatus: old.reviewStatus, redactedAtTs: null },
            data: { reviewStatus: 'superseded', updatedAtTs: supersededAt },
          });
          if (claim.count !== 1) throw new RecordOptimisticConflictError(true);
          const created = await tx.studentRecord.create({
            data: {
              teacherId: input.teacherId,
              studentId: newStudentId,
              sourceRecordId: replacement.sourceRecordId ?? null,
              category: replacement.category,
              summary: encryptFieldValue(cipher, replacement.summary),
              occurredAtTs: occurredAt,
              structuredData: replacement.structuredData !== undefined
                ? encryptJsonFieldValue(cipher, replacement.structuredData) as unknown as Prisma.InputJsonValue
                : Prisma.JsonNull,
              confidence: replacement.confidence ?? 'medium',
              reviewStatus: 'candidate',
              visibility: replacement.visibility ?? 'needs_review',
              importance: replacement.importance ?? 'normal',
              supersedesId: old.id,
              createdAtTs: supersededAt,
              updatedAtTs: supersededAt,
            },
          });

          await requireChangelogWrite(changelogFactory(tx).recordChange({
            teacherId: input.teacherId,
            module: 'student-records',
            action: 'update',
            targetType: 'StudentRecord',
            targetId: old.id,
            before: { reviewStatus: old.reviewStatus },
            after: { reviewStatus: 'superseded' },
            source: 'manual',
          }));
          await requireChangelogWrite(changelogFactory(tx).recordChange({
            teacherId: input.teacherId,
            module: 'student-records',
            action: 'create',
            targetType: 'StudentRecord',
            targetId: created.id,
            before: null,
            after: { category: created.category, reviewStatus: created.reviewStatus, supersedesId: old.id },
            source: 'manual',
          }));
          return created;
        }));
        return ok(toRecordData(newRecord, cipher));
      } catch (error) {
        if (error instanceof RecordOptimisticConflictError) return err(versionConflict());
        if (error instanceof RevisionSourceUnavailableError) return err(notFound('原始证据不存在或已删除'));
        if (isChangelogWriteFailure(error)) return err(internalError(AUDIT_FAILURE_PUBLIC_MESSAGE));
        const message = error instanceof Error ? error.message : String(error);
        return err(internalError(`取代学生记录失败：${message}`));
      }
    },
  };
}
