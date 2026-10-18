import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { DOCUMENT_LIMITS, TeachingDocumentError, type TeachingDocumentParseOptions, type TeachingDocumentSection } from './types.js';
import type { DocumentParts } from './office-reader.js';

const requireDocumentDependency = createRequire(__filename);

export async function readPdf(buffer: Buffer, options: TeachingDocumentParseOptions): Promise<DocumentParts> {
  if (!buffer.subarray(0, 8).toString('ascii').startsWith('%PDF-')) throw new TeachingDocumentError('invalid_file', 'PDF扩展名与实际内容不符');
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdfRoot = dirname(requireDocumentDependency.resolve('pdfjs-dist/package.json'));
  const loading = getDocument({
    data: new Uint8Array(buffer), useSystemFonts: false,
    cMapUrl: `${join(pdfRoot, 'cmaps')}/`, cMapPacked: true,
    standardFontDataUrl: `${join(pdfRoot, 'standard_fonts')}/`,
    wasmUrl: `${join(pdfRoot, 'wasm')}/`,
    disableFontFace: true, stopAtErrors: true, verbosity: 0,
  });
  const warnings: string[] = ['PDF按物理页码定位；文字读取顺序、复杂表格及公式结构需结合原页核对。'];
  const sections: TeachingDocumentSection[] = [];
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { expired = true; void loading.destroy(); reject(new TeachingDocumentError('limit_exceeded', 'PDF解析超时，请拆分文件后重试')); }, 45_000);
    timer.unref();
  });
  try {
    return await Promise.race([timeout, (async () => {
      const pdf = await loading.promise;
      if (!pdf.numPages || pdf.numPages > DOCUMENT_LIMITS.maxPages) throw new TeachingDocumentError('limit_exceeded', 'PDF须有1—100页');
      const actions = await pdf.getJSActions();
      if (actions && Object.keys(actions).length) throw new TeachingDocumentError('invalid_file', 'PDF包含脚本动作，请导出普通PDF');
      let unreadable = 0;
      for (let number = 1; number <= pdf.numPages; number++) {
        if (expired) throw new TeachingDocumentError('limit_exceeded', 'PDF解析超时');
        const page = await pdf.getPage(number);
        try {
          const content = await page.getTextContent();
          let text = content.items.map(item => 'str' in item ? `${item.str}${item.hasEOL ? '\n' : ' '}` : '').join('').trim();
          if (!text) {
            if (options.ocrPage) {
              try {
                const unscaled = page.getViewport({ scale: 1 });
                const scale = Math.min(2, 2400 / Math.max(unscaled.width, unscaled.height));
                const viewport = page.getViewport({ scale });
                const width = Math.ceil(viewport.width);
                const height = Math.ceil(viewport.height);
                if (width < 1 || height < 1 || width * height > DOCUMENT_LIMITS.maxImagePixels) throw new Error('page dimensions');
                const canvas = createCanvas(width, height);
                await page.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport }).promise;
                const result = await options.ocrPage({ content: await canvas.encode('png'), mimeType: 'image/png', pageNumber: number });
                if (expired) throw new TeachingDocumentError('limit_exceeded', 'PDF解析超时');
                text = typeof result.text === 'string' ? result.text.trim() : '';
                if (text) warnings.push(`第 ${number} 页通过OCR提取，公式、图形及模糊文字须核对。`);
                else warnings.push(`第 ${number} 页OCR未返回文字，可以重新识别或补充清晰页面。`);
              } catch {
                warnings.push(`第 ${number} 页OCR未完成；保留原件，可重试或人工补充文字。`);
              }
            } else warnings.push(`第 ${number} 页未提取到文字，可能是扫描页或空白页，尚未进行OCR。`);
            if (!text) unreadable++;
          }
          sections.push({ location: `page:${number}`, label: `第 ${number} 页`, text });
        } finally { page.cleanup(); }
      }
      return { sections, warnings, pageCount: pdf.numPages, needsOcr: unreadable === pdf.numPages };
    })()]);
  } catch (error) {
    if (error instanceof TeachingDocumentError) throw error;
    if (error instanceof Error && error.name === 'PasswordException') throw new TeachingDocumentError('invalid_file', '不接收加密PDF，请先解除密码');
    throw new TeachingDocumentError('invalid_file', 'PDF损坏或读取失败，请重新导出普通PDF');
  } finally {
    if (timer) clearTimeout(timer);
    await loading.destroy();
  }
}
