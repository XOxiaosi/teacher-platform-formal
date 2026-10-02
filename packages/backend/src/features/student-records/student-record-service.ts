import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { PrismaClient } from '@prisma/client';
import {
  ok,
  err,
  notFound,
  validationError,
  internalError,
  versionConflict,
} from '@teacher-platform/contracts';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import {
  createFieldCipherFromEnv,
  encryptFieldValue,
  encryptJsonFieldValue,
} from '../../shared/field-encryption/index.js';
import {
  defaultChangelogFactory,
  requireChangelogWrite,
  runWithAutomaticChangelogSuppressed,
} from '../../shared/changelog/index.js';
import { validateStudentRecordReviewTransition } from './state-machine.js';
import type { StudentRecordsService } from './types.js';
import { createStudentRecordRevisionService } from './student-record-revision-service.js';
import { createStudentRecordDeletionService } from './student-record-deletion-service.js';
import {
  AUDIT_FAILURE_PUBLIC_MESSAGE,
  CATEGORIES,
  CONFIDENCES,
  IMPORTANCES,
  isChangelogWriteFailure,
  isStudentRecordsServiceOptions,
  RFC3339_TZ_PATTERN,
  toRecordData,
  VISIBILITIES,
  type RecordPrismaClient,
  type StudentRecordsServiceOptions,
} from './student-record-service.shared.js';

export type { StudentRecordsServiceOptions } from './student-record-service.shared.js';

/** 审核乐观并发冲突哨兵：在事务内抛出以回滚（不写 ChangeLog） */
class ReviewOptimisticConflictError extends Error {
  constructor(readonly recordStillExists: boolean) {
    super('review optimistic concurrency conflict');
  }
}

class SourceUnavailableError extends Error {}

