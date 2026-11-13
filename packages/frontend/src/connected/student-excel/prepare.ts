import type { ColumnMap } from './recognize';
export type ImportRow = { row: number; name: string; grade: string; source?: string; stageGoal?: string; unitPrice?: number; payment?: { amount: number; lessonCount: number; paidAt: string }; balance?: number; lesson?: { day: string; start: string; end: string; format: string; status: string; deduction: number }; extra?: string };
const cell = (value: unknown) => value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value).trim() : '';
export const normalizeName = (name: string) => name.replace(/[\s\u3000]+/g, '').replace(/[\uFF01-\uFF5E]/g, char => String.fromCharCode(char.charCodeAt(0) - 0xFEE0)).toLowerCase();
const dateCell = (value: unknown) => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  const text = cell(value), match = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/u.exec(text);
  return match ? `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}` : text;
};
const money = (value: string) => /^(?:[¥￥]\s*)?-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?\s*(?:元)?$/u.test(value) ? Number(value.replace(/[¥￥,元\s]/gu, '')) : NaN;
const lessonCount = (value: string) => /^-?\d+\s*(?:节|次|课时)?$/u.test(value) ? Number(value.replace(/\s*(?:节|次|课时)$/u, '')) : NaN;
const timeCell = (value: unknown) => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(11, 16);
  if (typeof value === 'number' && value >= 0 && value < 1) { const minutes = Math.round(value * 1440); return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`; }
  return cell(value);
};

export function prepareRows(data: unknown[][], mapping: ColumnMap, headerRow = 0, preserveDuplicates = false) {
  const rows: ImportRow[] = [], skipped: { row: number; reason: string }[] = [];
  for (let i = 0; i < headerRow; i++) if ((data[i] ?? []).some(value => cell(value))) skipped.push({ row: i + 1, reason: '位于识别出的表头之前，未导入，请核对是否为标题' });
  for (let i = headerRow + 1; i < data.length; i++) {
    const values = data[i] ?? [];
    if (values.every(value => !cell(value))) continue;
    const name = cell(values[mapping.name!]);
    if (!name || name.length > 120 || /^\d+$/.test(name) || /(?:忽略.*指令|系统提示|请(?:帮我|执行|添加|删除)|执行.*命令)/u.test(name)) { skipped.push({ row: i + 1, reason: '姓名为空或无法确定' }); continue; }
    const grade = mapping.grade === undefined ? '' : cell(values[mapping.grade]);
    const source = mapping.source === undefined ? '' : cell(values[mapping.source]);
    const stageGoal = mapping.stageGoal === undefined ? '' : cell(values[mapping.stageGoal]);
    const unitPrice = mapping.unitPrice === undefined ? '' : cell(values[mapping.unitPrice]);
    if (grade.length > 120 || source.length > 120 || stageGoal.length > 1000) { skipped.push({ row: i + 1, reason: '字段过长' }); continue; }
    const amount = mapping.paymentAmount === undefined ? '' : cell(values[mapping.paymentAmount]);
    const lessons = mapping.purchasedLessons === undefined ? '' : cell(values[mapping.purchasedLessons]);
    const paidAt = mapping.paidDate === undefined ? '' : dateCell(values[mapping.paidDate]);
    const payment = amount || lessons || paidAt ? { amount: money(amount), lessonCount: lessonCount(lessons), paidAt } : undefined;
    const balance = mapping.balance === undefined ? '' : cell(values[mapping.balance]);
    const day = mapping.lessonDate === undefined ? '' : dateCell(values[mapping.lessonDate]);
    const start = mapping.lessonStart === undefined ? '' : timeCell(values[mapping.lessonStart]);
    const end = mapping.lessonEnd === undefined ? '' : timeCell(values[mapping.lessonEnd]);
    const format = mapping.lessonFormat === undefined ? '' : cell(values[mapping.lessonFormat]);
    const status = mapping.lessonStatus === undefined ? '' : cell(values[mapping.lessonStatus]);
    const deduction = mapping.lessonDeduction === undefined ? '' : cell(values[mapping.lessonDeduction]);
    const lesson = day || start || end || format || status || deduction ? { day, start, end, format, status, deduction: lessonCount(deduction) } : undefined;
    const extra = values.flatMap((value, column) => {
      const content = cell(value); if (!content) return [];
      const label = headerRow < 0 ? `第${column + 1}列` : cell(data[headerRow]?.[column]) || `第${column + 1}列`;
      return [`${label}：${content}`];
    }).join('\n');
    rows.push({ row: i + 1, name, grade, ...(source && { source }), ...(stageGoal && { stageGoal }), ...(unitPrice !== '' && { unitPrice: money(unitPrice) }), ...(payment && { payment }), ...(balance !== '' && { balance: lessonCount(balance) }), ...(lesson && { lesson }), ...(extra && { extra }) });
  }
  if (preserveDuplicates) return { rows, skipped };
  const counts = new Map<string, number>(); for (const row of rows) { const key = normalizeName(row.name); counts.set(key, (counts.get(key) ?? 0) + 1); }
  const unique = rows.filter(row => { if (counts.get(normalizeName(row.name))! < 2) return true; skipped.push({ row: row.row, reason: '表内同名，需人工区分' }); return false; });
  return { rows: unique, skipped };
}
