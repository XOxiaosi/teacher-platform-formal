import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { err, internalError, notFound, ok, permissionDenied, validationError, versionConflict } from '@teacher-platform/contracts';
import type { MediaAssetService } from './types.js';
import type { MediaAssetServiceRuntime } from './media-asset-service-runtime.js';
import type { MediaPrismaClient } from './media-asset-service-options.js';
import { cryptoRandomId, toDto } from './media-asset-service-support.js';

export const MATERIAL_CHUNK_BYTES = 4 * 1024 * 1024;

function isMissingStorageObject(error: { code: string }): boolean { return error.code === 'NOT_FOUND'; }

function assertMaterialFileRef(fileRef: string, prefix: string): void {
  if (!fileRef.startsWith(prefix) || fileRef.includes('\\') || fileRef.split('/').includes('..')) {
    throw new Error('材料原件路径超出资产范围');
  }
}

function withMaterialTransaction<T>(prisma: MediaPrismaClient, operation: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return '$transaction' in prisma ? prisma.$transaction(operation) : operation(prisma);
}

function materialAssetPrefix(teacherId: string, assetId: string): string {
  if (!/^[A-Za-z0-9._:-]{1,160}$/.test(teacherId) || !/^[A-Za-z0-9._:-]{1,160}$/.test(assetId)) {
    throw new Error('材料标识不能组成安全的存储前缀');
  }
  return `media/${teacherId}/${assetId}/`;
}

