import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import type { CommonError, Result } from '@teacher-platform/contracts';
import { parseTeachingDocument } from './parse.js';
import { DOCUMENT_LIMITS, TeachingDocumentError, type TeachingDocumentSection } from './types.js';

export interface DocumentRecognitionPage { assetId: string; pageNumber: number }
export interface PreparedDocumentRecognition {
  status: 'queued' | 'partial' | 'failed' | 'not_required';
  pages: DocumentRecognitionPage[];
  baseSections: TeachingDocumentSection[];
  expectedPageCount: number;
  warnings: string[];
}
export interface CollectedDocumentRecognition {
  status: 'parsed' | 'pending' | 'failed';
  text: string;
  sections: TeachingDocumentSection[];
  warnings: string[];
}
/** The document domain owns this narrow port; app composition supplies the budgeted media service. */
export interface DocumentRecognitionMediaPort {
  uploadStream(input: {
    teacherId: string;
    clientRequestId: string;
    mediaType: 'image';
    content: AsyncIterable<Uint8Array>;
  }): Promise<Result<{ id: string }, CommonError>>;
  getOcr(teacherId: string, assetId: string): Promise<Result<{
    assetId: string;
    ocrStatus: string;
    ocrText: string | null;
  }, CommonError>>;
  submitOcr(teacherId: string, assetId: string, channel?: string): Promise<Result<{
    jobId: string;
    assetId: string;
    ocrStatus: string;
  }, CommonError>>;
}

/** Queue via the existing encrypted media, ownership and budgeted OCR service; never invokes a model directly. */
export async function prepareDocumentRecognition(
  buffer: Buffer, filename: string,
  options: { teacherId: string; requestId: string; media: DocumentRecognitionMediaPort },
): Promise<PreparedDocumentRecognition> {
  if (!options.teacherId.trim() || !options.requestId.trim()) throw new TeachingDocumentError('invalid_file', '识别须有账号和提交标识');
  const native = await parseTeachingDocument(buffer, filename);
  if (!['pdf', 'image'].includes(native.format)) throw new TeachingDocumentError('unsupported_format', '文字识别支持扫描PDF及图片；Word/PPT内图片请另存PDF后识别');
  if ((native.pageCount ?? 1) > 5) throw new TeachingDocumentError('limit_exceeded', '每次识别最多5页，请拆分文件后再识别；本次未提交OCR');
  const baseSections = native.sections.filter(section => section.text.trim());
  if (native.format === 'pdf' && native.sections.every(section => section.text.trim())) return {
    status: 'not_required', pages: [], baseSections, expectedPageCount: native.pageCount ?? 1, warnings: ['文档各页已有可读文字，本次未提交OCR。'],
  };
  const pages: DocumentRecognitionPage[] = [];
  const warnings: string[] = [];
  let failed = false;
  const fileHash = createHash('sha256').update(buffer).digest('hex');
  await parseTeachingDocument(buffer, filename, undefined, {
    async ocrPage(input) {
      // The reader's seam produces actual page PNGs. Queued work must return no synthetic recognized text.
      if (failed) return { text: '' };
      const clientRequestId = `doc-ocr:${createHash('sha256').update(`${options.teacherId}\0${options.requestId}\0${fileHash}\0${input.pageNumber}`).digest('hex')}`;
      const uploaded = await options.media.uploadStream({
        teacherId: options.teacherId, clientRequestId, mediaType: 'image', content: Readable.from([input.content]),
      });
      if (!uploaded.ok) { failed = true; warnings.push(`第 ${input.pageNumber} 页未能安全保存，未提交识别；可以重试。`); return { text: '' }; }
      const assetId = uploaded.value.id;
      pages.push({ assetId, pageNumber: input.pageNumber });
      const current = await options.media.getOcr(options.teacherId, assetId);
      if (!current.ok) { failed = true; warnings.push(`第 ${input.pageNumber} 页无法核对识别状态，可以重试。`); return { text: '' }; }
      if (current.value.ocrStatus === 'pending' || current.value.ocrStatus === 'completed') return { text: '' };
      const submitted = await options.media.submitOcr(options.teacherId, assetId, 'teaching_document');
      if (!submitted.ok) {
        // A parallel request may already have queued this exact asset. Read the authoritative status again.
        const raced = await options.media.getOcr(options.teacherId, assetId);
        if (!raced.ok || !['pending', 'completed'].includes(raced.value.ocrStatus)) {
          failed = true;
          warnings.push(`第 ${input.pageNumber} 页识别未提交成功，可以重试；原件保留。`);
        }
      }
      return { text: '' };
    },
  });
  if (pages.length) warnings.push('识别已按页登记，尚未得到完整文字；完成后须核对公式、图形及模糊文字。');
  else if (!warnings.length) warnings.push('未能生成可识别的页图，本次未提交OCR；请重新导出文件或重试。');
  return { status: failed ? pages.length ? 'partial' : 'failed' : pages.length ? 'queued' : 'failed', pages, baseSections, expectedPageCount: native.pageCount ?? 1, warnings };
}

