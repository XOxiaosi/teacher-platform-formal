export type ExportBlock = { kind: 'heading' | 'paragraph'; text: string; level?: number }
  | { kind: 'table'; rows: string[][] };

export function plainInline(value: string): string {
  return value.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '[图片：$1；$2]')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1（$2）')
    .replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1')
    .replace(/<br\s*\/?>/gi, '\n');
}

function splitCells(line: string): string[] {
  const content = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return content.split(/(?<!\\)\|/).map(cell => plainInline(cell.trim().replace(/\\\|/g, '|')));
}

/** Deliberately constrained Markdown. No HTML, remote images, scripts or external resources execute. */
export function exportBlocks(markdown: string): ExportBlock[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ExportBlock[] = [];
  let code = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (/^\s*```/.test(line)) { code = !code; continue; }
    if (!code && (/^\s*\$\$/.test(line) || /^\s*\\\[/.test(line))) {
      const delimiter = /^\s*\$\$/.test(line) ? '$$' : '\\]';
      const parts = [line];
      const firstStart = line.indexOf(delimiter === '$$' ? '$$' : '\\[') + 2;
      if (!line.slice(firstStart).includes(delimiter)) {
        while (index + 1 < lines.length) {
          const next = lines[++index];
          parts.push(next);
          if (next.includes(delimiter)) break;
        }
      }
      blocks.push({ kind: 'paragraph', text: parts.join('\n') });
      continue;
    }
    if (!code && index + 1 < lines.length && /^\s*\|?\s*:?-{3,}/.test(lines[index + 1]) && line.includes('|')) {
      const rows = [splitCells(line)];
      index += 2;
      while (index < lines.length && lines[index].includes('|') && lines[index].trim()) rows.push(splitCells(lines[index++]));
      index--;
      const width = Math.max(...rows.map(row => row.length));
      if (width > 12) { blocks.push(...rows.map(row => ({ kind: 'paragraph' as const, text: row.join(' | ') }))); continue; }
      blocks.push({ kind: 'table', rows: rows.map(row => Array.from({ length: width }, (_, at) => row[at] ?? '')) });
      continue;
    }
    const heading = !code && /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) blocks.push({ kind: 'heading', text: plainInline(heading[2]), level: heading[1].length });
    else blocks.push({ kind: 'paragraph', text: code ? line : plainInline(line) });
  }
  return blocks;
}

export function xmlEscape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

export function exportWarnings(markdown: string): string[] {
  const warnings: string[] = [];
  if (/!\[/.test(markdown)) warnings.push('图片以说明和地址保留，未下载外部图片。');
  if (/<[^>]+>/.test(markdown.replace(/<br\s*\/?>/gi, ''))) warnings.push('HTML以文字保留，不执行脚本或加载外部资源。');
  return warnings;
}
