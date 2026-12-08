import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Copy, Download, History, Pencil, X } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { MarkdownContent } from '../assistant/TurnContent';
import { contentApi, downloadContent, type ContentDocument } from './api';
import { RecognitionControls } from './RecognitionControls';
import { readQuestions } from './QuestionEditor';
import { i2QuestionType } from './i2-display';

export function ContentDetail({ document, notes: initialNotes, teacherId, currentVersion, canAnnotate, onClose, onEdit, onUpdated, children }: {
  document: ContentDocument; notes: ContentDocument[]; teacherId: string; currentVersion?: number; canAnnotate: boolean;
  onClose: () => void; onEdit: () => void; onUpdated: (row: ContentDocument) => void; children?: ReactNode;
}) {
  const [notes, setNotes] = useState(initialNotes); const [note, setNote] = useState(''); const [versions, setVersions] = useState<Array<{ version: number }>>([]);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const mounted = useRef(true); const request = useRef(0); const annotation = useRef<{ text: string; id: string; saved: boolean } | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; request.current += 1; }; }, []);
  const run = async (operation: () => Promise<void>, message = '') => {
    if (busy) return; const scope = ++request.current; setBusy(true); setError(''); setNotice('');
    try { await operation(); if (mounted.current && scope === request.current && message) setNotice(message); }
    catch (failure) { if (mounted.current && scope === request.current) setError(failure instanceof Error ? failure.message : '操作失败，请重试'); }
    finally { if (mounted.current && scope === request.current) setBusy(false); }
  };
  const body = document.payload.markdown || String(document.payload.extractedText || document.payload.description || '');
  const owned = document.teacherId === teacherId; const questions = readQuestions(document.payload.questions);
  const compact = document.kind === 'exam' && owned;
  const frozen = document.payload.frozen === true;
  const canEdit = owned && !frozen && !document.deletedAt && document.version === currentVersion;
  const canDownloadPresentation = document.kind === 'learning_report' && !document.deletedAt && Boolean(document.payload.presentation);
  const metadata = <div className="content-detail-meta">{[document.payload.subject, document.payload.grade, document.payload.school].filter(Boolean).map((value, index) => <span key={index}>{String(value)}</span>)}<span>{new Date(document.updatedAt).toLocaleDateString('zh-CN')}</span>{document.deletedAt && <span>回收站内</span>}</div>;
  return <section className="content-preview" aria-label="教学内容详情">
    <div className={`content-detail-heading ${compact ? 'content-compact-heading' : ''}`}><div><span className="content-eyebrow">{owned ? '我的内容' : '授权查看'} · 版本 {document.version}</span><h2>{document.payload.title}</h2>{compact && metadata}</div>{compact && canEdit && <Button type="button" variant="outline" onClick={onEdit}><Pencil />编辑试卷</Button>}<Button type="button" variant="ghost" size="icon" className="content-close-detail" aria-label="关闭详情" onClick={onClose}><X /></Button></div>
    {!compact && metadata}{frozen && <p role="note">此试卷来自固定题库发布版，内容和版本已冻结。可在题库交接中独立停用。</p>}{compact && !frozen && children}
    <details className={compact ? 'content-exam-secondary' : 'content-detail-expanded'} open={compact ? undefined : true}><summary>试卷正文、下载与协作</summary>
    <div className="content-detail-actions">{!compact && canEdit && <Button type="button" variant="outline" onClick={onEdit}><Pencil />编辑</Button>}{canDownloadPresentation && <Button type="button" variant="outline" disabled={busy} onClick={() => void run(() => downloadContent(document, 'pptx'), '课件下载已开始')}><Download />下载讲评课件</Button>}<details className="content-download-menu"><summary><Download aria-hidden="true" />下载</summary><div>{(['md', 'docx', 'pdf'] as const).map(format => <Button type="button" variant="ghost" key={format} disabled={busy} onClick={() => void run(() => downloadContent(document, format), '下载已开始')}>下载 {format.toUpperCase()}</Button>)}{Boolean(document.payload.fileName) && <Button type="button" variant="ghost" disabled={busy} onClick={() => void run(() => downloadContent(document, 'original'), '原件下载已开始')}>下载原件</Button>}</div></details><Button type="button" variant="ghost" disabled={busy || !body} onClick={() => void run(() => navigator.clipboard.writeText(body), '正文已复制')}><Copy />复制正文</Button></div>
    {error && <p role="alert" className="content-message error">{error}</p>}{notice && <p role="status" className="content-inline-status">{notice}</p>}
    {Array.isArray(document.payload.warnings) && document.payload.warnings.map((warning, index) => <p key={index} role="note" className="content-message">{String(warning)}</p>)}
    {document.payload.parseStatus === 'needs_ocr' && <p className="content-message">尚未识别到正文。请补充文字或完成识别后再用于生成。</p>}
    {body ? <div className="content-reading"><MarkdownContent content={body} collapseDuplicates={false} /></div> : document.kind !== 'exam' && <p className="content-empty-inline">暂无可读正文，可下载原件查看。</p>}
    {document.kind === 'exam' && (!owned || frozen) && <div className="content-table-scroll"><table className="content-table"><thead><tr><th>题号</th><th>题型</th><th>满分</th><th>知识点</th></tr></thead><tbody>{questions.map(q => <tr key={q.id}><th scope="row">{q.label || q.id}</th><td>{frozen ? i2QuestionType(q.type) : q.type}</td><td>{q.fullScore}</td><td>{q.knowledgePoints.join('、') || '—'}</td></tr>)}</tbody></table></div>}
    {owned && !document.deletedAt && /\.(pdf|png|jpe?g|webp)$/iu.test(String(document.payload.fileName || '')) && <RecognitionControls key={`${document.id}:${document.version}`} document={document} onApplied={row => { if (mounted.current) onUpdated(row); }} />}
    {owned && <details className="content-advanced"><summary><History aria-hidden="true" />历史版本</summary><Button type="button" variant="outline" disabled={busy} onClick={() => void run(async () => { const result = await contentApi.versions(document.id); if (mounted.current) setVersions((result as { items: Array<{ version: number }> }).items || []); })}>查看历史版本</Button><div className="content-version-list">{versions.map(version => <Button type="button" variant="ghost" key={version.version} disabled={busy} onClick={() => void run(async () => { const saved = await contentApi.get(document.id, version.version); if (mounted.current) onUpdated(saved); })}>查看 v{version.version}</Button>)}</div></details>}
    <details className="content-annotations"><summary>协作备注（{notes.length}）</summary>{notes.length ? <ul>{notes.map(row => <li key={row.id}>{row.payload.markdown}</li>)}</ul> : <p className="content-empty-inline">暂无备注。</p>}{!document.deletedAt && canAnnotate && <><label>添加备注<textarea rows={3} value={note} disabled={busy} onChange={event => setNote(event.target.value)} placeholder="补充核对意见或教学建议" /></label><Button type="button" variant="outline" disabled={busy || !note.trim()} onClick={() => void run(async () => {
      if (annotation.current?.text !== note) annotation.current = { text: note, id: crypto.randomUUID(), saved: false };
      const pending = annotation.current;
      if (!pending.saved) { await contentApi.annotate(document.id, note, pending.id); pending.saved = true; }
      const result = await contentApi.annotations(document.id);
      if (mounted.current) { setNotes(result.items); setNote(''); annotation.current = null; }
    }, '备注已保存')}>保存备注</Button></>}</details></details>
  </section>;
}
