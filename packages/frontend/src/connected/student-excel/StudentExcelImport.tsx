import { useRef, useState } from 'react';
import readXlsxFile from 'read-excel-file/browser';
import { Button } from '@/components/ui/button';
import { workspaceCommand } from '../workspace-api';
import { normalizeName, prepareRows, type ImportRow } from './prepare';
import { recognizeColumns } from './recognize';

type Outcome = { row: number; status: 'created' | 'duplicate' | 'invalid'; unitPrice?: 'created' | 'invalid'; payment?: 'created' | 'invalid'; lesson?: 'created' | 'invalid'; balance?: 'created' | 'matched' | 'invalid' | 'mismatch'; extra?: 'created' | 'invalid' };
type SheetIssue = { sheet: string; row?: number; reason: string };
type PendingRow = ImportRow & { sheet: string };
type Receipt = { name: string; grade: string; payment?: Outcome['payment']; lesson?: Outcome['lesson']; balance?: Outcome['balance'] };
const str = (value: unknown) => value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value).trim() : '';
const digest = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))).map(x => x.toString(16).padStart(2, '0')).join('');
const groupKey = (row: PendingRow) => row.lesson?.format === '小班' && row.lesson.day && row.lesson.start && row.lesson.end ? JSON.stringify([row.lesson.day, row.lesson.start, row.lesson.end]) : null;

