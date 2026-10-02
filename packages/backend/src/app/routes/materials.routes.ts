import { Router, type Response, type NextFunction } from 'express';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { err, validationError } from '@teacher-platform/contracts';
import type { AuthService } from '../../features/auth/index.js';
import type { MediaAssetService } from '../../features/media/types.js';
import type { CaptureService } from '../../features/capture/types.js';
import type { TeachingTaskService } from '../../features/teaching-tasks/types.js';
import { parseSessionToken, type AuthenticatedRequest } from '../middleware/require-auth.js';
import { sendResult } from './api-helpers.js';

export function createMaterialsRouter(media: MediaAssetService, capture: CaptureService, auth: AuthService, tasks?: TeachingTaskService): Router {
  const router = Router();
  const requireAuth = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const token = parseSessionToken(req.headers.cookie);
    const identity = token ? await auth.validateToken(token) : null;
    if (!identity?.ok) { res.status(401).json({ ok: false, error: { code: 'PERMISSION_DENIED', message: '请登录后提交或查看材料' } }); return; }
    req.teacherId = identity.value.teacherId; next();
  };
  router.post('/materials', requireAuth, async (req: AuthenticatedRequest, res) => {
    const mediaType = req.header('x-material-type');
    const clientRequestId = req.header('x-client-request-id') ?? '';
    if (req.is('application/octet-stream') !== 'application/octet-stream' || !['image', 'audio'].includes(mediaType ?? '')) {
      sendResult(res, err(validationError('请提交支持的图片或音频原件'))); return;
    }
    const result = await media.uploadStream({ teacherId: req.teacherId!, clientRequestId,
      mediaType: mediaType as 'image' | 'audio', content: req });
    if (!result.ok) { sendResult(res, result); return; }
    const row = result.value;
    res.status(201).json({ ok: true, data: { id: row.id, mediaType: row.mediaType, mimeType: row.mimeType, sizeBytes: row.sizeBytes } });
  });
  router.get('/materials/:assetId/file', requireAuth, async (req: AuthenticatedRequest, res) => {
    const result = await media.readStream(req.teacherId!, String(req.params.assetId));
    if (!result.ok) { sendResult(res, result); return; }
    const row = result.value.row;
    const extensions: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/heic': 'heic', 'image/webp': 'webp', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav' };
    res.set({ 'Content-Type': row.mimeType, 'Content-Disposition': `attachment; filename="material-${row.id}.${extensions[row.mimeType] ?? 'bin'}"`,
      'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    // Do not declare success with a length before the final whole-file hash has been checked.
    try { await pipeline(Readable.from(result.value.content), res); }
    catch { if (!res.destroyed) res.destroy(); }
  });
  router.post('/material-captures', requireAuth, async (req: AuthenticatedRequest, res) => {
    const body = req.body as Record<string, unknown> | null;
    if (!body || Array.isArray(body) || typeof body.clientRequestId !== 'string' || typeof body.text !== 'string'
      || !Array.isArray(body.assetIds) || body.assetIds.some(id => typeof id !== 'string')
      || (body.conversationId !== undefined && typeof body.conversationId !== 'string')) {
      sendResult(res, err(validationError('材料提交信息不完整'))); return;
    }
    const result = await capture.createMaterial({ teacherId: req.teacherId!, clientRequestId: body.clientRequestId,
      assetIds: body.assetIds as string[], text: body.text });
    if (!result.ok) { sendResult(res, result); return; }
    if (tasks && typeof body.conversationId === 'string') {
      const saved = await tasks.recordMaterialMessage({ teacherId: req.teacherId!, conversationId: body.conversationId,
        clientRequestId: body.clientRequestId, assetIds: body.assetIds as string[],
        message: body.text.trim() || (result.value.capture.sourceType === 'audio' ? '提交了一段音频' : '提交了一组图片'),
        reply: result.value.capture.sourceType === 'audio' ? '音频原件已保存；音频识别目前暂不可用。请打开待核对材料查看原件、补充文字并人工核对。' : '图片原件已保存；可在待核对材料中逐张发起文字识别。识别结果仅供教师核对，不会自动写入学生档案。' });
      if (!saved.ok) { sendResult(res, saved); return; }
    }
    sendResult(res, result, result.value.replayed ? 200 : 201);
  });
  router.get('/materials/:assetId/recognition', requireAuth, async (req: AuthenticatedRequest, res) => {
    res.set('Cache-Control', 'private, no-store');
    const assetId = String(req.params.assetId);
    const owned = await media.getOwned(req.teacherId!, assetId);
    if (!owned.ok) { sendResult(res, owned); return; }
    if (!['image', 'screenshot'].includes(owned.value.mediaType)) {
      sendResult(res, err(validationError('目前仅支持图片文字识别', 'mediaType'))); return;
    }
    const result = await media.getOcr(req.teacherId!, assetId);
    if (!result.ok) { sendResult(res, result); return; }
    // OCR results are private teacher material. Never expose storage paths or internal job errors.
    res.status(200).json({ ok: true, data: {
      assetId: result.value.assetId,
      mediaType: owned.value.mediaType,
      originalRetentionStatus: owned.value.originalRetentionStatus,
      ocrStatus: result.value.ocrStatus,
      ocrText: result.value.ocrText,
      ocrConfidence: result.value.ocrConfidence,
    } });
  });
  router.post('/materials/:assetId/recognition', requireAuth, async (req: AuthenticatedRequest, res) => {
    res.set('Cache-Control', 'private, no-store');
    const result = await media.submitOcr(req.teacherId!, String(req.params.assetId), 'web');
    if (!result.ok) { sendResult(res, result); return; }
    res.status(202).json({ ok: true, data: result.value });
  });
  return router;
}
