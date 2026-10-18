import { describe, expect, it, vi } from 'vitest';
import { unzipSync } from 'fflate';
import { XMLValidator } from 'fast-xml-parser';
import { exportTeachingDocument } from '../../src/features/teaching-documents/index.js';
import { mathOmml, mathSvg, splitMathSegments } from '../../src/features/teaching-documents/math-export.js';

describe('local math export without external services', () => {
  it('converts fractions, roots, scripts and matrices into real editable OMML', () => {
    const formula = mathOmml('R=\\frac{U}{I}+\\sqrt{x_1^2}+\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}', true);
    expect(formula).toContain('<m:f><m:num>');
    expect(formula).toContain('<m:rad>');
    expect(formula).toContain('<m:sSubSup>');
    expect(formula).toContain('<m:m><m:mr>');
    expect(XMLValidator.validate(`<root xmlns:m="urn:math">${formula}</root>`)).toBe(true);
  });

  it('creates self-contained vector formulas and separates inline/display delimiters', () => {
    const vector = mathSvg('v=\\frac{s}{t}+\\sum_{i=1}^{n} x_i', true);
    expect(vector.svg).toContain('<path');
    expect(vector.svg).not.toContain('<image');
    expect(vector.svg).not.toContain('href=');
    expect(vector.width).toBeGreaterThan(10);
    expect(vector.height).toBeGreaterThan(12);
    expect(splitMathSegments('速度$v=s/t$；\\[x^2\\]')).toMatchObject([
      { kind: 'text', text: '速度' }, { kind: 'math', text: 'v=s/t', display: false },
      { kind: 'text', text: '；' }, { kind: 'math', text: 'x^2', display: true },
    ]);
  });

  it('places OMML in table cells and joins multi-line display math', async () => {
    const output = await exportTeachingDocument({ title: '数学排版验收', markdown: '| 内容 | 表达式 |\n| --- | --- |\n| 电阻 | $R=\\frac{U}{I}$ |\n\n$$\na=\\sqrt{x^2+y^2}\n$$' }, 'docx');
    const xml = new TextDecoder().decode(unzipSync(output.buffer)['word/document.xml']);
    expect(xml).toContain('<w:tbl>');
    expect(xml.match(/<m:oMath>/g)).toHaveLength(2);
    expect(xml).toContain('<m:rad>');
    expect(output.warnings).toEqual([]);
  });

  it('keeps unsupported formula source visible and never fetches external resources', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network forbidden'));
    try {
      expect(() => mathSvg('\\includegraphics{https://example.test/secret}', true)).toThrow();
      expect(() => mathOmml('\\require{https://example.test/plugin}', true)).toThrow();
      const input = { title: '失败保留验收', markdown: '公式：$\\unknownCommand{x}$' };
      const docx = await exportTeachingDocument(input, 'docx');
      expect(docx.warnings.join('')).toContain('已保留对应LaTeX原文');
      expect(new TextDecoder().decode(unzipSync(docx.buffer)['word/document.xml'])).toContain('\\unknownCommand{x}');
      const pdf = await exportTeachingDocument(input, 'pdf');
      expect(pdf.warnings.join('')).toContain('已保留对应LaTeX原文');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally { fetchSpy.mockRestore(); }
  });

  it('rejects user macro definitions and keeps unknown commands unavailable in later formulas', () => {
    expect(() => mathOmml('\\def\\velocity{v}\\velocity', true)).toThrow('invalid formula');
    expect(() => mathOmml('\\velocity', true)).toThrow('invalid formula');
  });
});