/** Caller supplies a server-owned manifest, never page asset IDs supplied by DSH or the browser. */
export async function collectDocumentRecognition(
  pages: DocumentRecognitionPage[],
  options: { teacherId: string; media: Pick<DocumentRecognitionMediaPort, 'getOcr'>; baseSections?: TeachingDocumentSection[]; expectedPageCount?: number },
): Promise<CollectedDocumentRecognition> {
  if (!options.teacherId.trim() || !Array.isArray(pages) || pages.length > 5
      || pages.some(page => !page.assetId || !Number.isSafeInteger(page.pageNumber) || page.pageNumber < 1 || page.pageNumber > 5)
      || new Set(pages.map(page => page.pageNumber)).size !== pages.length) {
    throw new TeachingDocumentError('invalid_file', '识别分页记录无效');
  }
  const sections = [...(options.baseSections ?? [])];
  const warnings: string[] = [];
  let failed = false;
  let pending = false;
  const expected = options.expectedPageCount;
  if (expected !== undefined && (!Number.isSafeInteger(expected) || expected < 1 || expected > 5)) throw new TeachingDocumentError('invalid_file', '识别总页数无效');
  if (expected !== undefined) {
    const represented = new Set([...pages.map(page => page.pageNumber), ...sections.map(section => Number(section.location.split(':').at(-1)))]);
    if (Array.from({ length: expected }, (_, index) => index + 1).some(page => !represented.has(page))) {
      failed = true;
      warnings.push('部分页面尚未完整登记，整份文档识别未完成；请重试提交。');
    }
  }
  for (const page of pages) {
    const read = await options.media.getOcr(options.teacherId, page.assetId);
    if (!read.ok) { failed = true; warnings.push(`第 ${page.pageNumber} 页识别结果不存在或无访问权限。`); continue; }
    const row = read.value;
    if (row.ocrStatus === 'completed' && row.ocrText?.trim()) {
      const location = `page:${page.pageNumber}`;
      const index = sections.findIndex(section => section.location === location);
      const section = { location, label: `第 ${page.pageNumber} 页（OCR）`, text: row.ocrText.trim() };
      if (index >= 0) sections[index] = section;
      else sections.push(section);
    } else if (row.ocrStatus === 'pending') pending = true;
    else { failed = true; warnings.push(`第 ${page.pageNumber} 页识别未完成，可重试或补充清晰页面。`); }
  }
  sections.sort((a, b) => Number(a.location.split(':').at(-1)) - Number(b.location.split(':').at(-1)));
  let remaining = DOCUMENT_LIMITS.maxCharacters;
  const bounded = sections.map(section => {
    const text = section.text.slice(0, remaining);
    if (text.length !== section.text.length && !warnings.includes('识别文字超过250000字符，已截断。')) warnings.push('识别文字超过250000字符，已截断。');
    remaining -= text.length;
    return { ...section, text };
  });
  return {
    status: failed ? 'failed' : pending ? 'pending' : pages.length || sections.length ? 'parsed' : 'failed',
    text: bounded.filter(section => section.text.trim()).map(section => `${section.label}\n${section.text}`).join('\n\n'),
    sections: bounded, warnings,
  };
}
