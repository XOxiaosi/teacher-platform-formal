import { Router } from 'express';
import { permissionDenied, validationError } from '@teacher-platform/contracts';
import type { TeachingContentService } from '../../features/teaching-content/index.js';
import { collectDocumentRecognition, prepareDocumentRecognition, TeachingDocumentError, type DocumentRecognitionMediaPort, type PreparedDocumentRecognition } from '../../features/teaching-documents/index.js';
import { getTeacherId, sendResult, sendTeacherError } from './api-helpers.js';

/** Recognition uses only server-owned manifests and the existing budgeted media service. */
export function createTeachingDocumentRecognitionRouter(service: TeachingContentService, media: DocumentRecognitionMediaPort): Router {
  const router = Router();
  router.post('/teaching-content/documents/:id/recognition', async (req, res) => {
    const teacher = getTeacherId(req); if (!teacher.ok) { sendTeacherError(res, teacher.error); return; }
    const id = String(req.params.id);
    const document = await service.get({ teacherId: teacher.value, id });
    if (!document.ok) { sendTeacherError(res, document.error); return; }
    if (document.value.teacherId !== teacher.value) { sendTeacherError(res, permissionDenied('只有资料所有者可以发起识别')); return; }
    const original = await service.getOriginal({ teacherId: teacher.value, id });
    if (!original.ok) { sendTeacherError(res, original.error); return; }
    try {
      const prepared = await prepareDocumentRecognition(Buffer.from(original.value.base64, 'base64'), original.value.fileName,
        { teacherId: teacher.value, requestId: `document-recognition:${id}`, media });
      if (!prepared.pages.length) {
        if (prepared.status === 'not_required') res.json({ ok: true, data: prepared });
        else sendTeacherError(res, validationError(prepared.warnings.join('；') || '识别未提交成功，原件保留，请重试'));
        return;
      }
      const manifest = await service.saveRecognition({ teacherId: teacher.value, id, manifest: { ...prepared } });
      if (!manifest.ok) { sendTeacherError(res, manifest.error); return; }
      res.status(202).json({ ok: true, data: { status: manifest.value.status, warnings: prepared.warnings, pageCount: prepared.expectedPageCount } });
    } catch (error) { sendTeacherError(res, validationError(error instanceof TeachingDocumentError ? error.message : '识别尚未完成，原件保留，请重试')); }
  });
  router.get('/teaching-content/documents/:id/recognition', async (req, res) => {
    const teacher = getTeacherId(req); if (!teacher.ok) { sendTeacherError(res, teacher.error); return; }
    const id = String(req.params.id);
    const document = await service.get({ teacherId: teacher.value, id });
    if (!document.ok) { sendTeacherError(res, document.error); return; }
    const manifest = await service.getRecognition({ teacherId: teacher.value, id });
    if (!manifest.ok) { sendTeacherError(res, manifest.error); return; }
    if (!manifest.value) { res.json({ ok: true, data: { status: 'not_started', warnings: ['尚未发起识别'] } }); return; }
    try {
      const prepared = manifest.value as unknown as PreparedDocumentRecognition;
      const collected = await collectDocumentRecognition(prepared.pages, { teacherId: teacher.value, media,
        baseSections: prepared.baseSections, expectedPageCount: prepared.expectedPageCount });
      // Reading status never silently overwrites a teacher's hand-edited text.
      res.json({ ok: true, data: { ...collected, expectedVersion: document.value.version, canApply: collected.status === 'parsed' } });
    } catch (error) { sendTeacherError(res, validationError(error instanceof TeachingDocumentError ? error.message : '识别结果暂时无法读取')); }
  });
  router.post('/teaching-content/documents/:id/recognition/apply', async (req, res) => {
    const teacher = getTeacherId(req); if (!teacher.ok) { sendTeacherError(res, teacher.error); return; }
    const id = String(req.params.id);
    const document = await service.get({ teacherId: teacher.value, id });
    if (!document.ok) { sendTeacherError(res, document.error); return; }
    const manifest = await service.getRecognition({ teacherId: teacher.value, id });
    if (!manifest.ok) { sendTeacherError(res, manifest.error); return; }
    if (!manifest.value) { sendTeacherError(res, validationError('尚无识别结果')); return; }
    try {
      const prepared = manifest.value as unknown as PreparedDocumentRecognition;
      const collected = await collectDocumentRecognition(prepared.pages, { teacherId: teacher.value, media, baseSections: prepared.baseSections, expectedPageCount: prepared.expectedPageCount });
      if (collected.status !== 'parsed') { sendTeacherError(res, validationError('仍有页面识别未完成，请重试或补充文字')); return; }
      const body = req.body as { requestId?: string; expectedVersion?: number } | undefined;
      sendResult(res, await service.update({ teacherId: teacher.value, id, requestId: body?.requestId ?? '', expectedVersion: body?.expectedVersion ?? 0,
        payload: { ...document.value.payload, extractedText: collected.text, markdown: collected.text, parseStatus: 'parsed', sections: collected.sections,
          warnings: [...collected.warnings, '文字来自OCR，请核对原图；公式与图形可能存在识别误差。'] } }));
    } catch { sendTeacherError(res, validationError('识别结果尚未保存，请核对版本后重试')); }
  });
  return router;
}
