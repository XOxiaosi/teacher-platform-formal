import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import {
  err,
  internalError,
  notFound,
  ok,
  permissionDenied,
  validationError,
  type CommonError,
  type Result,
} from '@teacher-platform/contracts';
import type { MediaAssetService } from './types.js';
import type { MediaAssetServiceRuntime } from './media-asset-service-runtime.js';
import { runScanJob } from './media-asset-processing-jobs.js';
import {
  DEFAULT_OCR_STATUS,
  DEFAULT_PRIVACY_LEVEL,
  DEFAULT_SCAN_MAX_ATTEMPTS,
  DEFAULT_SCAN_STATUS,
  DEFAULT_SCAN_BACKOFF_BASE_MS,
  DEFAULT_TRANSCRIPTION_STATUS,
  cryptoRandomId,
  toDto,
  validateUpload,
} from './media-asset-service-support.js';
import type { MediaAssetDto } from './types.js';
import type { MediaPrismaClient, MediaSourceType } from './media-asset-service-options.js';

function withMediaTransaction<T>(prisma: MediaPrismaClient, operation: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return '$transaction' in prisma ? prisma.$transaction(operation) : operation(prisma);
}

function assertMediaFileRef(fileRef: string, prefix: string): void {
  if (!fileRef.startsWith(prefix) || fileRef.includes('\\') || fileRef.split('/').includes('..')) {
    throw new Error('媒体原件路径超出资产范围');
  }
}

function isMissingStorageObject(error: { code: string }): boolean { return error.code === 'NOT_FOUND'; }

