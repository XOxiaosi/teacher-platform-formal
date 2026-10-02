/**
 * 媒体孤儿回收器（P9 S3 阶段二 · t3，设计 p7-media-evidence-design.md §6.2 引用完整性）。
 *
 * 语义：
 * - 孤儿 = MediaAsset 未被任何引用锚点指向：
 *   · StudentSourceRecord（sourceEntityType='MediaAsset' && sourceEntityId=asset.id）——捕获证据链；
 *   · FeedbackEvidence.mediaAssetId——对外快照引用（快照只引用不复制文件本体）。
 * - 两阶段回收：
 *   1) markOrphans：未被引用的资产 → orphanStatus='orphan'，orphanMarkedAtTs=TrustedClock 此刻
 *      （进入保留期窗口；被引用资产/已被引用的 orphan 资产回滚为 active——保护恢复）；
 *   2) cleanupExpired：orphan 且标记时间超出保留期（默认 30 天，设计 §6.2）→ 物理删除文件 + 行
 *      （删除前重查引用，防止标记后被引用的资产被误删——快照引用保护不变式）。
 *
 * 纪律：
 * - orphanMarkedAtTs 一律走 TrustedClock（DB CURRENT_TIMESTAMP），不引入未登记 new Date；
 * - 文件删除失败 → 保留行（可重试）；行删除在文件删除成功之后；
 * - 分批扫描（batchSize 上限），单批失败不中断整轮（错误计数返回，由调用方决定重试策略）。
 */

import { Prisma, type PrismaClient } from '@prisma/client';
import { ok, type CommonError, type Result } from '@teacher-platform/contracts';
import { createDatabaseTrustedClock, type TrustedClock } from '../../shared/trusted-clock/index.js';
import type { StorageService } from '../../shared/storage/types.js';

type OrphanPrismaClient = PrismaClient | Prisma.TransactionClient;

export const DEFAULT_ORPHAN_RETENTION_MS = 30 * 24 * 60 * 60 * 1000; // 30 天（设计 §6.2）
const DEFAULT_BATCH_SIZE = 50;

export interface CreateMediaOrphanReaperOptions {
  // The cleanup tombstone must commit before file I/O; an ambient transaction
  // cannot provide that guarantee.
  getClient: () => Promise<PrismaClient>;
  storage: StorageService;
  /** 注入可信时钟（默认 DB TrustedClock；测试可注入假时钟）。 */
  trustedClock?: TrustedClock;
  /** orphan 保留期：标记后超过该时长才物理清理（默认 30 天）。 */
  retentionMs?: number;
  /** 每轮扫描批次上限（默认 50）。 */
  batchSize?: number;
}

export interface MediaOrphanReaper {
  /** 阶段一：扫描未被引用的资产 → 标记 orphan；被引用（含已标记后新引用）→ 恢复 active。 */
  markOrphans(): Promise<Result<{ marked: number; restored: number }, CommonError>>;
  /** 阶段二：orphan 且超保留期 → 重查引用后物理删除文件 + 行。 */
  cleanupExpired(): Promise<Result<{ deleted: number; errors: number }, CommonError>>;
  /** 一轮完整回收：markOrphans + cleanupExpired（定时任务用）。 */
  runOnce(): Promise<Result<{ marked: number; restored: number; deleted: number; errors: number }, CommonError>>;
}

/**
 * 资产是否被引用（引用锚点：StudentSourceRecord 捕获链 / FeedbackEvidence 快照引用）。
 * 按 teacherId 收窄（引用与资产同教师；防跨教师伪造引用锚点）。
 */
async function isReferenced(
  prisma: OrphanPrismaClient,
  teacherId: string,
  assetId: string,
): Promise<boolean> {
  const [sourceCount, evidenceCount, captureCount, turnCount] = await Promise.all([
    prisma.studentSourceRecord.count({
      where: { teacherId, sourceEntityType: 'MediaAsset', sourceEntityId: assetId },
    }),
    prisma.feedbackEvidence.count({
      where: { teacherId, mediaAssetId: assetId },
    }),
    prisma.captureEvent.count({ where: { teacherId, mediaAssetIds: { has: assetId }, redactedAtTs: null, deletionReceipt: null } }),
    prisma.conversationTurn.count({ where: { teacherId, mediaAssetIds: { has: assetId } } }),
  ]);
  return sourceCount > 0 || evidenceCount > 0 || captureCount > 0 || turnCount > 0;
}

