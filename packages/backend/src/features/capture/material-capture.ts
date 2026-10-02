import type { Prisma, PrismaClient } from '@prisma/client';
import { err, notFound, ok, validationError, versionConflict } from '@teacher-platform/contracts';
import { decryptFieldValue, encryptFieldValue, encryptJsonFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { captureInclude, captureView, captureWriteClock, loadConfirmedRecords, loadCaptureMediaStatus } from './capture-candidates.js';
import type { CaptureService } from './types.js';

/** Raw media is a durable source, never an invented OCR or ASR result. */
export function createMaterialCapture(getClient: () => Promise<PrismaClient>, cipher: FieldCipher | undefined): CaptureService['createMaterial'] {
  return async input => {
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(input.clientRequestId) || typeof input.text !== 'string'
      || !Array.isArray(input.assetIds) || !input.assetIds.length || input.assetIds.some(id => typeof id !== 'string' || !id.trim())) return err(validationError('材料与提交标识不合法'));
    const assetIds = [...new Set(input.assetIds)];
    const channel = input.sourceChannel ?? 'web';
    const prisma = await getClient();
    return prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`capture-material:${input.teacherId}:${input.clientRequestId}`}, 0))`;
      const existing = await tx.captureEvent.findUnique({ where: { teacherId_clientRequestId: { teacherId: input.teacherId, clientRequestId: input.clientRequestId } }, include: { ...captureInclude, deletionReceipt: true } });
      if (existing) {
        if (existing.redactedAtTs || existing.deletionReceipt || existing.sourceChannel !== channel
          || decryptFieldValue(cipher, existing.rawText ?? '') !== input.text || JSON.stringify(existing.mediaAssetIds) !== JSON.stringify(assetIds)) return err(versionConflict());
        const status = (await loadCaptureMediaStatus(tx, input.teacherId, [existing])).get(existing.id);
        if (status !== 'available') return err(notFound('这次提交引用的原件已删除或无法读取，请重新选择材料'));
        return ok({ capture: captureView(existing, cipher, await loadConfirmedRecords(tx, input.teacherId, [existing]), status), replayed: true });
      }
      // Lock asset rows against orphan cleanup while publishing their durable reference.
      await tx.$queryRaw`SELECT "id" FROM "MediaAsset" WHERE "teacherId" = ${input.teacherId} AND "id" = ANY(${assetIds}) ORDER BY "id" FOR UPDATE`;
      const assets = await tx.mediaAsset.findMany({ where: { teacherId: input.teacherId, id: { in: assetIds }, scanStatus: { not: 'infected' }, orphanStatus: { not: 'redacted' }, originalRetentionStatus: 'available' } });
      if (assets.length !== assetIds.length) return err(notFound('材料不存在或无法读取'));
      const images = assets.every(asset => asset.mediaType === 'image' || asset.mediaType === 'screenshot');
      if (!images && !(assets.length === 1 && assets[0].mediaType === 'audio')) return err(validationError('一次请提交一组图片或一段音频，不混合提交'));
      const clock = await captureWriteClock(tx); if (!clock.ok) return clock;
      const at = clock.value;
      const event = await tx.captureEvent.create({ data: {
        teacherId: input.teacherId, clientRequestId: input.clientRequestId, mediaAssetIds: assetIds,
        sourceType: images ? 'image' : 'audio', sourceChannel: channel, rawText: encryptFieldValue(cipher, input.text), occurredAtTs: at, createdAtTs: at,
      } });
      const task = await tx.captureTask.create({ data: {
        teacherId: input.teacherId, eventId: event.id, taskType: 'manual_material_candidate', processorVersion: 'manual-material-v1',
        status: 'waiting_input', attemptCount: 0, retryable: false, createdAtTs: at, updatedAtTs: at,
      } });
      const payload = encryptJsonFieldValue(cipher, { text: input.text }) as Prisma.InputJsonValue;
      await tx.captureCandidate.create({ data: {
        teacherId: input.teacherId, eventId: event.id, taskId: task.id, position: 0, candidateType: 'verbatim_note',
        payload, originalPayload: payload, reviewStatus: 'pending', confidence: null, candidateVersion: 'manual-material-v1', createdAtTs: at, updatedAtTs: at,
      } });
      await tx.mediaAsset.updateMany({ where: { teacherId: input.teacherId, id: { in: assetIds } }, data: { orphanStatus: 'active', orphanMarkedAtTs: null } });
      const row = await tx.captureEvent.findUniqueOrThrow({ where: { id: event.id }, include: captureInclude });
      return ok({ capture: captureView(row, cipher, undefined, 'available'), replayed: false });
    });
  };
}
