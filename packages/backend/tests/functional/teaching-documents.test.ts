import { describe, expect, it, vi } from 'vitest';
import PDFDocument from 'pdfkit';
import { strToU8, zipSync, unzipSync } from 'fflate';
import sharp from 'sharp';
import { createCanvas } from '@napi-rs/canvas';
import { DOCUMENT_LIMITS, exportTeachingDocument, exportTeachingPresentation, parseTeachingDocument, TeachingDocumentError } from '../../src/features/teaching-documents/index.js';

async function pdfFixture(lines: string[], options: PDFKit.PDFDocumentOptions = {}): Promise<Buffer> {
  const doc = new PDFDocument({ autoFirstPage: false, ...options });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  for (const line of lines) {
    doc.addPage();
    if (line) doc.text(line);
  }
  doc.end();
  return done;
}

function office(files: Record<string, string>): Buffer {
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)]))));
}

const word = (body: string) => `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;

describe('teaching document local reads', () => {
  it('reads UTF8/UTF16 CSV and preserves source limits explicitly', async () => {
    const result = await parseTeachingDocument(Buffer.from('题号,知识点,得分\r\n1,欧姆定律,3\r\n'), '成绩.csv', 'text/csv');
    expect(result.status).toBe('parsed');
    expect(result.text).toContain('1,欧姆定律,3');
    expect(result.source).toEqual({ filename: '成绩.csv', mimeType: 'text/csv', bytes: Buffer.byteLength('题号,知识点,得分\r\n1,欧姆定律,3\r\n') });
    const utf16 = await parseTeachingDocument(Buffer.concat([Buffer.from([255, 254]), Buffer.from('中文材料', 'utf16le')]), '材料.txt');
    expect(utf16.text).toContain('中文材料');
    const partial = await parseTeachingDocument(Buffer.from('123456789'), '材料.txt', undefined, { maxCharacters: 5 });
    expect(partial).toMatchObject({ status: 'partial', truncated: true });
    expect(partial.sections[0].text).toBe('12345');
    expect(partial.warnings.join('')).toContain('后续内容未读取');
  });

  it('rejects unsupported, disguised, binary and oversized files', async () => {
    await expect(parseTeachingDocument(Buffer.from('abc'), '旧材料.doc')).rejects.toMatchObject({ code: 'unsupported_format' });
    await expect(parseTeachingDocument(Buffer.from('abc'), '假的.pdf')).rejects.toMatchObject({ code: 'invalid_file' });
    await expect(parseTeachingDocument(Buffer.from('abc'), '材料.txt', 'application/pdf')).rejects.toThrow('不一致');
    await expect(parseTeachingDocument(Buffer.from([0, 1, 2]), '材料.txt')).rejects.toThrow('二进制');
    await expect(parseTeachingDocument(Buffer.from([0xc0, 0xaf]), '材料.txt')).rejects.toThrow('编码');
    await expect(parseTeachingDocument(Buffer.alloc(DOCUMENT_LIMITS.maxFileBytes + 1), '大文件.pdf')).rejects.toMatchObject({ code: 'limit_exceeded' });
    await expect(parseTeachingDocument(Buffer.alloc(0), '空.txt')).rejects.toBeInstanceOf(TeachingDocumentError);
  });

  it('reads DOCX paragraphs and real table cells without invented physical pages', async () => {
    const buffer = office({ 'word/document.xml': word('<w:p><w:r><w:t>欧姆定律</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>知识点</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>得分</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>电阻</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>3</w:t></w:r></w:p></w:tc></w:tr></w:tbl>') });
    const result = await parseTeachingDocument(buffer, '教案.docx');
    expect(result.sections).toHaveLength(2);
    expect(result.sections[0]).toMatchObject({ location: 'body:paragraph:1', text: '欧姆定律' });
    expect(result.sections[1].text).toContain('| 电阻 | 3 |');
    expect(result.pageCount).toBeUndefined();
    expect(result.warnings.join('')).toContain('未推测页码');
  });

  it('blocks macros, external relationships, path traversal, duplicate parts and XML entities', async () => {
    for (const extra of [
      { 'word/vbaProject.bin': 'macro' },
      { '../outside.xml': '<x/>' },
      { 'word/_rels/document.xml.rels': '<Relationships><Relationship Id="x" TargetMode="External" Target="https://example.test/private"/></Relationships>' },
    ]) {
      await expect(parseTeachingDocument(office({ 'word/document.xml': word('<w:p/>'), ...extra }), 'unsafe.docx')).rejects.toMatchObject({ code: 'invalid_file' });
    }
    const entity = '<!DOCTYPE data [<!ENTITY x SYSTEM "file:///secret">]><w:document xmlns:w="urn:test">&x;</w:document>';
    await expect(parseTeachingDocument(office({ 'word/document.xml': entity }), 'unsafe.docx')).rejects.toThrow('XML实体');
    const inflated = office({ 'word/document.xml': word('<w:p/>') });
    const central = inflated.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    inflated.writeUInt32LE(DOCUMENT_LIMITS.maxArchiveEntryBytes + 1, central + 24);
    await expect(parseTeachingDocument(inflated, 'bomb.docx')).rejects.toMatchObject({ code: 'limit_exceeded' });
  });

  it('follows actual PPT slide order and attaches per-slide speaker notes', async () => {
    const slide = (text: string) => `<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:cSld></p:sld>`;
    const buffer = office({
      'ppt/presentation.xml': '<p:presentation xmlns:p="urn:p" xmlns:r="urn:r"><p:sldIdLst><p:sldId r:id="second"/><p:sldId r:id="first"/></p:sldIdLst></p:presentation>',
      'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="first" Type="urn:test/slide" Target="slides/slide1.xml"/><Relationship Id="second" Type="urn:test/slide" Target="slides/slide2.xml"/></Relationships>',
      'ppt/slides/slide1.xml': slide('实际第二页'), 'ppt/slides/slide2.xml': slide('实际第一页'),
      'ppt/slides/_rels/slide2.xml.rels': '<Relationships><Relationship Id="notes" Type="urn:test/notesSlide" Target="../notesSlides/notesSlide9.xml"/></Relationships>',
      'ppt/notesSlides/notesSlide9.xml': slide('教师讲解备注'),
    });
    const result = await parseTeachingDocument(buffer, '课程.pptx');
    expect(result.pageCount).toBe(2);
    expect(result.sections[0]).toMatchObject({ location: 'slide:1', text: '实际第一页\n\n备注：\n教师讲解备注' });
    expect(result.sections[1].text).toBe('实际第二页');
  });

  it('extracts real PDF text by physical page and never sends it to a network', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network forbidden'));
    try {
      const result = await parseTeachingDocument(await pdfFixture(['First exam page', 'Second teaching page']), 'exam.pdf');
      expect(result.pageCount).toBe(2);
      expect(result.sections[0]).toMatchObject({ location: 'page:1', text: 'First exam page' });
      expect(result.sections[1].text).toBe('Second teaching page');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally { fetchSpy.mockRestore(); }
  });

  it('marks scans as unrecognized and supports explicit, retryable OCR over real rendered pages', async () => {
    const buffer = await pdfFixture(['']);
    const result = await parseTeachingDocument(buffer, '扫描件.pdf');
    expect(result).toMatchObject({ status: 'needs_ocr', text: '', pageCount: 1 });
    expect(result.warnings.join('')).toContain('尚未进行OCR');
    const ocrPage = vi.fn(async (input: { content: Buffer; pageNumber: number }) => {
      expect(input.pageNumber).toBe(1);
      expect((await sharp(input.content).metadata()).format).toBe('png');
      return { text: '合成识别文字，仅用于测试' };
    });
    const recognized = await parseTeachingDocument(buffer, '扫描件.pdf', undefined, { ocrPage });
    expect(recognized.text).toContain('合成识别文字');
    expect(recognized.status).toBe('partial');
    expect(ocrPage).toHaveBeenCalledTimes(1);
    const failed = await parseTeachingDocument(buffer, '扫描件.pdf', undefined, { ocrPage: async () => { throw new Error('额度不足'); } });
    expect(failed.status).toBe('needs_ocr');
    expect(failed.warnings.join('')).toContain('可重试');
  });

  it('does not convert mixed PDF pages or locked documents into full success', async () => {
    const mixed = await parseTeachingDocument(await pdfFixture(['Real text', '']), 'mixed.pdf');
    expect(mixed.status).toBe('partial');
    expect(mixed.sections[1].text).toBe('');
    const locked = await pdfFixture(['locked'], { userPassword: 'synthetic-password' });
    await expect(parseTeachingDocument(locked, 'locked.pdf')).rejects.toThrow('加密PDF');
  });

  it('requires explicit OCR for images and rejects format confusion', async () => {
    const png = await sharp({ create: { width: 60, height: 30, channels: 3, background: '#ffffff' } }).png().toBuffer();
    expect(await parseTeachingDocument(png, '答题卡.png')).toMatchObject({ status: 'needs_ocr', pageCount: 1, text: '' });
    await expect(parseTeachingDocument(png, 'fake.jpg')).rejects.toThrow('实际格式');
    const recognized = await parseTeachingDocument(png, '答题卡.png', undefined, { ocrPage: async () => ({ text: '第1题：A' }) });
    expect(recognized.text).toContain('第1题：A');
    expect(recognized.warnings.join('')).toContain('OCR');
  });
});

describe('teaching document exports', () => {
  const input = { title: '物理复习：电阻', markdown: '## 教学目标\n理解欧姆定律。\n\n| 知识点 | 课时 |\n| --- | --- |\n| 电阻 | 2 |\n\n公式：$R=\\frac{U}{I}$\n![示意图](https://example.test/image.png)' };

  it('exports UTF8 Markdown and editable DOCX real tables with explicit formula/image limitations', async () => {
    const markdown = await exportTeachingDocument(input, 'md');
    expect(markdown.buffer.toString('utf8')).toContain(input.markdown);
    expect(markdown.filename).toBe('物理复习：电阻.md');
    const docx = await exportTeachingDocument(input, 'docx');
    const archive = unzipSync(docx.buffer);
    const xml = new TextDecoder().decode(archive['word/document.xml']);
    expect(xml).toContain('<w:tbl>');
    expect(xml).toContain('欧姆定律');
    expect(xml).toContain('<m:oMath>');
    expect(xml).toContain('<m:f><m:num>');
    expect(xml).not.toContain('TargetMode="External"');
    expect(docx.warnings.join('')).not.toContain('LaTeX');
    expect(docx.warnings.join('')).toContain('未下载外部图片');
    const roundTrip = await parseTeachingDocument(docx.buffer, docx.filename, docx.mimeType);
    expect(roundTrip.text).toContain('理解欧姆定律');
    expect(roundTrip.text).toContain('| 电阻 | 2 |');
  });

  it('exports a real PDF with embedded Chinese subsets and readable multi-page tables', async () => {
    const pdf = await exportTeachingDocument({ ...input, markdown: `${input.markdown}\n${'电阻与电流关系，学生完成练习并讨论结果。\n'.repeat(65)}` }, 'pdf');
    expect(pdf.buffer.subarray(0, 5).toString()).toBe('%PDF-');
    const result = await parseTeachingDocument(pdf.buffer, pdf.filename, pdf.mimeType);
    expect(result.pageCount).toBeGreaterThan(1);
    expect(result.text.replace(/\s/g, '')).toContain('理解欧姆定律');
    expect(result.text.replace(/\s/g, '')).toContain('知识点');
    expect(result.text.replace(/\s/g, '')).toContain('学生完成练习并讨论结果');
    expect(pdf.warnings.join('')).not.toContain('部分字符');
    // Text extraction alone misses broken embedded fonts. Verify actual Chinese title ink in a rendered page.
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const task = getDocument({ data: new Uint8Array(pdf.buffer), disableFontFace: true, useSystemFonts: false, verbosity: 0 });
    try {
      const document = await task.promise;
      const page = await document.getPage(1);
      const viewport = page.getViewport({ scale: 1 });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      await page.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport }).promise;
      const pixels = canvas.getContext('2d').getImageData(42, 40, 500, 45).data;
      let ink = 0;
      for (let index = 0; index < pixels.length; index += 4) if (pixels[index] < 180 && pixels[index + 1] < 180 && pixels[index + 2] < 180) ink++;
      expect(ink).toBeGreaterThan(100);
    } finally { await task.destroy(); }
  }, 30_000);

  it('rejects blank/control/oversized/unknown exports instead of returning placeholder files', async () => {
    await expect(exportTeachingDocument({ title: '课件', markdown: ' ' }, 'pdf')).rejects.toMatchObject({ code: 'export_failed' });
    await expect(exportTeachingDocument({ title: '课件', markdown: '\0invalid' }, 'docx')).rejects.toThrow('控制字符');
    await expect(exportTeachingDocument({ title: '课件', markdown: 'x'.repeat(DOCUMENT_LIMITS.maxCharacters + 1) }, 'md')).rejects.toMatchObject({ code: 'limit_exceeded' });
    await expect(exportTeachingDocument(input, 'pptx' as 'pdf')).rejects.toMatchObject({ code: 'unsupported_format' });
  });
});
  it('exports a saved presentation outline as editable slides without exporting the report body', async () => {
    const outline = { title: '电学讲评', slides: [{ title: '测量与估算', bullets: ['确认电压表的量程', '区分读数和测量误差'] }] };
    const exported = await exportTeachingPresentation(outline);
    expect(exported.filename).toBe('电学讲评.pptx');
    const parsed = await parseTeachingDocument(exported.buffer, exported.filename, exported.mimeType);
    expect(parsed.sections).toHaveLength(2);
    expect(parsed.text).toContain('确认电压表的量程');
    const xml = new TextDecoder().decode(unzipSync(exported.buffer)['ppt/slides/slide2.xml']);
    expect(xml).toContain('<a:t>确认电压表的量程</a:t>');
    expect(xml).not.toContain('<p:pic>');
    await expect(exportTeachingPresentation({ ...outline, slides: [{ title: '讲评', bullets: [' '] }] })).rejects.toMatchObject({ code: 'export_failed' });
  });
