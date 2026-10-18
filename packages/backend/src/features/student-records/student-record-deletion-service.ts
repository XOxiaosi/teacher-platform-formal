import { Prisma, type PrismaClient } from '@prisma/client';
import { err, internalError, notFound, ok, validationError, versionConflict } from '@teacher-platform/contracts';
import {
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
import type { StudentRecordsService, DeleteRecordInput, DeleteRecordData } from './types.js';
import {
  AUDIT_FAILURE_PUBLIC_MESSAGE,
  isChangelogWriteFailure,
  parseExpectedVersion,
  type StudentRecordsResolver,
} from './student-record-service.shared.js';
import type { StudentRecordDeletionCallbacks } from './student-record-service.shared.js';

interface RecordRow {
  id: string;
  teacherId: string;
  studentId: string;
  sourceRecordId: string | null;
  updatedAtTs: Date;
  redactedAtTs: Date | null;
}

interface DetailRow { id: string; studentRecordId: string }
interface SourceReferenceRow { id: string; sourceEntityType: string | null; sourceEntityId: string | null }
interface DraftTaskRow {
  id: string;
  requestCiphertext: string;
  generationCiphertext: string | null;
  savedFeedbackId: string | null;
  resultFeedbackId: string | null;
  version: number;
}
interface DraftAttemptRow { id: string; resultCiphertext: string | null }

const RECEIPT_KEY_MAX = 128;
const SERIALIZABLE_DELETE_ATTEMPTS = 4;
const REDACTED_SUMMARY = '[已移除]';
const DRAFT_INVALIDATED_MESSAGE = '所选教学记录已删除，此反馈草稿已失效。请重新整理依据后生成。';

function refersToAnyRecord(value: unknown, recordIds: ReadonlySet<string>): boolean {
  if (!value || typeof value !== 'object') return false;
  const object = value as Record<string, unknown>;
  const listed = object.recordIds;
  if (Array.isArray(listed) && listed.some((id) => typeof id === 'string' && recordIds.has(id))) return true;
  const evidence = object.evidence;
  if (Array.isArray(evidence) && evidence.some((item) => item && typeof item === 'object'
    && typeof (item as Record<string, unknown>).id === 'string'
    && recordIds.has((item as Record<string, unknown>).id as string))) return true;
  return refersToAnyRecord(object.initialEvidence, recordIds)
    || refersToAnyRecord(object.generation, recordIds);
}

export function createStudentRecordDeletionService(dependencies: {
  resolve: StudentRecordsResolver;
  cipher: FieldCipher | undefined;
  changelogFactory: ChangelogFactory;
  deletionCallbacks: StudentRecordDeletionCallbacks;
}): Pick<StudentRecordsService, 'deleteRecord'> {
  const { resolve, cipher, changelogFactory, deletionCallbacks } = dependencies;

  async function lineageIds(tx: Prisma.TransactionClient, teacherId: string, recordId: string): Promise<string[]> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      WITH RECURSIVE ancestors("id", "supersedesId") AS (
        SELECT "id", "supersedesId" FROM "StudentRecord"
        WHERE "id" = ${recordId} AND "teacherId" = ${teacherId}
        UNION
        SELECT parent."id", parent."supersedesId"
        FROM "StudentRecord" parent
        JOIN ancestors child ON parent."id" = child."supersedesId"
        WHERE parent."teacherId" = ${teacherId}
      ), lineage("id") AS (
        SELECT "id" FROM ancestors
        UNION
        SELECT child."id"
        FROM "StudentRecord" child
        JOIN lineage parent ON child."supersedesId" = parent."id"
        WHERE child."teacherId" = ${teacherId}
      )
      SELECT DISTINCT "id" FROM lineage ORDER BY "id"
    `);
    return rows.map((row) => row.id);
  }

  async function lockLineage(tx: Prisma.TransactionClient, teacherId: string, recordId: string): Promise<RecordRow[]> {
    let lockedIds = new Set<string>();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const currentIds = await lineageIds(tx, teacherId, recordId);
      const requestedIds = [...new Set([...lockedIds, ...currentIds])].sort();
      const rows = requestedIds.length === 0 ? [] : await tx.$queryRaw<RecordRow[]>(Prisma.sql`
        SELECT "id", "teacherId", "studentId", "sourceRecordId", "updatedAtTs", "redactedAtTs"
        FROM "StudentRecord"
        WHERE "teacherId" = ${teacherId} AND "id" IN (${Prisma.join(requestedIds)})
        ORDER BY "id" FOR UPDATE
      `);
      lockedIds = new Set(rows.map((row) => row.id));
      const afterLockIds = await lineageIds(tx, teacherId, recordId);
      if (afterLockIds.length === lockedIds.size && afterLockIds.every((id) => lockedIds.has(id))) {
        return rows;
      }
    }
    throw new Error('StudentRecord revision chain changed repeatedly during deletion');
  }

  async function invalidateRelatedDraftTasks(
    tx: Prisma.TransactionClient,
    teacherId: string,
    studentIds: string[],
    recordIds: string[],
    at: Date,
  ): Promise<void> {
    const ids = new Set(recordIds);
    if (ids.size === 0 || studentIds.length === 0) return;
    const tasks = await tx.feedbackDraftTask.findMany({
      where: { teacherId, studentId: { in: studentIds } },
      select: { id: true, requestCiphertext: true, generationCiphertext: true, savedFeedbackId: true, resultFeedbackId: true, version: true },
      orderBy: { id: 'asc' },
    }) as DraftTaskRow[];
    for (const task of tasks) {
      const request = decryptJsonFieldValue(cipher, task.requestCiphertext);
      const generation = decryptJsonFieldValue(cipher, task.generationCiphertext);
      const attempts = await tx.feedbackDraftAttempt.findMany({
        where: { taskId: task.id }, select: { id: true, resultCiphertext: true }, orderBy: { id: 'asc' },
      }) as DraftAttemptRow[];
      const attemptUsesDeletedEvidence = attempts.some((attempt) => refersToAnyRecord(
        decryptJsonFieldValue(cipher, attempt.resultCiphertext), ids,
      ));
      if (!refersToAnyRecord(request, ids) && !refersToAnyRecord(generation, ids) && !attemptUsesDeletedEvidence) continue;
      const finalSaved = Boolean(task.savedFeedbackId || task.resultFeedbackId);

      const changed = await tx.feedbackDraftTask.updateMany({
        where: { id: task.id, teacherId, version: task.version, savedFeedbackId: task.savedFeedbackId, resultFeedbackId: task.resultFeedbackId },
        data: {
          // A saved report remains in ParentFeedback with its original evidence snapshot.
          // The task is only a duplicate of its private generation material, so scrub
          // that copy while keeping the saved linkage and status intact.
          status: finalSaved ? 'saved' : 'evidence_changed', retryable: false,
          version: { increment: 1 }, updatedAtTs: at,
          requestCiphertext: encryptJsonFieldValue(cipher, { invalidated: true, reason: 'evidence_deleted' }),
          draftCiphertext: null, generationCiphertext: null,
          errorCiphertext: finalSaved ? null : encryptJsonFieldValue(cipher, { message: DRAFT_INVALIDATED_MESSAGE, code: 'EVIDENCE_CHANGED' }),
        },
      });
      if (changed.count !== 1) throw new Error('FeedbackDraftTask changed while deleting its evidence');
      await tx.feedbackDraftAttempt.updateMany({
        where: { taskId: task.id },
        data: { status: 'evidence_changed', resultCiphertext: null, errorCiphertext: null, updatedAtTs: at },
      });
    }
  }

  return {
    async deleteRecord(input: DeleteRecordInput) {
      const expectedVersion = parseExpectedVersion(input.expectedUpdatedAt);
      if (expectedVersion === null) {
        return err(validationError('expectedUpdatedAt 必须是带时区的 RFC3339 时间', 'expectedUpdatedAt'));
      }
      const idempotencyKey = input.idempotencyKey.trim();
      if (!idempotencyKey || idempotencyKey.length > RECEIPT_KEY_MAX || /[\u0000-\u001f\u007f]/u.test(idempotencyKey)) {
        return err(validationError('idempotencyKey 必须是 1 至 128 个可见字符', 'idempotencyKey'));
      }

      const { prisma, trustedClock } = await resolve();
      try {
        const runDeleteAttempt = () => runWithAutomaticChangelogSuppressed(() => (prisma as PrismaClient).$transaction(async (tx) => {
          const existingReceipt = await tx.studentRecordDeletionReceipt.findUnique({
            where: { teacherId_idempotencyKey: { teacherId: input.teacherId, idempotencyKey } },
          });
          if (existingReceipt) {
            if (existingReceipt.recordId !== input.recordId || existingReceipt.studentId !== input.studentId) {
              return err(validationError('该请求编号已用于删除另一条记录', 'idempotencyKey'));
            }
            const ids = await lineageIds(tx, input.teacherId, input.recordId);
            return ok({ recordId: input.recordId, studentId: input.studentId, redactedAt: existingReceipt.redactedAtTs.toISOString(),
              redactedRecordIds: ids, replayed: true } satisfies DeleteRecordData);
          }

          const student = await tx.student.findFirst({
            where: { id: input.studentId, teacherId: input.teacherId }, select: { id: true },
          });
          if (!student) return err(notFound('学生不存在'));

          const targetRows = await tx.$queryRaw<RecordRow[]>(Prisma.sql`
            SELECT "id", "teacherId", "studentId", "sourceRecordId", "updatedAtTs", "redactedAtTs"
            FROM "StudentRecord"
            WHERE "id" = ${input.recordId} AND "teacherId" = ${input.teacherId} AND "studentId" = ${input.studentId}
            FOR UPDATE
          `);
          const target = targetRows[0];
          if (!target || target.redactedAtTs) return err(notFound('正式记录不存在'));
          if (target.updatedAtTs.getTime() !== expectedVersion) return err(versionConflict());

          const locked = await lockLineage(tx, input.teacherId, input.recordId);
          if (!locked.length || locked.some((row) => row.redactedAtTs)) return err(notFound('正式记录不存在'));
          const recordIds = locked.map((row) => row.id).sort();
          const sourceIds = [...new Set(locked.flatMap((row) => row.sourceRecordId ? [row.sourceRecordId] : []))].sort();
          const studentIds = [...new Set(locked.map((row) => row.studentId))].sort();
          const recordLinks = { teacherId: input.teacherId, studentRecordId: { in: recordIds } };
          const [assessmentRows, communicationRows] = await Promise.all([
            tx.assessmentDetail.findMany({ where: recordLinks, select: { id: true, studentRecordId: true } }),
            tx.communicationDetail.findMany({ where: recordLinks, select: { id: true, studentRecordId: true } }),
          ]) as [DetailRow[], DetailRow[]];

          const now = await trustedClock.now();
          if (!now.ok) return err(now.error);
          if (!(now.value instanceof Date) || Number.isNaN(now.value.getTime())) {
            return err(internalError('TrustedClock 返回无效时间'));
          }
          const redactedAt = new Date(Math.max(now.value.getTime(), target.updatedAtTs.getTime() + 1));

          if (sourceIds.length > 0) {
            await tx.$queryRaw(Prisma.sql`
              SELECT "id" FROM "StudentSourceRecord"
              WHERE "teacherId" = ${input.teacherId} AND "id" IN (${Prisma.join(sourceIds)})
              ORDER BY "id" FOR UPDATE
            `);
          }
          const changed = await tx.studentRecord.updateMany({
            where: { id: { in: recordIds }, teacherId: input.teacherId },
            data: {
              summary: encryptFieldValue(cipher, REDACTED_SUMMARY), structuredData: Prisma.DbNull,
              reviewStatus: 'rejected', visibility: 'internal_only', redactedAtTs: redactedAt, updatedAtTs: redactedAt,
            },
          });
          if (changed.count !== recordIds.length) throw new Error('StudentRecord lineage changed while deleting');

          await tx.assessmentDetail.deleteMany({ where: recordLinks });
          await tx.communicationDetail.deleteMany({ where: recordLinks });
          const sourceReferences = sourceIds.length === 0 ? [] : await tx.studentSourceRecord.findMany({
            where: { id: { in: sourceIds }, teacherId: input.teacherId },
            select: { id: true, sourceEntityType: true, sourceEntityId: true },
          }) as SourceReferenceRow[];
          const captureRedaction = await deletionCallbacks.redactCaptureSources(tx, input.teacherId, sourceReferences, redactedAt);
          const sourceRows = sourceIds.length === 0 ? [] : await tx.studentSourceRecord.findMany({
            where: {
              id: { in: sourceIds }, teacherId: input.teacherId,
              records: { none: { redactedAtTs: null } },
            },
            select: { id: true },
          });
          if (sourceRows.length > 0) await tx.studentSourceRecord.updateMany({
            where: { id: { in: sourceRows.map((source) => source.id) }, teacherId: input.teacherId },
            data: { rawText: null, contentHash: null, captureStatus: 'deleted', updatedAtTs: redactedAt },
          });

          await invalidateRelatedDraftTasks(tx, input.teacherId, studentIds, recordIds, redactedAt);
          await deletionCallbacks.redactCommunicationCreateReceipts(tx, input.teacherId, new Set(recordIds), cipher);
          await deletionCallbacks.redactDeferredIntentReceipts?.(tx, input.teacherId, new Set(recordIds), cipher, redactedAt);

          const auditTargets = [
            { targetType: 'StudentRecord', targetId: { in: recordIds } },
            ...(assessmentRows.length ? [{ targetType: 'AssessmentDetail', targetId: { in: assessmentRows.map((row) => row.id) } }] : []),
            ...(communicationRows.length ? [{ targetType: 'CommunicationDetail', targetId: { in: communicationRows.map((row) => row.id) } }] : []),
            ...(sourceRows.length ? [{ targetType: 'StudentSourceRecord', targetId: { in: sourceRows.map((source) => source.id) } }] : []),
            ...(captureRedaction.eventIds.length ? [{ targetType: 'CaptureEvent', targetId: { in: captureRedaction.eventIds } }] : []),
            ...(captureRedaction.candidateIds.length ? [{ targetType: 'CaptureCandidate', targetId: { in: captureRedaction.candidateIds } }] : []),
          ];
          await tx.changeLog.updateMany({
            where: { teacherId: input.teacherId, OR: auditTargets },
            data: { before: Prisma.DbNull, after: Prisma.DbNull, diff: Prisma.DbNull },
          });

          const createdReceipt = await tx.studentRecordDeletionReceipt.create({
            data: { teacherId: input.teacherId, studentId: input.studentId, recordId: input.recordId,
              idempotencyKey, expectedUpdatedAtTs: target.updatedAtTs, redactedAtTs: redactedAt, createdAtTs: redactedAt },
          });
          await requireChangelogWrite(changelogFactory(tx).recordChange({
            teacherId: input.teacherId, module: 'student-records', action: 'delete',
            targetType: 'StudentRecordDeletionReceipt', targetId: createdReceipt.id,
            before: null, after: { recordCount: recordIds.length, sourceCount: sourceRows.length },
            source: 'manual',
          }));
          return ok({ recordId: input.recordId, studentId: input.studentId, redactedAt: redactedAt.toISOString(),
            redactedRecordIds: recordIds, replayed: false } satisfies DeleteRecordData);
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }));
        for (let attempt = 0; attempt < SERIALIZABLE_DELETE_ATTEMPTS; attempt += 1) {
          try {
            return await runDeleteAttempt();
          } catch (cause) {
            if (!(cause instanceof Prisma.PrismaClientKnownRequestError)
              || cause.code !== 'P2034'
              || attempt === SERIALIZABLE_DELETE_ATTEMPTS - 1) throw cause;
          }
        }
        throw new Error('StudentRecord deletion retry loop exhausted unexpectedly');
      } catch (cause) {
        if (isChangelogWriteFailure(cause)) return err(internalError(AUDIT_FAILURE_PUBLIC_MESSAGE));
        return err(internalError('删除正式记录失败，请刷新后重试'));
      }
    },
  };
}
