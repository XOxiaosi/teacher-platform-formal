import { Router } from 'express';
import { createHash } from 'node:crypto';
import { validationError } from '@teacher-platform/contracts';
import type { TeachingContentService } from '../../features/teaching-content/index.js';
import { parseTeachingDocument, exportTeachingDocument, exportTeachingPresentation, TeachingDocumentError } from '../../features/teaching-documents/index.js';
import { getTeacherId, sendResult, sendTeacherError } from './api-helpers.js';

const MAX_UPLOAD = 20 * 1024 * 1024;
/** All routes are mounted behind the same authenticated core guard and tenant DB router. */
export function createTeachingDocumentIoRouter(service: TeachingContentService): Router {
  const router = Router();
  router.post('/teaching-content/upload', async (req, res) => {
    const teacher = getTeacherId(req); if (!teacher.ok) { sendTeacherError(res, teacher.error); return; }
    if (!req.is('application/octet-stream')) { sendTeacherError(res, validationError('请提交文件原件')); return; }
    const requestId = req.header('x-client-request-id') || '';
    if (!/^[A-Za-z0-9_.:-]{1,160}$/u.test(requestId)) { sendTeacherError(res, validationError('上传请求编号无效')); return; }
    let filename: string;
    try { filename = decodeURIComponent(req.header('x-file-name') || ''); }
    catch { sendTeacherError(res, validationError('文件名编码无效')); return; }
    if (!filename || /[/\\\u0000-\u001f]/u.test(filename) || filename.length > 240) { sendTeacherError(res, validationError('文件名无效')); return; }
    if (Number(req.header('content-length') || 0) > MAX_UPLOAD) { res.status(413).json({ ok: false, error: validationError('单份资料最多20MB，请拆分上传') }); return; }
    try {
      const chunks: Buffer[] = []; let bytes = 0;
      for await (const chunk of req) {
        const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); bytes += data.length;
        if (bytes > MAX_UPLOAD) { res.status(413).json({ ok: false, error: validationError('单份资料最多20MB，请拆分上传') }); return; }
        chunks.push(data);
      }
      const original = Buffer.concat(chunks);
      const parsed = await parseTeachingDocument(original, filename);
      const studentId = req.header('x-content-student') || undefined;
      const parentId = req.header('x-content-folder') || undefined;
      const uploadKey = `upload:${createHash('sha256').update(JSON.stringify([filename, studentId, parentId])).update(original).digest('hex')}`;
      const result = await service.create({ teacherId: teacher.value, requestId: uploadKey, kind: 'resource', studentId, parentId, payload: {
        title: filename.replace(/\.[^.]+$/u, ''), fileName: filename, mimeType: parsed.source.mimeType,
        originalBase64: original.toString('base64'), extractedText: parsed.text, parseStatus: parsed.status,
        sections: parsed.sections, warnings: parsed.warnings, truncated: parsed.truncated, pageCount: parsed.pageCount,
        tags: [],
      } });
      sendResult(res, result, 201);
    } catch (error) {
      sendTeacherError(res, validationError(error instanceof TeachingDocumentError ? error.message : '文件尚未保存，请保留原件后重试'));
    }
  });
  router.get('/teaching-content/documents/:id/download', async (req, res) => {
    const teacher = getTeacherId(req); if (!teacher.ok) { sendTeacherError(res, teacher.error); return; }
    const id = String(req.params.id);
    try {
      if (req.query.format === 'original') {
        const original = await service.getOriginal({ teacherId: teacher.value, id });
        if (!original.ok) { sendTeacherError(res, original.error); return; }
        res.set({ 'Content-Type': original.value.mimeType, 'Content-Disposition': attachment(original.value.fileName),
          'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
        res.send(Buffer.from(original.value.base64, 'base64')); return;
      }
      const format = req.query.format;
      if (format !== 'md' && format !== 'docx' && format !== 'pdf' && format !== 'pptx') { sendTeacherError(res, validationError('请选择Markdown、Word、PDF或PPTX')); return; }
      const result = await service.get({ teacherId: teacher.value, id, version: req.query.version === undefined ? undefined : Number(req.query.version),
        ...(format === 'pptx' ? { includeDeleted: false } : {}) });
      if (!result.ok) { sendTeacherError(res, result.error); return; }
      const document = result.value;
      const markdown = String(document.payload.markdown || document.payload.extractedText || '');
      if (format === 'pptx' && (document.kind !== 'learning_report' || document.deletedAt)) { sendTeacherError(res, validationError('该成果没有可下载的课件')); return; }
      if (format !== 'pptx' && !markdown.trim()) { sendTeacherError(res, validationError('该资料没有可导出的正文，请下载原件或先补充正文')); return; }
      const output = format === 'pptx' ? await exportTeachingPresentation(document.payload.presentation)
        : await exportTeachingDocument({ title: document.payload.title, markdown }, format);
      res.set({ 'Content-Type': output.mimeType, 'Content-Disposition': attachment(output.filename),
        'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
        ...(output.warnings.length ? { 'X-Export-Notice': encodeURIComponent(output.warnings.join('；')) } : {}) });
      res.send(output.buffer);
    } catch (error) { sendTeacherError(res, validationError(error instanceof TeachingDocumentError ? error.message : '导出未完成，请重试')); }
  });
  return router;
}
function attachment(filename: string): string {
  return `attachment; filename="teaching-document"; filename*=UTF-8''${encodeURIComponent(filename.replace(/[\r\n]/gu, ''))}`;
}
