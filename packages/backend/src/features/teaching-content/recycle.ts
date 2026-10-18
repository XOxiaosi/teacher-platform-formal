import { ok, err, internalError, type CommonError, type Result } from '@teacher-platform/contracts';
import type { ContentRuntime } from './runtime.js';
import { Prisma } from '@prisma/client';

/** A tenant-scoped sweep can run at startup or in the existing maintenance
 * worker. No public tool exposes physical deletion. Receipts become tombstones
 * so retrying an upload cannot bring a purged original back. */
export function createRecycleOperations(runtime: ContentRuntime) {
  async function purgeExpired(input: { teacherId: string }): Promise<Result<{ purged: number }, CommonError>> {
    try {
      const db = await runtime.getClient();
      const count = await db.$transaction(async tx => {
        const now = await runtime.now(tx);
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${`content-tree:${input.teacherId}`}))`;
        const rows = await tx.teachingContentDocument.findMany({ where: { teacherId: input.teacherId, deletedAtTs: { lte: new Date(now.getTime() - 86400000) } }, select: { id: true } });
        if (!rows.length) return 0;
        const ids = new Set(rows.map(row => row.id));
        const notes = await tx.teachingContentDocument.findMany({ where: { teacherId: input.teacherId, kind: 'annotation', parentId: { in: [...ids] } }, select: { id: true } });
        for (const note of notes) ids.add(note.id);
        const originals = await tx.teachingContentOriginal.findMany({ where: { teacherId: input.teacherId, recognitionCiphertext: { not: null } }, select: { documentId: true, recognitionCiphertext: true } });
        const removedAssets = new Set<string>(); const retainedAssets = new Set<string>();
        for (const original of originals) {
          const manifest = runtime.decrypt<{ pages?: Array<{ assetId: string }> }>(original.recognitionCiphertext!);
          for (const page of manifest.pages ?? []) (ids.has(original.documentId) ? removedAssets : retainedAssets).add(page.assetId);
        }
        const purgeAssets = [...removedAssets].filter(id => !retainedAssets.has(id));
        if (purgeAssets.length) await tx.mediaAsset.updateMany({ where: { teacherId: input.teacherId, id: { in: purgeAssets } }, data: {
          orphanStatus: 'redacted', orphanMarkedAtTs: now, originalRetentionStatus: 'deleting', originalDeletedAtTs: null,
          ocrText: null, ocrLayoutBlocks: Prisma.JsonNull, ocrConfidence: null, ocrJobId: null, ocrStatus: 'failed',
          transcriptionText: null, transcriptionConfidence: null, transcriptionJobId: null, transcriptionStatus: 'failed',
        } });
        const receipts = await tx.teachingContentReceipt.findMany({ where: { teacherId: input.teacherId } });
        for (const receipt of receipts) {
          const replay = runtime.decrypt<Record<string, unknown>>(receipt.resultCiphertext);
          if (typeof replay.id === 'string' && ids.has(replay.id)) await tx.teachingContentReceipt.update({ where: { id: receipt.id }, data: { resultCiphertext: runtime.encrypt({ purged: true, id: replay.id }) } });
        }
        await tx.teachingContentDocument.deleteMany({ where: { id: { in: [...ids] }, teacherId: input.teacherId } });
        return ids.size;
      });
      return ok({ purged: count });
    } catch { return err(internalError('回收区清理暂时失败，可重试')); }
  }
  return { purgeExpired };
}
