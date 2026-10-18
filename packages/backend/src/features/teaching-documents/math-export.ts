import { mathjax } from 'mathjax-full/js/mathjax.js';
import { TeX } from 'mathjax-full/js/input/tex.js';
import { SVG } from 'mathjax-full/js/output/svg.js';
import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js';
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js';
import { SerializedMmlVisitor } from 'mathjax-full/js/core/MmlTree/SerializedMmlVisitor.js';
import { STATE } from 'mathjax-full/js/core/MathItem.js';
import type { MmlNode } from 'mathjax-full/js/core/MmlTree/MmlNode.js';
import 'mathjax-full/js/input/tex/ams/AmsConfiguration.js';
import { parseOfficeXml, xmlText, type XmlNode } from './safe-office-archive.js';
import { xmlEscape } from './export-blocks.js';

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);

export type MathSegment = { kind: 'text'; text: string } | { kind: 'math'; text: string; raw: string; display: boolean };

export function splitMathSegments(value: string): MathSegment[] {
  const pattern = /\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\$(?:\\.|[^$\\\n])+\$|\\\([\s\S]*?\\\)/g;
  const result: MathSegment[] = [];
  let start = 0;
  for (const match of value.matchAll(pattern)) {
    const index = match.index!;
    if (index > start) result.push({ kind: 'text', text: value.slice(start, index) });
    const raw = match[0];
    const display = raw.startsWith('$$') || raw.startsWith('\\[');
    const edge = display || raw.startsWith('\\(') ? 2 : 1;
    result.push({ kind: 'math', text: raw.slice(edge, -edge).trim(), raw, display });
    start = index + raw.length;
  }
  if (start < value.length || !result.length) result.push({ kind: 'text', text: value.slice(start) });
  return result;
}

function createMathDocument(tex: string) {
  if (!tex || tex.length > 5000 || /\\(?:href|url|includegraphics|require|html|class|style|cssId)\b/.test(tex)) throw new Error('unsupported or oversized formula');
  // Fresh TeX state for every formula prevents macros or labels leaking across teachers/documents.
  return mathjax.document('', {
    InputJax: new TeX({ packages: ['base', 'ams'], maxBuffer: 5000, maxMacros: 1000 }),
    OutputJax: new SVG({ fontCache: 'none' }),
  });
}

export function mathSvg(tex: string, display: boolean): { svg: string; width: number; height: number } {
  const document = createMathDocument(tex);
  const html = adaptor.outerHTML(document.convert(tex, { display }));
  if (html.includes('data-mml-node="merror"') || html.includes('<merror')) throw new Error('invalid formula');
  const match = /<svg\b[\s\S]*<\/svg>/.exec(html);
  if (!match || match[0].length > 2_000_000) throw new Error('formula SVG unavailable');
  // Unknown glyph fallback would require system fonts. Preserve the source explicitly instead of exporting missing glyphs.
  if (/<text\b/.test(match[0])) throw new Error('formula contains glyphs unavailable as vectors');
  const viewBox = /viewBox="([^"]+)"/.exec(match[0])?.[1].split(/\s+/).map(Number);
  if (!viewBox || viewBox.length !== 4 || !viewBox.every(Number.isFinite) || viewBox[2] <= 0 || viewBox[3] <= 0) throw new Error('formula dimensions unavailable');
  return { svg: match[0], width: viewBox[2] / 1000 * 12, height: viewBox[3] / 1000 * 12 };
}

function ommlChildren(nodes: XmlNode[]): string { return nodes.map(ommlNode).join(''); }

function ommlNode(node: XmlNode): string {
  const entry = Object.entries(node).find(([tag, value]) => tag !== ':@' && Array.isArray(value));
  if (!entry) return '';
  const [tag, value] = entry;
  const children = value as XmlNode[];
  const elements = children.filter(child => Object.keys(child).some(key => key !== ':@' && key !== '#text'));
  const content = () => ommlChildren(children);
  const at = (index: number) => elements[index] ? ommlNode(elements[index]) : '';
  if (['math', 'mrow', 'TeXAtom', 'mstyle', 'mpadded', 'semantics'].includes(tag)) return content();
  if (['mi', 'mn', 'mo', 'mtext', 'ms'].includes(tag)) return `<m:r><m:t xml:space="preserve">${xmlEscape(xmlText(children))}</m:t></m:r>`;
  if (tag === 'mspace' || tag === 'annotation') return '';
  if (tag === 'mfrac') return `<m:f><m:num>${at(0)}</m:num><m:den>${at(1)}</m:den></m:f>`;
  if (tag === 'msqrt') return `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${content()}</m:e></m:rad>`;
  if (tag === 'mroot') return `<m:rad><m:deg>${at(1)}</m:deg><m:e>${at(0)}</m:e></m:rad>`;
  if (tag === 'msup') return `<m:sSup><m:e>${at(0)}</m:e><m:sup>${at(1)}</m:sup></m:sSup>`;
  if (tag === 'msub') return `<m:sSub><m:e>${at(0)}</m:e><m:sub>${at(1)}</m:sub></m:sSub>`;
  if (tag === 'msubsup') return `<m:sSubSup><m:e>${at(0)}</m:e><m:sub>${at(1)}</m:sub><m:sup>${at(2)}</m:sup></m:sSubSup>`;
  if (tag === 'mover' || tag === 'munder') {
    const limits = tag === 'mover' ? 'limUpp' : 'limLow';
    return `<m:${limits}><m:e>${at(0)}</m:e><m:lim>${at(1)}</m:lim></m:${limits}>`;
  }
  if (tag === 'munderover') return `<m:limUpp><m:e><m:limLow><m:e>${at(0)}</m:e><m:lim>${at(1)}</m:lim></m:limLow></m:e><m:lim>${at(2)}</m:lim></m:limUpp>`;
  if (tag === 'mtable') return `<m:m>${content()}</m:m>`;
  if (tag === 'mtr' || tag === 'mlabeledtr') return `<m:mr>${content()}</m:mr>`;
  if (tag === 'mtd') return `<m:e>${content()}</m:e>`;
  throw new Error(`unsupported MathML element ${tag}`);
}

export function mathOmml(tex: string, display: boolean): string {
  const document = createMathDocument(tex);
  const root = document.convert(tex, { display, end: STATE.COMPILED }) as MmlNode;
  const mml = new SerializedMmlVisitor().visitTree(root);
  if (mml.includes('<merror')) throw new Error('invalid formula');
  const result = ommlChildren(parseOfficeXml(mml));
  if (!result) throw new Error('empty formula');
  return `<m:oMath>${result}</m:oMath>`;
}
