import { useState } from 'react';
import { previewImport, confirmImport, type ImportPreview } from '../api/privacy-import';
import { Card, CardContent } from './ui/card';

export function DataImportPanel({ onImported }: { onImported?: () => Promise<void> } = {}) {
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [done, setDone] = useState(false);
  async function inspect(file: File | undefined) {
    setPreview(null); setMessage(''); setDone(false);
    if (!file) return;
    if (file.size > 1024 * 1024 * 1024) { setMessage('请选择不超过 1 GiB 的数据包。'); return; }
    setBusy(true);
    try { setPreview(await previewImport(file)); }
    catch (error) { setMessage(error instanceof Error ? error.message : '数据包检查失败'); }
    finally { setBusy(false); }
  }
  async function restore() {
    if (!preview) return;
    setBusy(true); setMessage('');
    try {
      const result = await confirmImport(preview.token); setDone(true); setMessage(result.alreadyImported ? '这份数据包已经恢复，无需重复导入。' : '导入完成，学生、排期和教学记录已保存。');
      try { await onImported?.(); } catch { setMessage('导入已完成并保存，但页面刷新失败。请刷新页面查看，无需重复导入。'); }
    }
    catch (error) { setMessage(error instanceof Error ? error.message : '导入未完成，请保留数据包重试'); }
    finally { setBusy(false); }
  }
  return <Card className="white-card settings-form"><CardContent><section className="data-import-panel" aria-label="恢复数据包">
    <h2>导入数据包</h2>
    <p>将本平台导出的可读或加密 ZIP 数据包恢复到空工作台。加密包需要服务器具备原密钥，并对当前账号和这份包授权；先检查内容，再由你确认导入。</p>
    <label>选择数据包（最大 1 GiB）<input type="file" accept=".zip,application/zip" disabled={busy} onChange={event => { void inspect(event.target.files?.[0]); event.target.value = ''; }} /></label>
    {busy && <p role="status">正在处理，请保持页面打开…</p>}
    {preview && !done && <div className="data-import-preview">
      <p>导出时间：{new Date(preview.summary.exportedAt).toLocaleString('zh-CN')}</p>
      <p>学生 {preview.summary.students} 名 · 排期 {preview.summary.schedules} 条 · 缴费 {preview.summary.payments} 条 · 课程 {preview.summary.lessons} 条 · 学生记录 {preview.summary.records} 条 · 家长反馈 {preview.summary.feedback} 条 · 媒体 {preview.summary.media} 项</p>
      <p>恢复教学业务、对话历史和原有媒体。保留当前账号与密码；不恢复 API 密钥、渠道连接、平台用量与费用记录、问题反馈及回复。历史任务不会自动恢复执行，待确认操作将失效。</p>
      {preview.state === 'not_empty' ? <p role="alert">当前工作台已有业务记录。请使用新的空账号恢复，以免覆盖已有学生资料和课时账目。</p>
        : preview.state === 'imported' ? <p role="status">这份数据包已经导入，无需重复恢复。</p>
          : <button className="button primary" disabled={busy} onClick={() => void restore()}>确认导入到当前空工作台</button>}
    </div>}
    {message && <p role="status">{message}</p>}
    {done && <a href="#/students">查看我的学生</a>}
  </section></CardContent></Card>;
}
