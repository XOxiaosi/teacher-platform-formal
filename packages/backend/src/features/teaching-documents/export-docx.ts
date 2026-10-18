import { zipSync, strToU8 } from 'fflate';
import { exportBlocks, xmlEscape } from './export-blocks.js';
import { mathOmml, splitMathSegments } from './math-export.js';
import type { TeachingDocumentExportInput } from './types.js';

function run(text: string, warnings: string[]): string {
  return splitMathSegments(text).map(segment => {
    if (segment.kind === 'math') {
      try { return mathOmml(segment.text, segment.display); }
      catch {
        const warning = '部分公式暂不支持转换，已保留对应LaTeX原文，请核对后编辑。';
        if (!warnings.includes(warning)) warnings.push(warning);
      }
    }
    const plain = segment.kind === 'math' ? segment.raw : segment.text;
    return plain.split('\n').map((line, index) => `${index ? '<w:r><w:br/></w:r>' : ''}<w:r><w:t xml:space="preserve">${xmlEscape(line)}</w:t></w:r>`).join('');
  }).join('');
}

export function createTeachingDocx(input: TeachingDocumentExportInput, warnings: string[]): Buffer {
  const paragraph = (text: string, heading?: number) => `<w:p>${heading ? `<w:pPr><w:pStyle w:val="Heading${Math.min(heading, 3)}"/></w:pPr>` : ''}${run(text, warnings)}</w:p>`;
  const blocks = exportBlocks(input.markdown).map(block => {
    if (block.kind !== 'table') return paragraph(block.text, block.kind === 'heading' ? block.level : undefined);
    return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(side => `<w:${side} w:val="single" w:sz="4" w:color="999999"/>`).join('')}</w:tblBorders></w:tblPr>${block.rows.map((row, index) => `<w:tr>${index === 0 ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${row.map(cell => `<w:tc><w:tcPr><w:tcW w:w="${Math.floor(9000 / row.length)}" w:type="dxa"/></w:tcPr>${paragraph(cell)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`;
  });
  const body = [paragraph(input.title, 1), ...warnings.map(warning => paragraph(`导出说明：${warning}`)), ...blocks].join('');
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1100" w:bottom="1100" w:left="1100" w:right="1100"/></w:sectPr></w:body></w:document>`;
  const types = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>';
  const rootRels = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
  const documentRels = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>';
  const styles = '<?xml version="1.0"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="Microsoft YaHei"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120"/></w:pPr></w:pPrDefault></w:docDefaults>' + [1, 2, 3].map((level) => `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:pPr><w:keepNext/><w:spacing w:before="220" w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="${36 - level * 4}"/></w:rPr></w:style>`).join('') + '</w:styles>';
  return Buffer.from(zipSync({
    '[Content_Types].xml': strToU8(types), '_rels/.rels': strToU8(rootRels),
    'word/document.xml': strToU8(document), 'word/_rels/document.xml.rels': strToU8(documentRels),
    'word/styles.xml': strToU8(styles),
  }, { level: 6 }));
}
