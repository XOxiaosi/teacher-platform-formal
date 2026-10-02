import { createContext, useContext, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { getFeedbackDetail, replyToFeedback, type FeedbackBoardItem } from '../api/adminFeedback';
import { formatDateTime } from '../shared/date-format';

type Draft = { text: string; requestKey: string };
const DraftContext = createContext<{ drafts: Record<string, Draft>; set: (id: string, value?: Draft) => void } | null>(null);
/** Board lifetime only: state survives list reloads but never persists on a shared device. */
export function FeedbackReplyDraftProvider({ children }: { children: ReactNode }) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  return <DraftContext.Provider value={{ drafts, set: (id, value) => setDrafts(old => {
    const next = { ...old }; if (value) next[id] = value; else delete next[id]; return next;
  }) }}>{children}</DraftContext.Provider>;
}
export function FeedbackReplyEditor({ item, onSaved }: { item: FeedbackBoardItem; onSaved: (item: FeedbackBoardItem) => void }) {
  const context = useContext(DraftContext);
  const [initialKey] = useState(() => crypto.randomUUID());
  const { text, requestKey } = context?.drafts[item.id] ?? { text: '', requestKey: initialKey };
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [notice, setNotice] = useState(''); const lock = useRef(false);
  async function submit(event: FormEvent) {
    event.preventDefault(); if (lock.current || !text.trim()) return;
    lock.current = true; setBusy(true); setError('');
    try {
      const result = await replyToFeedback({ requirementId: item.id, expectedUpdatedAt: item.updatedAtTs, body: text, requestKey });
      onSaved(result); context?.set(item.id); setNotice('回复已保存，教师可查看。');
    } catch (failure) {
      setError(`回复未确认成功：${failure instanceof Error ? failure.message : '服务暂不可用'}。输入已保留；请点击“重新加载此问题”核对状态，再重试。`);
    } finally { lock.current = false; setBusy(false); }
  }
  async function reload() {
    if (lock.current) return; lock.current = true; setBusy(true);
    try { onSaved(await getFeedbackDetail(item.id)); setError(''); setNotice('已重新加载问题，未发送的回复仍保留。'); }
    catch (failure) { setError(failure instanceof Error ? failure.message : '读取失败，请稍后重试'); }
    finally { lock.current = false; setBusy(false); }
  }
  return <section aria-label="平台回复">
    <h3>平台回复</h3>
    {item.attachmentExcerpt && <div><b>教师自选片段</b><p className="feedback-verbatim">{item.attachmentExcerpt}</p></div>}
    {(item.replies ?? []).map(reply => <div key={reply.id}><time dateTime={reply.createdAtTs}>{formatDateTime(reply.createdAtTs)}</time><p className="feedback-verbatim">{reply.body}</p></div>)}
    <form onSubmit={event => void submit(event)}>
      <label htmlFor={`reply-${item.id}`}>回复内容</label>
      <textarea id={`reply-${item.id}`} value={text} maxLength={4000} disabled={busy} onChange={event => { context?.set(item.id, { text: event.target.value, requestKey: crypto.randomUUID() }); setNotice(''); }} />
      <p className="muted">回复仅对提交该问题的教师可见，发送后保留历史。</p>
      <button type="submit" className="primary-action" disabled={busy || !text.trim()}>{busy ? '正在发送…' : '发送回复'}</button>
      <button type="button" className="secondary-action" disabled={busy} onClick={() => void reload()}>重新加载此问题</button>
      {error && <p role="alert" className="admin-error">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </form>
  </section>;
}
