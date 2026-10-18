import { unzipSync } from 'fflate';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { DOCUMENT_LIMITS, TeachingDocumentError } from './types.js';

export type XmlNode = Record<string, unknown>;

export function parseOfficeXml(text: string): XmlNode[] {
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new TeachingDocumentError('invalid_file', '文档包含不支持的XML实体或文档类型');
  let depth = 0;
  let nodes = 0;
  for (const match of text.matchAll(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<[^>]*>/g)) {
    const tag = match[0];
    if (/^<[!?]/.test(tag)) continue;
    if (++nodes > 200_000) throw new TeachingDocumentError('limit_exceeded', '文档XML节点过多，请拆分文件');
    if (tag.startsWith('</')) depth--;
    else if (!tag.endsWith('/>')) depth++;
    if (depth > 100) throw new TeachingDocumentError('limit_exceeded', '文档XML嵌套过深');
  }
  if (XMLValidator.validate(text) !== true) throw new TeachingDocumentError('invalid_file', '文档XML损坏，请重新导出');
  return new XMLParser({
    preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '@_',
    trimValues: false, parseTagValue: false, processEntities: true,
    allowBooleanAttributes: false,
  }).parse(text) as XmlNode[];
}

function assertCentralDirectory(buffer: Buffer): void {
  // Validate before allocating any inflated entry; ZIP64/multi-disk/encrypted archives are unnecessary for bounded OOXML.
  if (buffer.length < 22 || buffer.readUInt32LE(0) !== 0x04034b50) throw new TeachingDocumentError('invalid_file', 'Office扩展名与实际压缩包内容不符');
  let eocd = -1;
  for (let at = buffer.length - 22; at >= Math.max(0, buffer.length - 65_557); at--) {
    if (buffer.readUInt32LE(at) === 0x06054b50 && at + 22 + buffer.readUInt16LE(at + 20) === buffer.length) { eocd = at; break; }
  }
  if (eocd < 0) throw new TeachingDocumentError('invalid_file', '不是有效的Office文档');
  const count = buffer.readUInt16LE(eocd + 10);
  const size = buffer.readUInt32LE(eocd + 12);
  let at = buffer.readUInt32LE(eocd + 16);
  if (buffer.readUInt16LE(eocd + 4) || buffer.readUInt16LE(eocd + 6)
      || buffer.readUInt16LE(eocd + 8) !== count || !count || count > DOCUMENT_LIMITS.maxArchiveEntries
      || count === 0xffff || at + size !== eocd) {
    throw new TeachingDocumentError('limit_exceeded', 'Office压缩包条目过多或结构不支持');
  }
  let total = 0;
  const names = new Set<string>();
  for (let index = 0; index < count; index++) {
    if (at + 46 > eocd || buffer.readUInt32LE(at) !== 0x02014b50) throw new TeachingDocumentError('invalid_file', 'Office压缩包目录损坏');
    const flags = buffer.readUInt16LE(at + 8);
    const method = buffer.readUInt16LE(at + 10);
    const original = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28);
    const next = at + 46 + nameLength + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
    if (next > eocd) throw new TeachingDocumentError('invalid_file', 'Office压缩包条目损坏');
    const name = buffer.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    if ((flags & 1) || ![0, 8].includes(method)) throw new TeachingDocumentError('invalid_file', '不接收加密或特殊压缩的Office文档');
    if (name.includes('\\') || name.startsWith('/') || name.includes('\0') || name.split('/').includes('..') || names.has(name)) {
      throw new TeachingDocumentError('invalid_file', 'Office文档包含无效或重复的文件路径');
    }
    names.add(name);
    if (/vbaProject|\/embeddings\/|activeX\//i.test(name)) throw new TeachingDocumentError('invalid_file', 'Office文档包含宏或嵌入程序，请另存普通文档');
    total += original;
    if (original > DOCUMENT_LIMITS.maxArchiveEntryBytes || total > DOCUMENT_LIMITS.maxArchiveBytes) {
      throw new TeachingDocumentError('limit_exceeded', 'Office文档解压内容超过限制');
    }
    const local = buffer.readUInt32LE(at + 42);
    if (local + 30 > eocd || buffer.readUInt32LE(local) !== 0x04034b50 || (buffer.readUInt16LE(local + 6) & 1)) {
      throw new TeachingDocumentError('invalid_file', 'Office压缩包文件头损坏或已加密');
    }
    const localNameLength = buffer.readUInt16LE(local + 26);
    const localName = buffer.subarray(local + 30, local + 30 + localNameLength).toString('utf8');
    const compressed = buffer.readUInt32LE(at + 20);
    const payload = local + 30 + localNameLength + buffer.readUInt16LE(local + 28);
    if (localName !== name || payload + compressed > buffer.readUInt32LE(eocd + 16)
        || buffer.readUInt16LE(local + 8) !== method) {
      throw new TeachingDocumentError('invalid_file', 'Office压缩包条目与目录不一致');
    }
    at = next;
  }
  if (at !== eocd) throw new TeachingDocumentError('invalid_file', 'Office压缩包目录不完整');
}

export function readOfficeArchive(buffer: Buffer): Map<string, string> {
  assertCentralDirectory(buffer);
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(buffer, { filter: ({ name }) => name.endsWith('.xml') || name.endsWith('.rels') });
  } catch {
    throw new TeachingDocumentError('invalid_file', 'Office文档损坏，解压失败');
  }
  const result = new Map<string, string>();
  for (const [name, data] of Object.entries(files)) {
    if (data.length > DOCUMENT_LIMITS.maxArchiveEntryBytes) throw new TeachingDocumentError('limit_exceeded', 'Office文档内容超过限制');
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); }
    catch { throw new TeachingDocumentError('invalid_file', 'Office文档不是有效的UTF-8 XML'); }
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new TeachingDocumentError('invalid_file', 'Office文档包含不支持的XML实体');
    if (name.endsWith('.rels')) {
      const nodes = parseOfficeXml(text);
      visitXml(nodes, (tag, _children, attributes) => {
        if (tag.endsWith('Relationship') && String(attributes['@_TargetMode'] ?? '').toLowerCase() === 'external') {
          throw new TeachingDocumentError('invalid_file', 'Office文档包含外部链接，请移除后上传');
        }
      });
    }
    result.set(name, text);
  }
  return result;
}

export function visitXml(nodes: XmlNode[], fn: (tag: string, children: XmlNode[], attributes: XmlNode) => void): void {
  for (const node of nodes) for (const [tag, value] of Object.entries(node)) {
    if (tag === ':@' || tag === '#text' || !Array.isArray(value)) continue;
    fn(tag, value as XmlNode[], (node[':@'] ?? {}) as XmlNode);
    visitXml(value as XmlNode[], fn);
  }
}

export function xmlText(nodes: XmlNode[]): string {
  let result = '';
  for (const node of nodes) {
    if (typeof node['#text'] === 'string') result += node['#text'];
    for (const [tag, value] of Object.entries(node)) {
      if (!Array.isArray(value)) continue;
      if (/(^|:)(br|cr)$/.test(tag)) result += '\n';
      else if (/(^|:)tab$/.test(tag)) result += '\t';
      else if (/(^|:)(instrText|del)$/.test(tag)) continue;
      else result += xmlText(value as XmlNode[]) + (/(^|:)p$/.test(tag) ? '\n' : '');
    }
  }
  return result;
}