export function createStudentRecordsService(
  prismaOrOptions: RecordPrismaClient | StudentRecordsServiceOptions,
): StudentRecordsService {
  const getClient = isStudentRecordsServiceOptions(prismaOrOptions)
    ? prismaOrOptions.getClient
    : async () => prismaOrOptions;
  const cipher = isStudentRecordsServiceOptions(prismaOrOptions)
    ? (prismaOrOptions.cipher ?? createFieldCipherFromEnv())
    : createFieldCipherFromEnv();
  const changelogFactory = isStudentRecordsServiceOptions(prismaOrOptions)
    ? (prismaOrOptions.changelogFactory ?? defaultChangelogFactory)
    : defaultChangelogFactory;
  const deletionCallbacks = isStudentRecordsServiceOptions(prismaOrOptions)
    ? prismaOrOptions.deletionCallbacks
    : undefined;

  async function resolve(): Promise<{ prisma: RecordPrismaClient; trustedClock: ReturnType<typeof createDatabaseTrustedClock> }> {
    const prisma = await getClient();
    return { prisma, trustedClock: createDatabaseTrustedClock(prisma) };
  }

  const revisionService = createStudentRecordRevisionService({ resolve, cipher, changelogFactory });
  const deletionService = deletionCallbacks
    && typeof deletionCallbacks.redactCommunicationCreateReceipts === 'function'
    && typeof deletionCallbacks.redactCaptureSources === 'function'
    ? createStudentRecordDeletionService({ resolve, cipher, changelogFactory, deletionCallbacks })
    : undefined;

  return {
    async createRecord(input) {
      const { prisma, trustedClock } = await resolve();
      if (!CATEGORIES.includes(input.category)) {
        return err(validationError('记录类别不合法', 'category'));
      }
      if (input.category === 'parent_communication') {
        return err(validationError('家长沟通记录必须使用专用沟通服务', 'category'));
      }
      if (!input.summary || input.summary.trim() === '') {
        return err(validationError('摘要不能为空', 'summary'));
      }
      if (input.originalText !== undefined && !input.originalText.trim()) {
        return err(validationError('教师原话不能为空', 'originalText'));
      }

      const student = await prisma.student.findFirst({
        where: { id: input.studentId, teacherId: input.teacherId },
        select: { id: true },
      });
      if (!student) return err(notFound('学生不存在'));

      if (input.confidence !== undefined && !CONFIDENCES.includes(input.confidence)) {
        return err(validationError('置信度不合法', 'confidence'));
      }
      if (input.visibility !== undefined && !VISIBILITIES.includes(input.visibility)) {
        return err(validationError('可见性不合法', 'visibility'));
      }
      if (input.importance !== undefined && !IMPORTANCES.includes(input.importance)) {
        return err(validationError('重要性不合法', 'importance'));
      }

      if (input.sourceRecordId) {
        const source = await prisma.studentSourceRecord.findFirst({
          where: { id: input.sourceRecordId, teacherId: input.teacherId, captureStatus: { not: 'deleted' } },
        });
        if (!source) return err(notFound('原始证据不存在'));
        if (source.studentId && source.studentId !== input.studentId) {
          return err(validationError('原始证据归属学生不匹配'));
        }
      }

      const now = await trustedClock.now();
      if (!now.ok) return now;
      if (!(now.value instanceof Date) || Number.isNaN(now.value.getTime())) {
        return err(internalError('TrustedClock返回无效时间'));
      }

      const occurredAt = input.occurredAt ?? now.value;
      const source = input.source ?? 'manual';

      try {
        const record = await runWithAutomaticChangelogSuppressed(() => (prisma as PrismaClient).$transaction(async (tx) => {
          let sourceRecordId = input.sourceRecordId ?? null;
          if (sourceRecordId) {
            const lockedSource = await tx.$queryRaw<Array<{ id: string; studentId: string | null; captureStatus: string }>>`
              SELECT "id", "studentId", "captureStatus" FROM "StudentSourceRecord"
              WHERE "id" = ${sourceRecordId} AND "teacherId" = ${input.teacherId}
              FOR SHARE
            `;
            const source = lockedSource[0];
            if (!source || source.captureStatus === 'deleted') throw new SourceUnavailableError();
            if (source.studentId && source.studentId !== input.studentId) {
              throw new SourceUnavailableError();
            }
          }
          if (!sourceRecordId && source === 'manual') {
            const originalText = input.originalText ?? input.summary;
            const sourceRecord = await tx.studentSourceRecord.create({
              data: {
                teacherId: input.teacherId,
                studentId: input.studentId,
                sourceType: 'manual',
                sourceEntityType: null,
                sourceEntityId: null,
                occurredAtTs: occurredAt,
                rawText: encryptFieldValue(cipher, originalText),
                contentHash: createHash('sha256').update(originalText).digest('hex'),
                captureStatus: 'captured',
                createdAtTs: now.value,
                updatedAtTs: now.value,
              },
            });
            sourceRecordId = sourceRecord.id;
          }
          const created = await tx.studentRecord.create({
            data: {
              teacherId: input.teacherId,
              studentId: input.studentId,
              sourceRecordId,
              category: input.category,
              summary: encryptFieldValue(cipher, input.summary),
              occurredAtTs: occurredAt,
              structuredData:
                input.structuredData !== undefined
                  ? (encryptJsonFieldValue(cipher, input.structuredData) as unknown as Prisma.InputJsonValue)
                  : Prisma.JsonNull,
              confidence: input.confidence ?? 'medium',
              reviewStatus: 'candidate',
              visibility: input.visibility ?? 'needs_review',
              importance: input.importance ?? 'normal',
              createdAtTs: now.value,
              updatedAtTs: now.value,
            },
          });
          await requireChangelogWrite(changelogFactory(tx).recordChange({
            teacherId: input.teacherId,
            module: 'student-records',
            action: 'create',
            targetType: 'StudentRecord',
            targetId: created.id,
            before: null,
            after: {
              category: created.category,
              reviewStatus: created.reviewStatus,
              visibility: created.visibility,
              importance: created.importance,
            },
            source,
          }));
          return created;
        }));

        return ok(toRecordData(record, cipher));
      } catch (e) {
        if (e instanceof SourceUnavailableError) return err(notFound('原始证据不存在或已删除'));
        if (isChangelogWriteFailure(e)) {
          return err(internalError(AUDIT_FAILURE_PUBLIC_MESSAGE));
        }
        const message = e instanceof Error ? e.message : String(e);
        return err(internalError(`创建学生记录失败：${message}`));
      }
    },

    async getOwnedRecord(input) {
      const { prisma } = await resolve();
      try {
        const record = await prisma.studentRecord.findFirst({
          where: { id: input.recordId, teacherId: input.teacherId, redactedAtTs: null },
        });
        return record ? ok(toRecordData(record, cipher)) : err(notFound('记录不存在'));
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return err(internalError(`查询学生记录失败：${message}`));
      }
    },

    async listRecordsByStudent(input) {
      const { prisma } = await resolve();
      const page = input.page ?? 1;
      const pageSize = input.pageSize ?? 20;
      if (!Number.isSafeInteger(page) || page < 1) return err(validationError('页码必须是大于等于 1 的整数', 'page'));
      if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) return err(validationError('每页数量必须是 1 至 100 的整数', 'pageSize'));
      const skip = (page - 1) * pageSize;

      const where = { teacherId: input.teacherId, studentId: input.studentId, redactedAtTs: null };
      try {
        const [items, total] = await Promise.all([
          prisma.studentRecord.findMany({
            where,
            orderBy: [{ occurredAtTs: 'desc' }, { id: 'desc' }],
            skip,
            take: pageSize,
          }),
          prisma.studentRecord.count({ where }),
        ]);

        return ok({ items: items.map((item) => toRecordData(item, cipher)), total });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return err(internalError(`查询学生记录列表失败：${message}`));
      }
    },

    async reviewRecord(input) {
      const { prisma, trustedClock } = await resolve();
      if (input.visibility !== undefined && !VISIBILITIES.includes(input.visibility)) {
        return err(validationError('可见性不合法', 'visibility'));
      }

      const owner = {
        id: input.recordId,
        teacherId: input.teacherId,
        studentId: input.studentId,
        redactedAtTs: null,
      };
      const before = await prisma.studentRecord.findFirst({ where: owner });
      if (!before) return err(notFound('记录不存在'));

      const visibilityChange = before.reviewStatus === 'confirmed' && input.reviewStatus === 'confirmed'
        && input.visibility !== undefined && input.visibility !== before.visibility;
      if (visibilityChange && input.expectedUpdatedAt === undefined) {
        return err(validationError('调整分享范围需要当前记录版本', 'expectedUpdatedAt'));
      }
      if (!visibilityChange) {
        const transition = validateStudentRecordReviewTransition(before.reviewStatus, input.reviewStatus);
        if (!transition.ok) return transition;
      }

      if (input.expectedUpdatedAt !== undefined) {
        const trimmed = input.expectedUpdatedAt.trim();
        const parsed = Date.parse(trimmed);
        if (!RFC3339_TZ_PATTERN.test(trimmed) || Number.isNaN(parsed)) {
          return err(
            validationError('expectedUpdatedAt 必须是带时区的 RFC3339 时间', 'expectedUpdatedAt'),
          );
        }
        if (parsed !== before.updatedAtTs.getTime()) {
          return err(versionConflict());
        }
      }

      const now = await trustedClock.now();
      if (!now.ok) return now;
      if (!(now.value instanceof Date) || Number.isNaN(now.value.getTime())) {
        return err(internalError('TrustedClock返回无效时间'));
      }

      const source = input.source ?? 'manual';

      const data: Prisma.StudentRecordUpdateManyMutationInput = {
        reviewStatus: input.reviewStatus,
        // Millisecond timestamps also serve as the public edit version. A same-tick
        // write must advance it so a stale displayed version cannot be reused.
        updatedAtTs: new Date(Math.max(now.value.getTime(), before.updatedAtTs.getTime() + 1)),
      };
      if (input.visibility !== undefined) {
        data.visibility = input.visibility;
      }

      let updated;
      try {
        updated = await runWithAutomaticChangelogSuppressed(() => (prisma as PrismaClient).$transaction(async (tx) => {
          const result = await tx.studentRecord.updateMany({
            where: {
              ...owner,
              updatedAtTs: before.updatedAtTs,
              redactedAtTs: null,
            },
            data,
          });

          if (result.count === 0) {
            const current = await tx.studentRecord.findFirst({
              where: { ...owner, redactedAtTs: null },
              select: { id: true },
            });
            throw new ReviewOptimisticConflictError(Boolean(current));
          }

          const after = await tx.studentRecord.findFirst({ where: owner });
          if (!after) throw new Error('审核后记录不可读取');

          await requireChangelogWrite(changelogFactory(tx).recordChange({
            teacherId: input.teacherId,
            module: 'student-records',
            action: 'update',
            targetType: 'StudentRecord',
            targetId: input.recordId,
            before: { reviewStatus: before.reviewStatus, visibility: before.visibility },
            after: { reviewStatus: after.reviewStatus, visibility: after.visibility },
            source,
          }));
          return after;
        }));
      } catch (e) {
        if (e instanceof ReviewOptimisticConflictError) {
          return e.recordStillExists ? err(versionConflict()) : err(notFound('记录不存在'));
        }
        if (isChangelogWriteFailure(e)) {
          return err(internalError(AUDIT_FAILURE_PUBLIC_MESSAGE));
        }
        throw e;
      }

      return ok(toRecordData(updated, cipher));
    },

    updateRecord(input) {
      return revisionService.updateRecord(input);
    },

    supersedeRecord(input) {
      return revisionService.supersedeRecord(input);
    },

    deleteRecord(input) {
      return deletionService
        ? deletionService.deleteRecord(input)
        : Promise.resolve(err(internalError('正式记录删除服务未完整配置')));
    },
  };
}