function assetPrefix(teacherId: string, assetId: string): string {
  const safeSegment = /^[A-Za-z0-9._:-]{1,160}$/;
  if (!safeSegment.test(teacherId) || !safeSegment.test(assetId) || teacherId === '.' || teacherId === '..' || assetId === '.' || assetId === '..') {
    throw new Error('媒体资产标识不能组成安全的存储前缀');
  }
  return `media/${teacherId}/${assetId}/`;
}

function assertAssetFileRef(fileRef: string, prefix: string): void {
  if (!fileRef.startsWith(prefix) || fileRef.includes('\\') || fileRef.split('/').includes('..')) {
    throw new Error('媒体原件路径越过资产专属存储前缀');
  }
}

async function removeAssetFiles(storage: StorageService, row: { teacherId: string; id: string; chunkPaths: string[]; originalPath: string }): Promise<void> {
  if (!storage.list) throw new Error('媒体删除需要存储后端支持精确前缀列表');
  const prefix = assetPrefix(row.teacherId, row.id);
  const before = await storage.list({ prefix });
  if (!before.ok) throw new Error(`无法核对媒体原件存储状态：${before.error.message}`);
  const refs = new Set([...row.chunkPaths, ...(row.originalPath ? [row.originalPath] : []), ...before.value]);
  for (const fileRef of refs) assertAssetFileRef(fileRef, prefix);
  for (const fileRef of refs) {
    const result = await storage.delete({ fileRef });
    if (!result.ok && result.error.code !== 'NOT_FOUND') throw new Error(`媒体原件删除失败：${result.error.message}`);
  }
  const after = await storage.list({ prefix });
  if (!after.ok) throw new Error(`无法确认媒体原件删除结果：${after.error.message}`);
  for (const fileRef of after.value) assertAssetFileRef(fileRef, prefix);
  if (after.value.length > 0) throw new Error('媒体原件仍存在，保留删除状态以便重试');
}