export function createMediaAssetFileOperations(runtime: MediaAssetServiceRuntime): Pick<MediaAssetService, 'upload' | 'getOwned' | 'readFile' | 'captureEvidence'> {
  const { options } = runtime;
  const { storage, mediaCipher } = options;

  async function getOwned(teacherId: string, assetId: string): Promise<Result<MediaAssetDto, CommonError>> {
    const { prisma } = await runtime.resolve();
    const row = await prisma.mediaAsset.findFirst({ where: { id: assetId, teacherId, orphanStatus: { not: 'redacted' } } });
    return row ? ok(toDto(row)) : err(notFound('媒体资产不存在'));
  }

  return {
    async upload(input) {
      const validated = validateUpload(input);
      if (!validated.ok) return validated;
      if (!mediaCipher) return err(internalError('SAFETY_BLOCK: 缺少 MEDIA_ENCRYPTION_KEY——拒绝媒体明文落盘'));

      const { prisma, trustedClock } = await runtime.resolve();
      const now = await trustedClock.now();
      if (!now.ok) return now;
      const sha256 = createHash('sha256').update(input.content).digest('hex');
      const existing = await prisma.mediaAsset.findFirst({ where: { teacherId: input.teacherId, sha256, orphanStatus: { not: 'redacted' }, originalRetentionStatus: 'available' } });
      if (existing) return ok(toDto(existing, existing.id));

      const assetId = cryptoRandomId();
      const originalPath = `media/${input.teacherId}/${assetId}/original`;
      try {
        await prisma.mediaAsset.create({ data: {
          id: assetId, teacherId: input.teacherId, clientRequestId: null, chunkPaths: [],
          mediaType: validated.value.mediaType, sha256, mimeType: validated.value.mimeType,
          sizeBytes: input.content.length, privacyLevel: DEFAULT_PRIVACY_LEVEL,
          scanStatus: DEFAULT_SCAN_STATUS, transcriptionStatus: DEFAULT_TRANSCRIPTION_STATUS, ocrStatus: DEFAULT_OCR_STATUS,
          encryptionVersion: mediaCipher.version, originalPath, originalRetentionStatus: 'staging', originalDeletedAtTs: null,
          orphanStatus: 'active', orphanMarkedAtTs: null, createdAtTs: now.value,
        } });
      } catch {
        return err(internalError('媒体暂时无法登记，请保留文件并重试'));
      }

      let committed = false;
      const cleanupStage = async () => {
        try {
          const claimed = await withMediaTransaction(prisma, async tx => {
            await tx.$queryRaw`SELECT "id" FROM "MediaAsset" WHERE "id" = ${assetId} AND "teacherId" = ${input.teacherId} FOR UPDATE`;
            const current = await tx.mediaAsset.findFirst({ where: { id: assetId, teacherId: input.teacherId } });
            if (!current || !['staging', 'deleting'].includes(current.originalRetentionStatus)) return false;
            if (current.originalRetentionStatus === 'staging') {
              await tx.mediaAsset.update({ where: { id: assetId }, data: { originalRetentionStatus: 'deleting', originalDeletedAtTs: null } });
            }
            return true;
          });
          if (!claimed || !storage.list) return;
          const prefix = `media/${input.teacherId}/${assetId}/`;
          const listed = await storage.list({ prefix });
          if (!listed.ok) return;
          const refs = new Set([originalPath, ...listed.value]);
          for (const fileRef of refs) {
            assertMediaFileRef(fileRef, prefix);
            const removed = await storage.delete({ fileRef });
            if (!removed.ok && !isMissingStorageObject(removed.error)) return;
          }
          const after = await storage.list({ prefix });
          if (!after.ok || after.value.length > 0) return;
          const deletedAt = await trustedClock.now();
          if (!deletedAt.ok) return;
          await withMediaTransaction(prisma, async tx => {
            await tx.$queryRaw`SELECT "id" FROM "MediaAsset" WHERE "id" = ${assetId} AND "teacherId" = ${input.teacherId} FOR UPDATE`;
            await tx.mediaAsset.updateMany({ where: { id: assetId, teacherId: input.teacherId, originalRetentionStatus: 'deleting' }, data: {
              originalPath: '', chunkPaths: [], originalRetentionStatus: 'deleted', originalDeletedAtTs: deletedAt.value,
            } });
          });
        } catch {
          // The durable stage remains deleting and the retention worker retries it.
        }
      };

      let row;
      try {
        const saved = await storage.save({ exactRef: originalPath, filename: 'original', content: mediaCipher.encrypt(input.content) });
        if (!saved.ok) return saved;

        const readBack = await storage.read({ fileRef: originalPath });
        if (!readBack.ok) return err(internalError('媒体文件写后校验失败（无法读回）'));
        let readBackPlain: Buffer;
        try {
          readBackPlain = mediaCipher.decrypt(readBack.value);
        } catch (error) {
          return err(internalError(error instanceof Error ? error.message : '媒体文件写后校验失败（解密异常）'));
        }
        if (createHash('sha256').update(readBackPlain).digest('hex') !== sha256) {
          return err(internalError('媒体文件写后校验失败（sha256 不一致）'));
        }

        row = await withMediaTransaction(prisma, async tx => {
          await tx.$queryRaw`SELECT "id" FROM "MediaAsset" WHERE "id" = ${assetId} AND "teacherId" = ${input.teacherId} FOR UPDATE`;
          const current = await tx.mediaAsset.findFirst({ where: { id: assetId, teacherId: input.teacherId } });
          if (!current || current.originalRetentionStatus !== 'staging') return null;
          return tx.mediaAsset.update({ where: { id: assetId }, data: { originalRetentionStatus: 'available', originalDeletedAtTs: null } });
        });
        if (!row) return err(internalError('媒体上传已过期，原件不可继续使用'));
        committed = true;
      } catch {
        return err(internalError('媒体原件尚未完整保存，请保留文件并重试'));
      } finally {
        if (!committed) await cleanupStage();
      }

      let resultRow = row;
      if (runtime.autoScanEnabled && options.jobs) {
        const jobId = options.jobs.create('media_scan', input.teacherId);
        resultRow = await prisma.mediaAsset.update({
          where: { id: row.id }, data: { scanStatus: 'pending', scanJobId: jobId, scanThreatName: null },
        });
        void runScanJob({
          jobId, assetId: row.id, teacherId: input.teacherId, getClient: options.getClient, jobs: options.jobs,
          storage, mediaCipher, scan: runtime.scan, delayMs: options.scanJobDelayMs ?? 0,
          maxAttempts: options.scanMaxAttempts ?? DEFAULT_SCAN_MAX_ATTEMPTS,
          backoffBaseMs: options.scanBackoffBaseMs ?? DEFAULT_SCAN_BACKOFF_BASE_MS,
        });
      }

      if (input.studentId && options.sources) {
        const captured = await options.sources.captureSource({
          teacherId: input.teacherId, studentId: input.studentId, sourceType: validated.value.mediaType as MediaSourceType,
          sourceEntityType: 'MediaAsset', sourceEntityId: assetId, rawText: '', occurredAt: input.occurredAt ?? now.value,
        });
        if (!captured.ok) return ok(toDto(resultRow));
      }
      return ok(toDto(resultRow));
    },

    async getOwned(teacherId, assetId) {
      return getOwned(teacherId, assetId);
    },

    async readFile(teacherId, assetId) {
      const owned = await getOwned(teacherId, assetId);
      if (!owned.ok) return owned;
      if (owned.value.originalRetentionStatus !== 'available' || !owned.value.originalPath) return err(notFound('原件已删除或无法读取'));
      if (owned.value.scanStatus === 'infected') return err(permissionDenied('媒体文件已隔离（scanStatus=infected），不可下载'));
      const file = await storage.read({ fileRef: owned.value.originalPath });
      if (!file.ok) return file;
      const { prisma } = await runtime.resolve();
      const stillAvailable = await prisma.mediaAsset.count({ where: { id: assetId, teacherId, orphanStatus: { not: 'redacted' }, originalRetentionStatus: 'available' } });
      if (stillAvailable !== 1) return err(notFound('原件已删除或无法读取'));
      try {
        return ok({ row: owned.value, content: mediaCipher ? mediaCipher.decrypt(file.value) : file.value });
      } catch (error) {
        return err(internalError(error instanceof Error ? error.message : '媒体文件解密失败'));
      }
    },

    async captureEvidence(input) {
      if (!options.sources) return err(internalError('证据捕获链未注入'));
      const { prisma, trustedClock } = await runtime.resolve();
      const row = await prisma.mediaAsset.findFirst({ where: { id: input.assetId, teacherId: input.teacherId, orphanStatus: { not: 'redacted' }, originalRetentionStatus: 'available' } });
      if (!row) return err(notFound('媒体资产不存在'));
      if (row.scanStatus === 'infected') return err(validationError('媒体资产已隔离（scanStatus=infected），不可作为证据源'));
      const now = await trustedClock.now();
      if (!now.ok) return now;
      const result = await options.sources.captureSource({
        teacherId: input.teacherId, studentId: input.studentId, sourceType: row.mediaType as MediaSourceType,
        sourceEntityType: 'MediaAsset', sourceEntityId: row.id, rawText: '', occurredAt: input.occurredAt ?? now.value,
      });
      return result.ok ? ok({ captured: true }) : result;
    },
  };
}
