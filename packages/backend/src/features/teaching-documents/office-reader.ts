import { posix } from 'node:path';
import { DOCUMENT_LIMITS, TeachingDocumentError, type TeachingDocumentSection } from './types.js';
import { parseOfficeXml, readOfficeArchive, visitXml, xmlText, type XmlNode } from './safe-office-archive.js';

export interface DocumentParts { sections: TeachingDocumentSection[]; warnings: string[]; pageCount?: number; needsOcr?: boolean }

function required(files: Map<string, string>, name: string): XmlNode[] {
  const text = files.get(name);
  if (!text) throw new TeachingDocumentError('invalid_file', 'Office文档缺少必要的正文结构');
  return parseOfficeXml(text);
}

function cells(nodes: XmlNode[]): string[] {
  const result: string[] = [];
  for (const node of nodes) for (const [tag, children] of Object.entries(node)) {
    if (/(^|:)tc$/.test(tag) && Array.isArray(children)) result.push(xmlText(children as XmlNode[]).trim());
  }
  return result;
}

function markdownTable(nodes: XmlNode[]): string {
  const rows: string[][] = [];
  for (const node of nodes) for (const [tag, children] of Object.entries(node)) {
    if (/(^|:)tr$/.test(tag) && Array.isArray(children)) rows.push(cells(children as XmlNode[]));
  }
  if (!rows.length) return '';
  const width = Math.max(...rows.map(row => row.length));
  const line = (row: string[]) => `| ${Array.from({ length: width }, (_, index) => (row[index] ?? '').replace(/\|/g, '\\|').replace(/\n/g, '<br>')).join(' | ')} |`;
  return [line(rows[0]), line(Array(width).fill('---') as string[]), ...rows.slice(1).map(line)].join('\n');
}

function wordBlocks(nodes: XmlNode[], sections: TeachingDocumentSection[], prefix = 'body'): void {
  for (const node of nodes) for (const [tag, value] of Object.entries(node)) {
    if (!Array.isArray(value)) continue;
    const children = value as XmlNode[];
    if (/(^|:)p$/.test(tag)) {
      const text = xmlText(children).trim();
      if (text) sections.push({ location: `${prefix}:paragraph:${sections.length + 1}`, label: `段落 ${sections.length + 1}`, text });
    } else if (/(^|:)tbl$/.test(tag)) {
      const text = markdownTable(children);
      if (text) sections.push({ location: `${prefix}:table:${sections.length + 1}`, label: `表格 ${sections.length + 1}`, text });
    } else wordBlocks(children, sections, prefix);
  }
}

export function readDocx(buffer: Buffer): DocumentParts {
  const files = readOfficeArchive(buffer);
  const nodes = required(files, 'word/document.xml');
  const sections: TeachingDocumentSection[] = [];
  const warnings = ['Word按正文段落和表格定位；实际打印页码取决于字体及版式，未推测页码。'];
  wordBlocks(nodes, sections);
  for (const name of [...files.keys()].filter(name => /^word\/(header\d+|footer\d+|footnotes|endnotes)\.xml$/.test(name)).sort()) {
    wordBlocks(required(files, name), sections, name.replace(/\.xml$/, ''));
  }
  const xml = files.get('word/document.xml') ?? '';
  if (/<(?:w:)?(?:drawing|pict)\b/.test(xml)) warnings.push('Word内图片及图表未做文字识别，请结合原件核对。');
  if (/<(?:m:)?oMath\b/.test(xml)) warnings.push('Word公式仅提取可见文字；分式、上下标及二维结构须核对原件。');
  if (/<(?:w:)?(?:gridSpan|vMerge)\b/.test(xml)) warnings.push('合并单元格已按可见单元格顺序提取，未重建跨行跨列结构。');
  if (/<(?:w:)?altChunk\b/.test(xml)) warnings.push('Word包含附加正文块，当前未解析该部分。');
  if (!sections.length) warnings.push('未提取到Word正文；文档可能只有图片或不支持的对象。');
  return { sections, warnings, needsOcr: !sections.length };
}

function relationships(files: Map<string, string>, name: string): Map<string, { type: string; target: string }> {
  const result = new Map<string, { type: string; target: string }>();
  const text = files.get(name);
  if (!text) return result;
  visitXml(parseOfficeXml(text), (tag, _children, attributes) => {
    if (/(^|:)Relationship$/.test(tag)) result.set(String(attributes['@_Id']), {
      type: String(attributes['@_Type']), target: String(attributes['@_Target']),
    });
  });
  return result;
}

function resolvedPart(base: string, target: string): string {
  const value = posix.normalize(posix.join(posix.dirname(base), target));
  if (value.startsWith('../') || value.startsWith('/') || value.includes('\\')) throw new TeachingDocumentError('invalid_file', 'Office文档引用路径无效');
  return value;
}

function slideParagraphs(nodes: XmlNode[]): string {
  const lines: string[] = [];
  visitXml(nodes, (tag, children) => {
    if (/(^|:)p$/.test(tag)) {
      const text = xmlText(children).trim();
      if (text) lines.push(text);
    }
  });
  return lines.join('\n');
}

export function readPptx(buffer: Buffer): DocumentParts {
  const files = readOfficeArchive(buffer);
  const presentation = required(files, 'ppt/presentation.xml');
  const relations = relationships(files, 'ppt/_rels/presentation.xml.rels');
  const slidePaths: string[] = [];
  visitXml(presentation, (tag, _children, attributes) => {
    if (/(^|:)sldId$/.test(tag)) {
      const ref = relations.get(String(attributes['@_r:id']));
      if (!ref || !ref.type.endsWith('/slide')) throw new TeachingDocumentError('invalid_file', 'PPT幻灯片顺序引用损坏');
      slidePaths.push(resolvedPart('ppt/presentation.xml', ref.target));
    }
  });
  if (!slidePaths.length || slidePaths.length > DOCUMENT_LIMITS.maxPages) throw new TeachingDocumentError('limit_exceeded', 'PPT须有1—100张幻灯片');
  const sections: TeachingDocumentSection[] = [];
  const warnings = ['PPT按实际幻灯片顺序提取文字和备注；图片、图形布局、动画与公式结构未重建。'];
  slidePaths.forEach((name, index) => {
    const slide = slideParagraphs(required(files, name));
    const notesRelationName = posix.join(posix.dirname(name), '_rels', `${posix.basename(name)}.rels`);
    const notesRef = [...relationships(files, notesRelationName).values()].find(ref => ref.type.endsWith('/notesSlide'));
    const notes = notesRef ? slideParagraphs(required(files, resolvedPart(name, notesRef.target))) : '';
    sections.push({ location: `slide:${index + 1}`, label: `幻灯片 ${index + 1}`, text: [slide, notes ? `备注：\n${notes}` : ''].filter(Boolean).join('\n\n') });
    if (!slide.trim()) warnings.push(`幻灯片 ${index + 1} 未提取到正文，可能只有图片或图形。`);
  });
  return { sections, warnings, pageCount: slidePaths.length, needsOcr: sections.every(section => !section.text.trim()) };
}
