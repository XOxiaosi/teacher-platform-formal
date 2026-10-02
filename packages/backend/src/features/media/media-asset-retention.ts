import { Prisma, type PrismaClient } from '@prisma/client';
import { err, internalError, ok, type CommonError, type Result } from '@teacher-platform/contracts';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import type { StorageService } from '../../shared/storage/types.js';

export const DEFAULT_MEDIA_TEMP_RETENTION_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_MEDIA_FAILED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_MEDIA_SUCCESS_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const DEFAULT_MEDIA_RETENTION_BATCH_SIZE = 50;
export const DEFAULT_MEDIA_LATE_WRITE_WATCH_MS = 24 * 60 * 60 * 1000;

type RetentionStatus = 'staging' | 'available' | 'deleting' | 'deleted';

interface RetentionRow {
  id: string;
  teacherId: string;
  clientRequestId: string | null;
  chunkPaths: string[];
  mediaType: string;
  transcriptionStatus: string;
  ocrStatus: string;
  orphanStatus: string;
  originalRetentionStatus: RetentionStatus;
  originalPath: string;
  createdAtTs: Date;
  originalDeletedAtTs: Date | null;
}

export interface MediaAssetRetentionSummary {
  scanned: number;
  tombstoned: number;
  deleted: number;
  lateWritesRemoved: number;
  errors: number;
}

export interface CreateMediaAssetRetentionOptions {
  storage: StorageService;
  temporaryRetentionMs?: number;
  failedRetentionMs?: number;
  successfulRetentionMs?: number;
  lateWriteWatchMs?: number;
  batchSize?: number;
}

function retentionMs(row: Pick<RetentionRow, 'originalRetentionStatus' | 'mediaType' | 'transcriptionStatus' | 'ocrStatus'>, options: Required<Pick<
  CreateMediaAssetRetentionOptions,
  'temporaryRetentionMs' | 'failedRetentionMs' | 'successfulRetentionMs'
>>): number {
  if (row.originalRetentionStatus === 'staging') return options.temporaryRetentionMs;
  const processingStatus = row.mediaType === 'audio' ? row.transcriptionStatus
    : ['image', 'screenshot'].includes(row.mediaType) ? row.ocrStatus
      : row.ocrStatus === 'completed' || row.transcriptionStatus === 'completed' ? 'completed'
        : row.ocrStatus === 'failed' || row.transcriptionStatus === 'failed' ? 'failed' : 'none';
  if (processingStatus === 'completed') return options.successfulRetentionMs;
  if (processingStatus === 'failed') return options.failedRetentionMs;
  return options.temporaryRetentionMs;
}

function dueAt(row: RetentionRow, now: Date, options: Required<Pick<
  CreateMediaAssetRetentionOptions,
  'temporaryRetentionMs' | 'failedRetentionMs' | 'successfulRetentionMs'
>>): boolean {
  return row.createdAtTs.getTime() <= now.getTime() - retentionMs(row, options);
}

function filePrefix(row: Pick<RetentionRow, 'teacherId' | 'id'>): string {
  const safeSegment = /^[A-Za-z0-9._:-]{1,160}$/;
  if (!safeSegment.test(row.teacherId) || !safeSegment.test(row.id) || row.teacherId === '.' || row.id === '.') {
    throw new Error('媒体资产标识不能组成安全的存储前缀');
  }
  return `media/${row.teacherId}/${row.id}/`;
}

function assertAssetFileRef(fileRef: string, prefix: string): void {
  if (!fileRef.startsWith(prefix) || fileRef.includes('\\') || fileRef.split('/').includes('..')) {
    throw new Error('媒体原件路径越过资产专属存储前缀');
  }
}

function isMissingFile(error: { code: string }): boolean {
  return error.code === 'NOT_FOUND';
}

