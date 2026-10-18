import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import PDFDocument from 'pdfkit';
import SVGtoPDF from 'svg-to-pdfkit';
import { exportBlocks } from './export-blocks.js';
import { mathSvg, splitMathSegments } from './math-export.js';
import type { TeachingDocumentExportInput } from './types.js';

const requireDocumentDependency = createRequire(__filename);
let embeddedFont: { path: string; characters: Set<number> } | undefined;

function fontData() {
  if (embeddedFont) return embeddedFont;
  const packageRoot = dirname(dirname(requireDocumentDependency.resolve('@embedpdf/fonts-sc')));
  const path = join(packageRoot, 'fonts/NotoSansHans-Regular.otf');
  const fontkit = requireDocumentDependency('fontkit') as { openSync(path: string): { characterSet: number[] } };
  embeddedFont = { path, characters: new Set(fontkit.openSync(path).characterSet) };
  return embeddedFont;
}

type Glyph = { text: string; font: string; width: number };
type VisualLine = { height: number; glyphs: Glyph[] } | { height: number; svg: string; width: number };

/** Static OFL OTF glyph subsets keep Chinese portable without relying on the server's installed fonts. */
export async function createTeachingPdf(input: TeachingDocumentExportInput, warnings: string[]): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: input.title, Creator: '教师工作台' }, autoFirstPage: true });
  const chunks: Buffer[] = [];
  const complete = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  // A rejected event may precede the final await if a font is invalid.
  void complete.catch(() => undefined);
  const glyphCache = new Map<string, Glyph>();
  let unsupported = false;
  const left = 48;
  const right = doc.page.width - 48;
  const bottom = doc.page.height - 48;
  let y = 48;
  function getGlyph(character: string, size: number): Glyph {
    const key = `${size}:${character}`;
    const cached = glyphCache.get(key);
    if (cached) return cached;
    const cp = character.codePointAt(0)!;
    const data = fontData();
    const supported = data.characters.has(cp);
    const font = data.path;
    const text = supported ? character : '?';
    if (!supported) unsupported = true;
    doc.font(font).fontSize(size);
    const glyph = { text, font, width: doc.widthOfString(text) };
    glyphCache.set(key, glyph);
    return glyph;
  }
  function lines(text: string, width: number, size: number): Glyph[][] {
    const result: Glyph[][] = [];
    let line: Glyph[] = [];
    let used = 0;
    for (const character of text.replace(/\t/g, '    ')) {
      if (character === '\n') { result.push(line); line = []; used = 0; continue; }
      const glyph = getGlyph(character, size);
      if (line.length && used + glyph.width > width) { result.push(line); line = []; used = 0; }
      line.push(glyph);
      used += glyph.width;
    }
    result.push(line);
    return result;
  }
  function pageIfNeeded(height: number) {
    if (y + height <= bottom) return;
    doc.addPage();
    y = 48;
  }
  function draw(line: Glyph[], x: number, atY: number, size: number) {
    for (const glyph of line) {
      doc.font(glyph.font).fontSize(size).fillColor('#222222').text(glyph.text, x, atY, { lineBreak: false });
      x += glyph.width;
    }
  }
  function paragraph(text: string, size = 11, spacing = 5) {
    const height = size * 1.65;
    for (const line of lines(text, right - left, size)) {
      pageIfNeeded(height);
      draw(line, left, y, size);
      y += height;
    }
    y += spacing;
  }
  function renderSvg(svg: string, x: number, atY: number, width: number, height: number) {
    SVGtoPDF(doc as unknown as typeof PDFDocument, svg, x, atY, {
      width, height, assumePt: true,
      imageCallback() { throw new Error('external math image forbidden'); },
      documentCallback() { throw new Error('external math document forbidden'); },
      warningCallback() { throw new Error('formula vector conversion failed'); },
    });
  }
  function contentLines(text: string, width: number, size: number): VisualLine[] {
    const result: VisualLine[] = [];
    for (const segment of splitMathSegments(text)) {
      if (segment.kind === 'math') {
        try {
          const vector = mathSvg(segment.text, segment.display);
          const scale = Math.min(1, width / vector.width, 280 / vector.height);
          result.push({ svg: vector.svg, width: vector.width * scale, height: vector.height * scale + 6 });
          continue;
        } catch {
          const warning = '部分公式暂不支持排版，已保留对应LaTeX原文，请核对。';
          if (!warnings.includes(warning)) warnings.push(warning);
        }
      }
      const plain = segment.kind === 'math' ? segment.raw : segment.text;
      result.push(...lines(plain, width, size).map(glyphs => ({ glyphs, height: size * 1.65 })));
    }
    return result;
  }
  function richParagraph(text: string, size = 11) {
    for (const line of contentLines(text, right - left, size)) {
      pageIfNeeded(line.height);
      if ('svg' in line) renderSvg(line.svg, left, y, line.width, line.height - 6);
      else draw(line.glyphs, left, y, size);
      y += line.height;
    }
    y += 5;
  }
  try {
    paragraph(input.title, 18, 12);
    // Include limitations inside the file so a detached download remains honest.
    for (const warning of warnings) paragraph(`导出说明：${warning}`, 9, 4);
    for (const block of exportBlocks(input.markdown)) {
      if (block.kind !== 'table') {
        richParagraph(block.text, block.kind === 'heading' ? Math.max(12, 19 - (block.level ?? 1) * 1.5) : 11);
        continue;
      }
      const columnWidth = (right - left) / block.rows[0].length;
      for (let rowIndex = 0; rowIndex < block.rows.length; rowIndex++) {
        const cells = block.rows[rowIndex].map(cell => contentLines(cell, columnWidth - 12, 10));
        const rowLines = Math.max(...cells.map(cell => cell.length));
        const heights = Array.from({ length: rowLines }, (_, index) => Math.max(16, ...cells.map(cell => cell[index]?.height ?? 0)));
        for (let offset = 0; offset < rowLines;) {
          pageIfNeeded(heights[offset] + 10);
          let count = 1;
          let height = heights[offset] + 10;
          while (offset + count < rowLines && y + height + heights[offset + count] <= bottom) height += heights[offset + count++];
          cells.forEach((cell, column) => {
            const x = left + column * columnWidth;
            if (rowIndex === 0) doc.rect(x, y, columnWidth, height).fill('#f0f0ed');
            doc.rect(x, y, columnWidth, height).lineWidth(0.4).strokeColor('#999999').stroke();
            let lineY = y + 5;
            for (let line = 0; line < count; line++) {
              const value = cell[offset + line];
              if (value) {
                if ('svg' in value) renderSvg(value.svg, x + 6, lineY, value.width, value.height - 6);
                else draw(value.glyphs, x + 6, lineY, 10);
              }
              lineY += heights[offset + line];
            }
          });
          y += height;
          offset += count;
        }
      }
      y += 8;
    }
    if (unsupported) {
      const warning = '部分字符不在内嵌字库中，PDF以问号显示；原始正文和Markdown保留完整字符。';
      warnings.push(warning);
      paragraph(`导出说明：${warning}`, 9);
    }
    // Conversion warnings may be discovered while rendering formulas; preserve them in the detached file as well.
    for (const warning of warnings.filter(value => value.startsWith('部分公式'))) paragraph(`导出说明：${warning}`, 9);
    doc.end();
    return await complete;
  } catch (error) {
    doc.destroy();
    throw error;
  }
}