export function createMediaOrphanReaper(options: CreateMediaOrphanReaperOptions): MediaOrphanReaper {
  const { storage } = options;
  const retentionMs = options.retentionMs ?? DEFAULT_ORPHAN_RETENTION_MS;
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  async function locked<T>(prisma: PrismaClient, teacherId: string, id: string, operation: (tx: Prisma.TransactionClient, row: NonNullable<Awaited<ReturnType<OrphanPrismaClient['mediaAsset']['findFirst']>>>) => Promise<T>): Promise<T | null> {
    const work = async (tx: Prisma.TransactionClient) => {
      await tx.$queryRaw`SELECT "id" FROM "MediaAsset" WHERE "teacherId" = ${teacherId} AND "id" = ${id} FOR UPDATE`;
      const row = await tx.mediaAsset.findFirst({ where: { id, teacherId } });
      return row ? operation(tx, row) : null;
    };
    return prisma.$transaction(work);
  }

  async function resolve(): Promise<{
    prisma: PrismaClient;
    trustedClock: TrustedClock;
  }> {
    const prisma = await options.getClient();
    const trustedClock = options.trustedClock ?? createDatabaseTrustedClock(prisma);
    return { prisma, trustedClock };
  }

  async function markOrphans(): Promise<Result<{ marked: number; restored: number }, CommonError>> {
    const { prisma, trustedClock } = await resolve();
    const now = await trustedClock.now();
    if (!now.ok) return now;

    let marked = 0;
    let restored = 0;
    let cursor = 0;
    for (;;) {
      // 分批：active（未标记）与 orphan（保护恢复）两族分别处理
      const batch = await prisma.mediaAsset.findMany({
        where: { OR: [{ orphanStatus: 'active' }, { orphanStatus: 'orphan' }] },
        orderBy: { id: 'asc' },
        skip: cursor,
        take: batchSize,
        select: { id: true, teacherId: true, orphanStatus: true },
      });
      if (batch.length === 0) break;
      cursor += batch.length;

      for (const asset of batch) {
        const result = await locked(prisma, asset.teacherId, asset.id, async (tx, current) => {
          if (!['active', 'orphan'].includes(current.orphanStatus)) return null;
          const referenced = await isReferenced(tx, current.teacherId, current.id);
          if (referenced && current.orphanStatus === 'orphan') {
            await tx.mediaAsset.update({ where: { id: current.id }, data: { orphanStatus: 'active', orphanMarkedAtTs: null } });
            return 'restored';
          }
          if (!referenced && current.orphanStatus === 'active') {
            await tx.mediaAsset.update({ where: { id: current.id }, data: { orphanStatus: 'orphan', orphanMarkedAtTs: now.value } });
            return 'marked';
          }
          return null;
        });
        if (result === 'restored') restored += 1;
        if (result === 'marked') marked += 1;
      }
      if (batch.length < batchSize) break;
    }
    return ok({ marked, restored });
  }

  async function cleanupExpired(): Promise<Result<{ deleted: number; errors: number }, CommonError>> {
    const { prisma, trustedClock } = await resolve();
    const now = await trustedClock.now();
    if (!now.ok) return now;
    // 保留期截止线 = 可信当前时刻 - 保留期（时间来源仍为 TrustedClock）
    const cutoff = new Date(now.value.getTime() - retentionMs);

    let deleted = 0;
    let errors = 0;
    let lastId: string | undefined;
    for (;;) {
      // 游标分页（id 升序）：清理会删除行，skip 分页窗口会漂移漏扫，游标稳定
      const batch = await prisma.mediaAsset.findMany({
        where: {
          OR: [{ orphanStatus: 'orphan', orphanMarkedAtTs: { lte: cutoff } },
            { orphanStatus: 'redacted', OR: [{ originalPath: { not: '' } }, { chunkPaths: { isEmpty: false } }] }],
          ...(lastId ? { id: { gt: lastId } } : {}),
        },
        orderBy: { id: 'asc' },
        take: batchSize,
      });
      if (batch.length === 0) break;

      for (const asset of batch) {
        try {
          const claimed = await locked(prisma, asset.teacherId, asset.id, async (tx, current) => {
            const redacted = current.orphanStatus === 'redacted';
            if (!redacted && (current.orphanStatus !== 'orphan' || !current.orphanMarkedAtTs || current.orphanMarkedAtTs > cutoff)) return null;
            if (!redacted && await isReferenced(tx, current.teacherId, current.id)) {
              await tx.mediaAsset.update({ where: { id: current.id }, data: { orphanStatus: 'active', orphanMarkedAtTs: null } });
              return null;
            }
            // Publish the tombstone before any irreversible file operation.
            // A throw, process exit, or later DB failure must never roll it back.
            await tx.mediaAsset.update({ where: { id: current.id }, data: {
              orphanStatus: 'redacted', originalRetentionStatus: 'deleting', originalDeletedAtTs: null,
            } });
            return { row: current, keepTombstone: redacted };
          });
          if (claimed) {
            const { row, keepTombstone } = claimed;
            await removeAssetFiles(storage, row);
            // Concurrent cleaners may finish first; the guarded operation is
            // idempotent. Explicit deletion tombstones preserve request identity.
            if (keepTombstone) {
              const deletedAt = await trustedClock.now();
              if (!deletedAt.ok) throw new Error(deletedAt.error.message);
              await prisma.$transaction(async tx => {
                await tx.$queryRaw`SELECT "id" FROM "MediaAsset" WHERE "teacherId" = ${row.teacherId} AND "id" = ${row.id} FOR UPDATE`;
                const updated = await tx.mediaAsset.updateMany({
                  where: { id: row.id, teacherId: row.teacherId, orphanStatus: 'redacted', originalRetentionStatus: 'deleting' },
                  data: {
                    chunkPaths: [], originalPath: '', originalRetentionStatus: 'deleted', originalDeletedAtTs: deletedAt.value,
                    transcriptionText: null, transcriptionConfidence: null, ocrText: null, ocrConfidence: null,
                    ocrLayoutBlocks: Prisma.DbNull, scanThreatName: null,
                  },
                });
                if (updated.count !== 1) throw new Error('媒体删除状态已变化');
              });
            } else {
              await prisma.mediaAsset.deleteMany({ where: { id: row.id, teacherId: row.teacherId, orphanStatus: 'redacted', originalRetentionStatus: 'deleting' } });
            }
            deleted += 1;
          }
        } catch { errors += 1; }
        lastId = asset.id;
      }
      if (batch.length < batchSize) break;
    }
    return ok({ deleted, errors });
  }

  return {
    markOrphans,
    cleanupExpired,
    async runOnce() {
      const markedRes = await markOrphans();
      if (!markedRes.ok) return markedRes;
      const cleanupRes = await cleanupExpired();
      if (!cleanupRes.ok) return cleanupRes;
      return ok({
        marked: markedRes.value.marked,
        restored: markedRes.value.restored,
        deleted: cleanupRes.value.deleted,
        errors: cleanupRes.value.errors,
      });
    },
  };
}