/** A bounded prefix only identifies supported container formats; it does not claim recognition. */
export function materialMime(prefix: Buffer, mediaType: string): string | null {
  if (mediaType === 'image') {
    if (prefix.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
    if (prefix.length >= 3 && prefix[0] === 255 && prefix[1] === 216 && prefix[2] === 255) return 'image/jpeg';
    if (prefix.length >= 12 && prefix.toString('latin1', 4, 8) === 'ftyp') {
      const brands = [prefix.toString('latin1', 8, 12)];
      const end = Math.min(prefix.readUInt32BE(0), prefix.length, 512);
      for (let pos = 16; pos + 4 <= end; pos += 4) brands.push(prefix.toString('latin1', pos, pos + 4));
      if (brands.some(brand => ['heic', 'heix', 'hevc', 'hevx'].includes(brand))) return 'image/heic';
    }
  }
  if (mediaType === 'audio') {
    if (prefix.toString('latin1', 0, 3) === 'ID3' || (prefix.length >= 2 && prefix[0] === 255 && (prefix[1] & 224) === 224)) return 'audio/mpeg';
    if (prefix.length >= 12 && ['RIFF', 'RF64'].includes(prefix.toString('latin1', 0, 4)) && prefix.toString('latin1', 8, 12) === 'WAVE') return 'audio/wav';
    if (prefix.length >= 12 && prefix.toString('latin1', 4, 8) === 'ftyp'
      && ['M4A ', 'M4B ', 'isom', 'mp42'].includes(prefix.toString('latin1', 8, 12))) return 'audio/mp4';
  }
  return null;
}

/** Independent authenticated chunks bound memory without a total-file business limit. */
export function createMaterialFileOperations(runtime: MediaAssetServiceRuntime): Pick<MediaAssetService, 'uploadStream' | 'readStream' | 'deleteRedactedOriginals'> {
  const { storage, mediaCipher } = runtime.options;
  const listStorage = storage.list?.bind(storage);
  return {
    async deleteRedactedOriginals(teacherId, assetIds) {
      const { prisma, trustedClock } = await runtime.resolve();
      if (!listStorage) return err(internalError('原件存储状态暂时无法核对，可重试删除'));
      const rows = await prisma.mediaAsset.findMany({ where: { teacherId, id: { in: assetIds } } });
      if (rows.some(row => row.orphanStatus !== 'redacted')) return err(permissionDenied('原件尚未进入删除流程'));
      for (const row of rows) {
        await prisma.mediaAsset.update({ where: { id: row.id }, data: { originalRetentionStatus: 'deleting', originalDeletedAtTs: null } });
        const prefix = materialAssetPrefix(teacherId, row.id);
        try {
          const listed = await listStorage({ prefix });
          if (!listed.ok) return err(internalError('原件存储状态暂时无法核对，可重试删除'));
          const refs = new Set([...row.chunkPaths, ...(row.originalPath ? [row.originalPath] : []), ...listed.value]);
          for (const fileRef of refs) {
            assertMaterialFileRef(fileRef, prefix);
            const removed = await storage.delete({ fileRef });
            if (!removed.ok && !isMissingStorageObject(removed.error)) return err(internalError('原件尚未完整删除，可重试删除'));
          }
          const after = await listStorage({ prefix });
          if (!after.ok) return err(internalError('原件删除结果暂时无法核对，可重试删除'));
          if (after.value.length > 0) return err(internalError('原件尚未完整删除，可重试删除'));
          const deletedAt = await trustedClock.now();
          if (!deletedAt.ok) return deletedAt;
          await withMaterialTransaction(prisma, async tx => {
            await tx.$queryRaw`SELECT "id" FROM "MediaAsset" WHERE "id" = ${row.id} AND "teacherId" = ${teacherId} FOR UPDATE`;
            await tx.mediaAsset.updateMany({ where: { id: row.id, teacherId, orphanStatus: 'redacted', originalRetentionStatus: 'deleting' }, data: {
              chunkPaths: [], originalPath: '', transcriptionText: null, ocrText: null, ocrLayoutBlocks: Prisma.DbNull,
              originalRetentionStatus: 'deleted', originalDeletedAtTs: deletedAt.value,
            } });
          });
        } catch {
          return err(internalError('原件尚未完整删除，可重试删除'));
        }
      }
      return ok({ deleted: rows.length });
    },
    async uploadStream(input) {
      if (!/^[A-Za-z0-9._:-]{8,128}$/.test(input.clientRequestId) || !['image', 'audio'].includes(input.mediaType)) return err(validationError('材料类型或提交标识不合法'));
      if (!mediaCipher) return err(internalError('材料暂时无法安全保存，请稍后重试'));
      const { prisma, trustedClock } = await runtime.resolve();
      const clock = await trustedClock.now(); if (!clock.ok) return clock;
      const id = cryptoRandomId();
      const paths: string[] = [];
      let persisted = false;
      try {
        await prisma.mediaAsset.create({ data: {
        id, teacherId: input.teacherId, clientRequestId: null, chunkPaths: [], originalPath: '',
        mediaType: input.mediaType, mimeType: 'application/octet-stream', sha256: '0'.repeat(64), sizeBytes: 0,
        encryptionVersion: mediaCipher.version, privacyLevel: 'S1', scanStatus: 'skipped',
        transcriptionStatus: 'none', ocrStatus: 'none', orphanStatus: 'active', orphanMarkedAtTs: null,
        originalRetentionStatus: 'staging', originalDeletedAtTs: null, createdAtTs: clock.value,
        } });
      } catch {
        return err(internalError('材料暂时无法登记，请保留文件并重试'));
      }
      const hash = createHash('sha256');
      let sizeBytes = 0;
      let pending = Buffer.allocUnsafe(MATERIAL_CHUNK_BYTES);
      let used = 0;
      let prefix = Buffer.alloc(0);
      const cleanup = async () => {
        try {
          const claimed = await withMaterialTransaction(prisma, async (tx) => {
            await tx.$queryRaw`SELECT "id" FROM "MediaAsset" WHERE "teacherId" = ${input.teacherId} AND "id" = ${id} FOR UPDATE`;
            const row = await tx.mediaAsset.findFirst({ where: { id, teacherId: input.teacherId } });
            if (!row || !['staging', 'deleting'].includes(row.originalRetentionStatus)) return row;
            if (row.originalRetentionStatus === 'staging') {
              await tx.mediaAsset.update({ where: { id }, data: { originalRetentionStatus: 'deleting' } });
            }
            return row;
          });
          if (!claimed) return;
          if (!listStorage) return;
          const prefix = materialAssetPrefix(input.teacherId, id);
          const listed = await listStorage({ prefix });
          if (!listed.ok) return;
          const refs = new Set([...claimed.chunkPaths, ...paths, ...listed.value]);
          for (const fileRef of refs) {
            if (!fileRef.startsWith(prefix)) return;
            const removed = await storage.delete({ fileRef });
            if (!removed.ok && !isMissingStorageObject(removed.error)) return;
          }
          const after = await listStorage({ prefix });
          if (!after.ok || after.value.length > 0) return;
          const deletedAt = await trustedClock.now();
          if (!deletedAt.ok) return;
          await withMaterialTransaction(prisma, async (tx) => {
            await tx.$queryRaw`SELECT "id" FROM "MediaAsset" WHERE "teacherId" = ${input.teacherId} AND "id" = ${id} FOR UPDATE`;
            await tx.mediaAsset.updateMany({ where: { id, teacherId: input.teacherId, originalRetentionStatus: 'deleting' }, data: {
              originalRetentionStatus: 'deleted', originalDeletedAtTs: deletedAt.value, chunkPaths: [], originalPath: '',
            } });
          });
        } catch {
          // Keep the durable staging manifest in deleting state for the worker to retry.
        }
      };
      async function saveChunk(content: Buffer) {
        const fileRef = `media/${input.teacherId}/${id}/chunk-${paths.length}`;
        const registered = await withMaterialTransaction(prisma, async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "MediaAsset" WHERE "teacherId" = ${input.teacherId} AND "id" = ${id} FOR UPDATE`;
          const row = await tx.mediaAsset.findFirst({ where: { id, teacherId: input.teacherId } });
          if (!row || row.originalRetentionStatus !== 'staging') return false;
          await tx.mediaAsset.update({ where: { id }, data: { chunkPaths: { push: fileRef } } });
          return true;
        });
        if (!registered) throw new Error('临时上传已到期，不能继续写入');
        // Persist the manifest before storage I/O so a process crash remains sweepable.
        paths.push(fileRef);
        const saved = await storage.save({ exactRef: fileRef, filename: 'chunk', content: mediaCipher!.encrypt(content) });
        if (!saved.ok) throw new Error('材料原件尚未保存');
        const read = await storage.read({ fileRef });
        if (!read.ok || !mediaCipher!.isEncrypted(read.value) || !mediaCipher!.decrypt(read.value).equals(content)) throw new Error('材料原件校验失败');
        const afterWrite = await prisma.mediaAsset.findFirst({ where: { id, teacherId: input.teacherId }, select: { originalRetentionStatus: true } });
        if (afterWrite?.originalRetentionStatus !== 'staging') {
          const removed = await storage.delete({ fileRef });
          if (!removed.ok && !isMissingStorageObject(removed.error)) throw new Error('到期分片尚未清理');
          throw new Error('临时上传已到期，不能继续写入');
        }
      }
      try {
        for await (const bytes of input.content) {
          const part = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          if (!Number.isSafeInteger(sizeBytes + part.length)) return err(validationError('文件长度无法可靠记录'));
          sizeBytes += part.length; hash.update(part);
          if (prefix.length < 512) prefix = Buffer.concat([prefix, part.subarray(0, 512 - prefix.length)]);
          if (prefix.length >= 512 && !materialMime(prefix, input.mediaType)) return err(validationError('文件内容不是支持的 JPG、PNG、HEIC 图片或 M4A、MP3、WAV 音频'));
          for (let offset = 0; offset < part.length;) {
            const count = Math.min(pending.length - used, part.length - offset);
            part.copy(pending, used, offset, offset + count); used += count; offset += count;
            if (used === pending.length) { await saveChunk(pending); pending = Buffer.allocUnsafe(MATERIAL_CHUNK_BYTES); used = 0; }
          }
        }
        const mimeType = materialMime(prefix, input.mediaType);
        if (!sizeBytes || !mimeType) return err(validationError('文件为空或内容格式不支持'));
        if (used) await saveChunk(pending.subarray(0, used));
        const sha256 = hash.digest('hex');
        const where = { teacherId_clientRequestId: { teacherId: input.teacherId, clientRequestId: input.clientRequestId } };
        const existing = await prisma.mediaAsset.findUnique({ where });
        const matches = (row: { sha256: string; sizeBytes: number; mediaType: string }) => row.sha256 === sha256 && row.sizeBytes === sizeBytes && row.mediaType === input.mediaType;
        if (existing) return existing.orphanStatus !== 'redacted' && existing.originalRetentionStatus === 'available' && matches(existing) ? ok(toDto(existing)) : err(versionConflict());
        try {
          const row = await withMaterialTransaction(prisma, async (tx) => {
            await tx.$queryRaw`SELECT "id" FROM "MediaAsset" WHERE "teacherId" = ${input.teacherId} AND "id" = ${id} FOR UPDATE`;
            const current = await tx.mediaAsset.findFirst({ where: { id, teacherId: input.teacherId } });
            if (!current || current.originalRetentionStatus !== 'staging') throw new Error('临时上传已到期，不能完成');
            const raced = await tx.mediaAsset.findUnique({ where });
            if (raced) return matches(raced) && raced.orphanStatus !== 'redacted' && raced.originalRetentionStatus === 'available' ? raced : null;
            return tx.mediaAsset.update({ where: { id }, data: {
              clientRequestId: input.clientRequestId, mimeType, sha256, sizeBytes,
              originalPath: paths[0], originalRetentionStatus: 'available', originalDeletedAtTs: null,
            } });
          });
          if (!row) return err(versionConflict());
          if (row.id !== id) return ok(toDto(row));
          persisted = true;
          return ok(toDto(row));
        } catch (error) {
          if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
          const raced = await prisma.mediaAsset.findUnique({ where });
          return raced && raced.orphanStatus !== 'redacted' && raced.originalRetentionStatus === 'available' && matches(raced) ? ok(toDto(raced)) : err(versionConflict());
        }
      } catch {
        return err(internalError('材料原件尚未完整保存，请保留文件并重试'));
      } finally {
        if (!persisted) await cleanup();
      }
    },
    async readStream(teacherId, assetId) {
      const { prisma } = await runtime.resolve();
      const row = await prisma.mediaAsset.findFirst({ where: { id: assetId, teacherId, orphanStatus: { not: 'redacted' }, originalRetentionStatus: 'available' } });
      if (!row) return err(notFound('材料不存在'));
      if (row.scanStatus === 'infected') return err(permissionDenied('材料已隔离，暂时无法下载'));
      if (row.encryptionVersion && !mediaCipher) return err(internalError('材料暂时无法读取'));
      async function* read() {
        const hash = createHash('sha256'); let size = 0;
        const requireReadable = async () => {
          const owned = await prisma.mediaAsset.count({ where: { id: assetId, teacherId, orphanStatus: { not: 'redacted' }, originalRetentionStatus: 'available', scanStatus: { not: 'infected' } } });
          if (owned !== 1) throw new Error('材料已删除或不可读取');
        };
        for (const fileRef of row!.chunkPaths.length ? row!.chunkPaths : [row!.originalPath]) {
          await requireReadable();
          const part = await storage.read({ fileRef });
          if (!part.ok) throw new Error('材料原件读取失败');
          if (row!.encryptionVersion && !mediaCipher!.isEncrypted(part.value)) throw new Error('材料原件认证失败');
          const plain = row!.encryptionVersion ? mediaCipher!.decrypt(part.value) : part.value;
          await requireReadable();
          size += plain.length; hash.update(plain); yield plain;
        }
        if (size !== row!.sizeBytes || hash.digest('hex') !== row!.sha256) throw new Error('材料原件校验失败');
      }
      return ok({ row: toDto(row), content: read() });
    },
  };
}
