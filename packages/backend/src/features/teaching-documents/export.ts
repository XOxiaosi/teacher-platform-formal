import { createTeachingDocx } from './export-docx.js';
import { createTeachingPdf } from './export-pdf.js';
import { exportWarnings } from './export-blocks.js';
import { splitMathSegments } from './math-export.js';
import { DOCUMENT_LIMITS, TeachingDocumentError, type ExportedTeachingDocument, type TeachingDocumentExportFormat, type TeachingDocumentExportInput } from './types.js';

const MIME_TYPES = {
  md: 'text/markdown; charset=utf-8',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pdf: 'application/pdf',
} as const;

export async function exportTeachingDocument(input: TeachingDocumentExportInput, format: TeachingDocumentExportFormat): Promise<ExportedTeachingDocument> {
  if (!input || typeof input.title !== 'string' || !input.title.trim() || input.title.length > 180
      || typeof input.markdown !== 'string' || !input.markdown.trim()) throw new TeachingDocumentError('export_failed', '导出须提供标题和正文');
  if (input.markdown.length > DOCUMENT_LIMITS.maxCharacters) throw new TeachingDocumentError('limit_exceeded', '导出正文超过250000字符，请分篇导出');
  if (format !== 'md' && splitMathSegments(input.markdown).filter(segment => segment.kind === 'math').length > 500) throw new TeachingDocumentError('limit_exceeded', '每份文件最多排版500个公式，请分篇导出');
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(input.title + input.markdown)) throw new TeachingDocumentError('export_failed', '正文包含无效控制字符，不能导出');
  if (!Object.hasOwn(MIME_TYPES, format)) throw new TeachingDocumentError('unsupported_format', '导出支持Markdown、DOCX和PDF');
  const title = input.title.trim();
  const filename = `${title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 120).replace(/[. ]+$/g, '') || '教学成果'}.${format}`;
  const warnings = format === 'md' ? [] : exportWarnings(input.markdown);
  try {
    const buffer = format === 'md' ? Buffer.from(`# ${title}\n\n${input.markdown}\n`, 'utf8')
      : format === 'docx' ? createTeachingDocx({ title, markdown: input.markdown }, warnings)
        : await createTeachingPdf({ title, markdown: input.markdown }, warnings);
    if (buffer.length > DOCUMENT_LIMITS.maxFileBytes) throw new TeachingDocumentError('limit_exceeded', '导出文件超过25MB限制，请分篇导出');
    return { buffer, filename, mimeType: MIME_TYPES[format], warnings };
  } catch (error) {
    if (error instanceof TeachingDocumentError) throw error;
    throw new TeachingDocumentError('export_failed', '文件导出未完成，请重试或先下载Markdown；原正文仍保留');
  }
}
