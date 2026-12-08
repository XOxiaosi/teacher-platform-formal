import PptxGenJS from 'pptxgenjs';
import { unzipSync, zipSync } from 'fflate';
import { isTeachingPresentation } from '../../shared/teaching-presentation.js';
import { TeachingDocumentError, type ExportedTeachingDocument } from './types.js';

const FONT = 'Microsoft YaHei';
const INK = '202A36';
const ACCENT = '286F68';

export async function exportTeachingPresentation(value: unknown): Promise<ExportedTeachingDocument> {
  if (!isTeachingPresentation(value)) throw new TeachingDocumentError('export_failed', '此版本没有可导出的课件大纲');
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.title = value.title.trim();
  pptx.author = '教师工作台';
  pptx.theme = { headFontFace: FONT, bodyFontFace: FONT };
  const cover = pptx.addSlide();
  cover.background = { color: 'EAF3F0' };
  cover.addText('讲评课', { x: 1.06, y: 1.65, w: 11.2, h: .45, fontFace: FONT, fontSize: 18, bold: true, color: ACCENT, margin: 0 });
  cover.addText(value.title.trim(), { x: 1.06, y: 2.36, w: 11.2, h: 2.8, fontFace: FONT, fontSize: 38, bold: true, color: INK, margin: 0, valign: 'middle', fit: 'shrink' });
  value.slides.forEach(({ title, bullets }, index) => {
    const slide = pptx.addSlide();
    slide.background = { color: 'FCFDFD' };
    slide.addText(title.trim(), { x: .9, y: .52, w: 11.5, h: 1.2, fontFace: FONT, fontSize: 27, bold: true, color: INK, margin: 0, valign: 'middle', fit: 'shrink' });
    slide.addShape(pptx.ShapeType.line, { x: .9, y: 1.82, w: 11.5, h: 0, line: { color: 'BCD8D1', width: 1 } });
    bullets.forEach((bullet, bulletIndex) => {
      slide.addText(bullet.trim(), { x: 1.06, y: 2.05 + .91 * bulletIndex, w: 11.1, h: .86, fontFace: FONT, fontSize: 19, color: INK, margin: 0, bullet: true, valign: 'middle', fit: 'shrink' });
    });
    slide.addText(`${index + 1} / ${value.slides.length}`, { x: 10.8, y: 6.92, w: 1.6, h: .25, fontFace: FONT, fontSize: 11, color: ACCENT, align: 'right', margin: 0 });
  });
  const generated = await pptx.write({ outputType: 'nodebuffer' });
  if (!Buffer.isBuffer(generated) || generated.length === 0) throw new TeachingDocumentError('export_failed', '课件导出未完成，请重试');
  const parts = unzipSync(generated);
  // PptxGenJS writes this empty directory even for text-only files. Keep the
  // generated deck compatible with the platform's unchanged Office importer.
  if (parts['ppt/embeddings/']?.length === 0) delete parts['ppt/embeddings/'];
  const buffer = Buffer.from(zipSync(parts));
  const filename = `${value.title.trim().replace(/[<>:"/\\|?*]/gu, '_').replace(/[. ]+$/u, '') || '讲评课件'}.pptx`;
  return { buffer, filename, mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', warnings: [] };
}