export function StudentExcelImport({ teacherId, onImported, onBusyChange, onViewStudents }: { teacherId: string; onImported: () => Promise<void>; onBusyChange?: (busy: boolean) => void; onViewStudents?: () => void }) {
  const [busy, setBusy] = useState(false), [status, setStatus] = useState(''), [issues, setIssues] = useState<SheetIssue[]>([]), [receipts, setReceipts] = useState<Receipt[]>([]);
  const input = useRef<HTMLInputElement>(null);
  async function importFile(file: File) {
    if (busy) return;
    setBusy(true); onBusyChange?.(true); setStatus('正在读取 Excel 表格…'); setIssues([]); setReceipts([]);
    const problems: SheetIssue[] = [], saved: Receipt[] = []; let created = 0, total = 0;
    try {
      if (!file.name.toLowerCase().endsWith('.xlsx')) throw new Error('请选择 .xlsx 格式的 Excel 文件。');
      if (file.size > 5 * 1024 * 1024) throw new Error('文件超过 5 MB，请拆分后导入。');
      const sheets = await readXlsxFile(file);
      if (!sheets.length || sheets.length > 20) throw new Error('表格为空或工作表超过 20 个，请拆分后重试。');
      const pending: PendingRow[] = [], uncertainSheets = new Set<string>();
      for (const sheet of sheets) {
        if (!sheet.data.length) continue;
        if (sheet.data.length > 10001) throw new Error('单个工作表超过 10000 行，请拆分后重试。');
        const preview = sheet.data.slice(0, 8).map(row => row.map(value => str(value).slice(0, 120)));
        if (!preview.some(row => row.some(Boolean))) { uncertainSheets.add(sheet.sheet); problems.push({ sheet: sheet.sheet, reason: '前几行没有可识别的内容，未导入该工作表' }); continue; }
        if (preview.some(row => row.length > 100)) { uncertainSheets.add(sheet.sheet); problems.push({ sheet: sheet.sheet, reason: '列数超过 100，未导入该工作表' }); continue; }
        setStatus(`AI 正在识别「${sheet.sheet}」的表格结构…`);
        let recognized;
        try { recognized = await recognizeColumns(teacherId, preview); }
        catch { uncertainSheets.add(sheet.sheet); problems.push({ sheet: sheet.sheet, reason: '表格结构未能识别，未导入该工作表' }); continue; }
        const { columns: mapping, headerRow } = recognized;
        const headings = headerRow < 0 ? [] : preview[headerRow];
        const unused = headings.filter((heading, index) => heading && !Object.values(mapping).includes(index));
        if (unused.length) problems.push({ sheet: sheet.sheet, reason: `以下列保留为学生待核对资料，不会自动写入专门字段或账本：${unused.join('、')}` });
        const prepared = prepareRows(sheet.data, mapping, headerRow, true);
        if (prepared.skipped.some(item => item.reason === '姓名为空或无法确定' || item.reason === '字段过长')) uncertainSheets.add(sheet.sheet);
        pending.push(...prepared.rows.map(row => ({ ...row, sheet: sheet.sheet })));
        problems.push(...prepared.skipped.map(row => ({ sheet: sheet.sheet, ...row })));
      }
      const counts = new Map<string, number>(); for (const row of pending) { const key = normalizeName(row.name); counts.set(key, (counts.get(key) ?? 0) + 1); }
      const blockedGroups = new Set(pending.filter(row => counts.get(normalizeName(row.name)) !== 1 || uncertainSheets.size > 0).map(groupKey).filter((key): key is string => Boolean(key)));
      const unique = pending.filter(row => { if (counts.get(normalizeName(row.name)) === 1) return true; problems.push({ sheet: row.sheet, row: row.row, reason: '表格中同名，需人工区分' }); return false; });
      const groupSizes = new Map<string, number>(); for (const row of unique) { const key = groupKey(row); if (key) groupSizes.set(key, (groupSizes.get(key) ?? 0) + 1); }
      for (const row of unique) {
        const key = groupKey(row);
        if (key && (blockedGroups.has(key) || (groupSizes.get(key) ?? 0) > 10)) {
          problems.push({ sheet: row.sheet, row: row.row, reason: '小班成员无法完整确认，未导入该课次' });
          delete row.lesson;
        }
      }
      total = unique.length;
      const grouped = new Map<string, PendingRow[]>(), units: PendingRow[][] = [];
      for (const row of unique) { const key = groupKey(row); if (!key) units.push([row]); else if (grouped.has(key)) grouped.get(key)!.push(row); else { const unit = [row]; grouped.set(key, unit); units.push(unit); } }
      const batches: PendingRow[][] = []; for (const unit of units) { const tail = batches.at(-1); if (tail && tail.length + unit.length <= 10) tail.push(...unit); else batches.push([...unit]); }
      let completed = 0;
      for (const batch of batches) {
        const rows = batch.map(({ sheet: _sheet, ...row }) => row);
        const key = await digest(JSON.stringify({ teacherId, rows }));
        completed += batch.length; setStatus(`正在保存学生资料（${completed} / ${unique.length}）…`);
        const outcomes = await workspaceCommand('student-excel-import', { clientRequestId: `excel-${key}`, expectedTeacherId: teacherId, rows }) as Outcome[];
        if (!Array.isArray(outcomes) || outcomes.length !== batch.length) throw new Error('保存回执不完整，请先在学生名单核对，勿重复提交。');
        outcomes.forEach((outcome, index) => {
          if (outcome.status === 'created') {
            created++;
            saved.push({ name: batch[index].name, grade: batch[index].grade, payment: outcome.payment, lesson: outcome.lesson, balance: outcome.balance });
            if (outcome.unitPrice === 'invalid') problems.push({ sheet: batch[index].sheet, row: batch[index].row, reason: '课时单价格式无效，未写入单价' });
            if (outcome.payment === 'invalid') problems.push({ sheet: batch[index].sheet, row: batch[index].row, reason: '缴费金额、购买课时或日期不完整，未导入缴费' });
            if (outcome.lesson === 'invalid') problems.push({ sheet: batch[index].sheet, row: batch[index].row, reason: '上课记录不完整、存在冲突或暂不支持，未导入课次' });
            if (outcome.balance === 'invalid' || outcome.balance === 'mismatch') problems.push({ sheet: batch[index].sheet, row: batch[index].row, reason: '表格课时余额无效或与流水不一致，请核对' });
            if (outcome.extra === 'invalid') problems.push({ sheet: batch[index].sheet, row: batch[index].row, reason: '其他资料过长或格式无效，未保存为待核对资料' });
          }
          else problems.push({ sheet: batch[index].sheet, row: batch[index].row, reason: outcome.status === 'duplicate' ? '已有同名学生，未新增' : '资料无效，未新增' });
        });
      }
      if (created) await onImported();
      setIssues(problems); setReceipts(saved);
      setStatus(`已新增 ${created} 位学生。${total >= 20 ? '表格较长，请到学生名单逐项核对。' : '请核对学生名单。'}${problems.length ? `另有 ${problems.length} 项需处理，见下方。` : ''}`);
    } catch (error) {
      if (created) { try { await onImported(); } catch { /* tell the user to refresh below */ } }
      setIssues(problems); setReceipts(saved);
      setStatus(`已收到 ${created} 位学生的保存回执。${error instanceof Error ? error.message : '导入未完成。'}请先刷新学生名单核对，勿重复提交。`);
    } finally { setBusy(false); onBusyChange?.(false); if (input.current) input.current.value = ''; }
  }
  return <section aria-label="Excel 学生导入" className="student-excel-import">
    <input ref={input} hidden type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" aria-label="选择 Excel 学生表格" disabled={busy} onChange={event => { const file = event.target.files?.[0]; if (file) void importFile(file); }} />
    <p>选择 .xlsx 文件后自动识别；同名及无法识别的资料会列出。每个工作表的前几行会发送给 AI 识别结构，整理结果保存到平台。</p>
    {status && <p role="status">{status}</p>}
    {receipts.length > 0 && receipts.length < 20 && <ul aria-label="本次导入回执">{receipts.map((item, index) => <li key={index}>{item.name} · {item.grade || '年级待补全'}{item.payment === 'created' ? ' · 缴费已导入' : ''}{item.lesson === 'created' ? ' · 上课记录已导入' : ''}{item.balance === 'created' ? ' · 期初课时已导入' : ''}</li>)}</ul>}
    {issues.length > 0 && <details open><summary>需要处理（{issues.length}）</summary><ul>{issues.map((issue, index) => <li key={index}>{issue.sheet}{issue.row ? ` 第 ${issue.row} 行` : ''}：{issue.reason}</li>)}</ul></details>}
    {status && !busy && <p><a href="#/students" onClick={onViewStudents}>查看学生名单</a></p>}
    {!busy && <Button type="button" variant="outline" onClick={() => input.current?.click()}>选择 Excel 表格</Button>}
  </section>;
}