export function createMediaAssetRetention(options: CreateMediaAssetRetentionOptions) {
  const list = options.storage.list;
  if (!list) throw new Error('媒体原件自动保留需要存储后端支持精确前缀列表');
  for (const [name, value] of Object.entries({
    temporaryRetentionMs: options.temporaryRetentionMs ?? DEFAULT_MEDIA_TEMP_RETENTION_MS,
    failedRetentionMs: options.failedRetentionMs ?? DEFAULT_MEDIA_FAILED_RETENTION_MS,
    successfulRetentionMs: options.successfulRetentionMs ?? DEFAULT_MEDIA_SUCCESS_RETENTION_MS,
    lateWriteWatchMs: options.lateWriteWatchMs ?? DEFAULT_MEDIA_LATE_WRITE_WATCH_MS,
  })) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`媒体保留时长无效：${name}`);
  }
  const batchSize = options.batchSize ?? DEFAULT_MEDIA_RETENTION_BATCH_SIZE;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 500) throw new Error('媒体保留批次大小无效');
  const storage = options.storage;
  const listStorage = list.bind(storage);
  const config = {
    temporaryRetentionMs: options.temporaryRetentionMs ?? DEFAULT_MEDIA_TEMP_RETENTION_MS,
    failedRetentionMs: options.failedRetentionMs ?? DEFAULT_MEDIA_FAILED_RETENTION_MS,
    successfulRetentionMs: options.successfulRetentionMs ?? DEFAULT_MEDIA_SUCCESS_RETENTION_MS,
    lateWriteWatchMs: options.lateWriteWatchMs ?? DEFAULT_MEDIA_LATE_WRITE_WATCH_MS,
    batchSize,
  };

  async function eligibleCandidates(prisma: PrismaClient, cursor: string | undefined, now: Date): Promise<RetentionRow[]> {
    const tempCutoff = new Date(now.getTime() - config.temporaryRetentionMs);
    const failedCutoff = new Date(now.getTime() - config.failedRetentionMs);
    const successCutoff = new Date(now.getTime() - config.successfulRetentionMs);
    return prisma.$queryRaw<RetentionRow[]>(Prisma.sql`
      SELECT "id", "teacherId", "clientRequestId", "chunkPaths", "mediaType",
        "transcriptionStatus", "ocrStatus", "orphanStatus", "originalRetentionStatus",
        "originalPath", "createdAtTs", "originalDeletedAtTs"
      FROM "MediaAsset"
      WHERE (
        "originalRetentionStatus" = 'deleting'
        OR ("orphanStatus" = 'redacted' AND "originalRetentionStatus" IN ('staging', 'available'))
        OR (
          "originalRetentionStatus" IN ('staging', 'available')
          AND "orphanStatus" <> 'redacted'
          AND "createdAtTs" <= CASE
            WHEN "originalRetentionStatus" = 'staging' THEN ${tempCutoff}
            WHEN ("mediaType" = 'audio' AND "transcriptionStatus" = 'completed')
              OR ("mediaType" IN ('image', 'screenshot') AND "ocrStatus" = 'completed')
              OR ("mediaType" NOT IN ('audio', 'image', 'screenshot') AND ('completed' IN ("transcriptionStatus", "ocrStatus")))
              THEN ${successCutoff}
            WHEN ("mediaType" = 'audio' AND "transcriptionStatus" = 'failed')
              OR ("mediaType" IN ('image', 'screenshot') AND "ocrStatus" = 'failed')
              OR ("mediaType" NOT IN ('audio', 'image', 'screenshot') AND ('failed' IN ("transcriptionStatus", "ocrStatus")))
              THEN ${failedCutoff}
            ELSE ${tempCutoff}
          END
        )
      )
        AND (${cursor ?? ''} = '' OR "id" > ${cursor ?? ''})
      ORDER BY "id" ASC
      LIMIT ${config.batchSize}
    `);
  }

  async function claim(prisma: PrismaClient, candidate: RetentionRow): Promise<RetentionRow | null> {
    return prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<RetentionRow[]>(Prisma.sql`
        SELECT "id", "teacherId", "clientRequestId", "chunkPaths", "mediaType",
          "transcriptionStatus", "ocrStatus", "orphanStatus", "originalRetentionStatus",
          "originalPath", "createdAtTs", "originalDeletedAtTs"
        FROM "MediaAsset"
        WHERE "id" = ${candidate.id} AND "teacherId" = ${candidate.teacherId}
        FOR UPDATE
      `);
      const row = rows[0];
      if (!row || row.originalRetentionStatus === 'deleted') return null;
      if (row.originalRetentionStatus !== 'deleting') {
        if (row.orphanStatus !== 'redacted') {
          const now = await createDatabaseTrustedClock(tx).now();
          if (!now.ok) throw new Error(now.error.message);
          if (!dueAt(row, now.value, config)) return null;
        }
        await tx.$executeRaw(Prisma.sql`
          UPDATE "MediaAsset" SET "originalRetentionStatus" = 'deleting', "originalDeletedAtTs" = NULL
          WHERE "id" = ${row.id} AND "teacherId" = ${row.teacherId}
        `);
        return { ...row, originalRetentionStatus: 'deleting' };
      }
      return row;
    });
  }

  async function listAssetFiles(row: RetentionRow): Promise<{ prefix: string; refs: string[] }> {
    const prefix = filePrefix(row);
    const listed = await listStorage({ prefix });
    if (!listed.ok) throw new Error(`无法核对原件存储状态：${listed.error.message}`);
    const refs = new Set<string>([
      ...row.chunkPaths,
      ...(row.originalPath ? [row.originalPath] : []),
      ...listed.value,
    ]);
    for (const ref of refs) assertAssetFileRef(ref, prefix);
    return { prefix, refs: [...refs] };
  }

  async function removeFiles(row: RetentionRow): Promise<void> {
    const { prefix, refs } = await listAssetFiles(row);
    for (const fileRef of refs) {
      const removed = await storage.delete({ fileRef });
      if (!removed.ok && !isMissingFile(removed.error)) {
        throw new Error(`原件删除失败：${removed.error.message}`);
      }
    }
    const after = await listStorage({ prefix });
    if (!after.ok) throw new Error(`无法确认原件删除结果：${after.error.message}`);
    for (const fileRef of after.value) assertAssetFileRef(fileRef, prefix);
    if (after.value.length > 0) throw new Error('原件路径仍存在，保留清理状态以便重试');
  }

  async function finish(prisma: PrismaClient, row: Pick<RetentionRow, 'id' | 'teacherId'>): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "MediaAsset"
        WHERE "id" = ${row.id} AND "teacherId" = ${row.teacherId}
        FOR UPDATE
      `);
      const current = await tx.$queryRaw<Array<{ originalRetentionStatus: string; orphanStatus: string }>>(Prisma.sql`
        SELECT "originalRetentionStatus", "orphanStatus" FROM "MediaAsset"
        WHERE "id" = ${row.id} AND "teacherId" = ${row.teacherId}
      `);
      if (current[0]?.originalRetentionStatus !== 'deleting') return false;
      const now = await createDatabaseTrustedClock(tx).now();
      if (!now.ok) throw new Error(now.error.message);
      if (current[0].orphanStatus === 'redacted') {
        await tx.$executeRaw(Prisma.sql`
          UPDATE "MediaAsset"
          SET "originalRetentionStatus" = 'deleted',
              "originalDeletedAtTs" = ${now.value},
              "chunkPaths" = ARRAY[]::TEXT[],
              "originalPath" = '',
              "transcriptionText" = NULL,
              "transcriptionConfidence" = NULL,
              "ocrText" = NULL,
              "ocrConfidence" = NULL,
              "ocrLayoutBlocks" = NULL,
              "scanThreatName" = NULL
          WHERE "id" = ${row.id} AND "teacherId" = ${row.teacherId}
            AND "originalRetentionStatus" = 'deleting' AND "orphanStatus" = 'redacted'
        `);
        return true;
      }
      await tx.$executeRaw(Prisma.sql`
        UPDATE "MediaAsset"
        SET "originalRetentionStatus" = 'deleted',
            "originalDeletedAtTs" = ${now.value},
            "chunkPaths" = ARRAY[]::TEXT[],
            "originalPath" = ''
        WHERE "id" = ${row.id} AND "teacherId" = ${row.teacherId}
          AND "originalRetentionStatus" = 'deleting'
      `);
      return true;
    });
  }

  async function markLateWriteDeleting(prisma: PrismaClient, row: Pick<RetentionRow, 'id' | 'teacherId'>): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      const current = await tx.$queryRaw<Array<{ originalRetentionStatus: string }>>(Prisma.sql`
        SELECT "originalRetentionStatus" FROM "MediaAsset"
        WHERE "id" = ${row.id} AND "teacherId" = ${row.teacherId}
        FOR UPDATE
      `);
      if (current[0]?.originalRetentionStatus === 'deleting') return true;
      if (current[0]?.originalRetentionStatus !== 'deleted') return false;
      await tx.$executeRaw(Prisma.sql`
        UPDATE "MediaAsset"
        SET "originalRetentionStatus" = 'deleting', "originalDeletedAtTs" = NULL
        WHERE "id" = ${row.id} AND "teacherId" = ${row.teacherId}
          AND "originalRetentionStatus" = 'deleted'
      `);
      return true;
    });
  }

  async function reconcileLateWrites(prisma: PrismaClient, now: Date, summary: MediaAssetRetentionSummary): Promise<void> {
    const cutoff = new Date(now.getTime() - config.lateWriteWatchMs);
    let cursor: string | undefined;
    for (;;) {
      const rows = await prisma.$queryRaw<Array<Pick<RetentionRow, 'id' | 'teacherId' | 'clientRequestId' | 'originalDeletedAtTs'>>>(Prisma.sql`
        SELECT "id", "teacherId", "clientRequestId", "originalDeletedAtTs"
        FROM "MediaAsset"
        WHERE "originalRetentionStatus" = 'deleted'
          AND "clientRequestId" IS NULL
          AND "originalDeletedAtTs" >= ${cutoff}
          AND (${cursor ?? ''} = '' OR "id" > ${cursor ?? ''})
        ORDER BY "id" ASC LIMIT ${config.batchSize}
      `);
      if (rows.length === 0) return;
      for (const row of rows) {
        summary.scanned += 1;
        try {
          const prefix = filePrefix(row);
          const listed = await listStorage({ prefix });
          if (!listed.ok) {
            await markLateWriteDeleting(prisma, row);
            throw new Error(`迟到分片核对失败：${listed.error.message}`);
          }
          let tombstoned = false;
          if (listed.value.length > 0) {
            tombstoned = await markLateWriteDeleting(prisma, row);
            if (!tombstoned) throw new Error('迟到分片资产状态已变化，留待下一轮核对');
          }
          for (const fileRef of listed.value) {
            assertAssetFileRef(fileRef, prefix);
            const removed = await storage.delete({ fileRef });
            if (!removed.ok && !isMissingFile(removed.error)) throw new Error(removed.error.message);
            summary.lateWritesRemoved += 1;
          }
          const after = await listStorage({ prefix });
          if (!after.ok) {
            if (!tombstoned) await markLateWriteDeleting(prisma, row);
            throw new Error(`迟到分片删除结果核对失败：${after.error.message}`);
          }
          if (after.value.length) {
            if (!tombstoned) tombstoned = await markLateWriteDeleting(prisma, row);
            throw new Error('迟到分片仍存在，下一轮继续重试');
          }
          if (tombstoned && !await finish(prisma, row)) throw new Error('迟到分片已清除，但资产状态未能确认完成');
        } catch {
          summary.errors += 1;
        }
      }
      cursor = rows[rows.length - 1].id;
      if (rows.length < config.batchSize) return;
    }
  }

  return {
    async runOnce(prisma: PrismaClient): Promise<Result<MediaAssetRetentionSummary, CommonError>> {
      const clock = createDatabaseTrustedClock(prisma);
      const now = await clock.now();
      if (!now.ok) return now;
      const summary: MediaAssetRetentionSummary = { scanned: 0, tombstoned: 0, deleted: 0, lateWritesRemoved: 0, errors: 0 };
      let cursor: string | undefined;
      try {
        for (;;) {
          const candidates = await eligibleCandidates(prisma, cursor, now.value);
          if (!candidates.length) break;
          for (const candidate of candidates) {
            cursor = candidate.id;
            summary.scanned += 1;
            try {
              const claimed = await claim(prisma, candidate);
              if (!claimed) continue;
              if (candidate.originalRetentionStatus !== 'deleting') summary.tombstoned += 1;
              await removeFiles(claimed);
              if (await finish(prisma, claimed)) summary.deleted += 1;
            } catch {
              summary.errors += 1;
            }
          }
          if (candidates.length < config.batchSize) break;
        }
        const afterRun = await clock.now();
        if (!afterRun.ok) return afterRun;
        await reconcileLateWrites(prisma, afterRun.value, summary);
        return ok(summary);
      } catch {
        return err(internalError('媒体原件保留清理本轮未能完整执行'));
      }
    },
  };
}
