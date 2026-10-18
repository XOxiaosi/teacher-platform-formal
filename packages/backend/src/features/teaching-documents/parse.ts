import { extname } from 'node:path';
import sharp from 'sharp';
import { readDocx, readPptx, type DocumentParts } from './office-reader.js';
import { readPdf } from './pdf-reader.js';
import { DOCUMENT_LIMITS, TeachingDocumentError, type ParsedTeachingDocument, type TeachingDocumentFormat, type TeachingDocumentParseOptions } from './types.js';

const FORMATS: Record<string, { format: TeachingDocumentFormat; mime: string }> = {
  '.pdf': { format: 'pdf', mime: 'application/pdf' },
  '.docx': { format: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  '.pptx': { format: 'pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
  '.txt': { format: 'text', mime: 'text/plain' },
  '.md': { format: 'text', mime: 'text/markdown' },
  '.csv': { format: 'text', mime: 'text/csv' },
  '.png': { format: 'image', mime: 'image/png' },
  '.jpg': { format: 'image', mime: 'image/jpeg' },
  '.jpeg': { format: 'image', mime: 'image/jpeg' },
  '.webp': { format: 'image', mime: 'image/webp' },
};

async function readImage(buffer: Buffer, mimeType: string, options: TeachingDocumentParseOptions): Promise<DocumentParts> {
  try {
    const image = sharp(buffer, { limitInputPixels: DOCUMENT_LIMITS.maxImagePixels, animated: false, failOn: 'error' });
    const metadata = await image.metadata();
    const expected = mimeType === 'image/jpeg' ? 'jpeg' : mimeType.slice(6);
    if (metadata.format !== expected || (metadata.pages ?? 1) !== 1) throw new TeachingDocumentError('invalid_file', '图片实际格式与文件名不符，或包含多帧');
    if (!options.ocrPage) return { sections: [], warnings: ['图片尚未进行文字识别；保留原件，可发起OCR或人工补充文字。'], needsOcr: true, pageCount: 1 };
    try {
      const png = await image.png().toBuffer();
      const result = await options.ocrPage({ content: png, mimeType: 'image/png', pageNumber: 1 });
      if (typeof result.text !== 'string' || !result.text.trim()) throw new Error('no OCR text');
      return { sections: [{ location: 'page:1', label: '图片 1', text: result.text.trim() }], warnings: ['图片通过OCR提取；公式、图形及模糊文字须核对原图。'], pageCount: 1 };
    } catch {
      return { sections: [], warnings: ['图片OCR未完成；保留原件，可重试或人工补充文字。'], needsOcr: true, pageCount: 1 };
    }
  } catch (error) {
    if (error instanceof TeachingDocumentError) throw error;
    throw new TeachingDocumentError('invalid_file', '图片损坏、像素超过限制或无法解码');
  }
}

function readText(buffer: Buffer): DocumentParts {
  let text: string;
  try {
    if (buffer[0] === 0xff && buffer[1] === 0xfe) text = new TextDecoder('utf-16le', { fatal: true }).decode(buffer.subarray(2));
    else if (buffer[0] === 0xfe && buffer[1] === 0xff) text = new TextDecoder('utf-16be', { fatal: true }).decode(buffer.subarray(2));
    else text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch { throw new TeachingDocumentError('invalid_file', '文本编码不支持，请以UTF-8或带BOM的UTF-16重新保存'); }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) throw new TeachingDocumentError('invalid_file', '文件包含二进制内容，不能作为文本读取');
  text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  return { sections: [{ location: 'text:1', label: '正文', text }], warnings: text.trim() ? [] : ['文件没有可读取的正文。'] };
}

/** Pure local parsing by default; remote OCR only happens through an explicitly supplied trusted adapter. */
export async function parseTeachingDocument(buffer: Buffer, filename: string, mimeType?: string, options: TeachingDocumentParseOptions = {}): Promise<ParsedTeachingDocument> {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new TeachingDocumentError('invalid_file', '文件为空或内容无效');
  if (buffer.length > DOCUMENT_LIMITS.maxFileBytes) throw new TeachingDocumentError('limit_exceeded', '文件超过25MB限制，请拆分后上传');
  if (typeof filename !== 'string' || !filename.trim() || filename.length > 240 || /[\u0000-\u001f]/.test(filename)) throw new TeachingDocumentError('invalid_file', '文件名无效');
  const extension = extname(filename).toLowerCase();
  const spec = FORMATS[extension];
  if (!spec) throw new TeachingDocumentError('unsupported_format', '支持PDF、DOCX、PPTX、TXT、Markdown、CSV和PNG/JPEG/WebP；旧版DOC/PPT请另存新格式');
  const declaredMime = mimeType?.split(';', 1)[0].trim().toLowerCase();
  if (declaredMime && declaredMime !== 'application/octet-stream' && declaredMime !== spec.mime
      && !(spec.format === 'text' && ['text/plain', 'text/csv', 'text/markdown', 'application/csv', 'application/vnd.ms-excel'].includes(declaredMime))) {
    throw new TeachingDocumentError('invalid_file', '文件类型与文件扩展名不一致');
  }
  const cap = options.maxCharacters ?? DOCUMENT_LIMITS.maxCharacters;
  if (!Number.isSafeInteger(cap) || cap < 1 || cap > DOCUMENT_LIMITS.maxCharacters) throw new TeachingDocumentError('limit_exceeded', '文本读取上限无效');
  const parts = spec.format === 'pdf' ? await readPdf(buffer, options)
    : spec.format === 'docx' ? readDocx(buffer) : spec.format === 'pptx' ? readPptx(buffer)
      : spec.format === 'image' ? await readImage(buffer, spec.mime, options) : readText(buffer);
  let remaining = cap;
  let truncated = false;
  const sections = parts.sections.map(section => {
    const text = section.text.slice(0, remaining);
    if (text.length < section.text.length) truncated = true;
    remaining -= text.length;
    return { ...section, text };
  });
  const warnings = [...parts.warnings];
  if (truncated) warnings.push(`正文超过 ${cap} 字符，已截断；后续内容未读取，请拆分文档。`);
  const text = sections.filter(section => section.text.trim()).map(section => `${section.label}\n${section.text}`).join('\n\n');
  const partial = truncated || warnings.some(warning => /未|OCR|公式|合并单元格|附加正文/.test(warning));
  return {
    format: spec.format, status: parts.needsOcr ? 'needs_ocr' : partial ? 'partial' : 'parsed',
    text, sections, warnings, source: { filename, mimeType: spec.mime, bytes: buffer.length },
    ...(parts.pageCount === undefined ? {} : { pageCount: parts.pageCount }), truncated,
  };
}
