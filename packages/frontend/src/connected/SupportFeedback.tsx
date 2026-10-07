import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { submitSupportFeedback, listSupportFeedback, type SupportFeedbackItem, type SupportFeedbackSubmission } from '../api/support-feedback';
import type { PreviewActions } from '../preview/PreviewApp';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

const newDraft = (): SupportFeedbackSubmission => ({ submissionKey: crypto.randomUUID(), title: '', description: '', category: 'bug_report', shareExcerpt: false, attachmentExcerpt: '' });
const statusLabels: Record<string, string> = { new: '待处理', triaged: '评估中', in_progress: '处理中', done: '已完成', archived: '已关闭' };
const message = (error: unknown) => error instanceof Error ? error.message : '服务暂不可用，请稍后重试';
const DRAFT_KEY = 'support.form.draft';
const DEFAULT_PAGE_NAME = '帮助与反馈';

export function safeSupportFeedbackPageName(pageName?: string): string {
  const normalized = pageName?.trim().replace(/\s+/gu, ' ') ?? '';
  return normalized.length >= 2 && normalized.length <= 24
    && /^[\p{Script=Han}·、，（）() ]+$/u.test(normalized)
    ? normalized
    : '当前功能页面';
}

export interface SupportFeedbackProps {
  /** A fixed, human-readable label from the caller's page map, never a URL or route. */
  pageName?: string;
  /** Optional preview-session state bridge retained for WorkspaceSupport. */
  actions?: Pick<PreviewActions, 'ui' | 'setUi'>;
  onBusyChange?: (busy: boolean) => void;
  /** Page entry buttons can expose the form directly without a second disclosure click. */
  showFormToggle?: boolean;
}

export function SupportFeedback({ pageName, actions, showFormToggle = true, onBusyChange }: SupportFeedbackProps) {
  const currentPageName = safeSupportFeedbackPageName(pageName ?? DEFAULT_PAGE_NAME);
  const pageContextPrefix = `所在页面：${currentPageName}\n\n`;
  const fieldId = useId();
  const detailId = `${fieldId}-detail`;
  const [draft, setDraftState] = useState<SupportFeedbackSubmission>(() => {
    const saved = actions?.ui?.[DRAFT_KEY];
    if (!saved || typeof saved !== 'object') return newDraft();
    const previous = saved as SupportFeedbackSubmission;
    return { ...previous, title: '', description: [previous.title, previous.description, previous.shareExcerpt ? previous.attachmentExcerpt : ''].filter(Boolean).join('\n\n'), shareExcerpt: false, attachmentExcerpt: '' };
  });
  const setDraft = useCallback((next: SupportFeedbackSubmission) => {
    setDraftState(next);
    actions?.setUi?.(old => ({ ...old, [DRAFT_KEY]: next }));
  }, [actions]);
  const [items, setItems] = useState<SupportFeedbackItem[]>([]);
  const [page, setPage] = useState(1); const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState(false); const [loading, setLoading] = useState(true);
  const [error, setError] = useState(''); const [listError, setListError] = useState(''); const [notice, setNotice] = useState('');
  const lock = useRef(false); const generation = useRef(0); const mounted = useRef(true);
  const previousPageName = useRef(currentPageName);
  const draftRef = useRef(draft); draftRef.current = draft;
  useEffect(() => {
    if (previousPageName.current !== currentPageName) {
      previousPageName.current = currentPageName;
      setDraft({ ...draftRef.current, submissionKey: crypto.randomUUID() });
    }
  }, [currentPageName, setDraft]);
  async function refresh(targetPage = page) {
    const current = ++generation.current; setLoading(true); setListError('');
    try {
      const result = await listSupportFeedback(targetPage);
      if (mounted.current && current === generation.current) { setItems(result.items); setTotal(result.total); }
    } catch (failure) { if (mounted.current && current === generation.current) setListError(message(failure)); }
    finally { if (mounted.current && current === generation.current) setLoading(false); }
  }
  useEffect(() => { mounted.current = true; void refresh(page); return () => { mounted.current = false; generation.current += 1; }; }, [page]);
  function edit(change: Partial<SupportFeedbackSubmission>) {
    setDraft({ ...draft, ...change, submissionKey: crypto.randomUUID() }); setNotice('');
  }
  async function submit(event: FormEvent) {
    event.preventDefault(); if (lock.current) return;
    if (!draft.description.trim()) { setError('请填写反馈内容。'); return; }
    lock.current = true; setBusy(true); onBusyChange?.(true); setError(''); setNotice('');
    try {
      const result = await submitSupportFeedback({
        ...draft,
        title: draft.description.trim().replace(/\s+/gu, ' ').slice(0, 80),
        description: `${pageContextPrefix}${draft.description.trim()}`,
        category: 'other', shareExcerpt: false, attachmentExcerpt: undefined,
      });
      if (!mounted.current) return;
      setDraft(newDraft()); setNotice(`问题已提交，编号：${result.id}。可在下方查看状态和回复。`);
      setPage(1); await refresh(1);
    } catch (failure) { if (mounted.current) setError(`提交未确认成功：${message(failure)}。输入已保留，可重试。`); }
    finally { onBusyChange?.(false); lock.current = false; if (mounted.current) setBusy(false); }
  }
  const form = <form onSubmit={event => void submit(event)}>
        <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0 }}>
          <p className="support-current-page">问题发生页面：<strong>{currentPageName}</strong></p>
          <label htmlFor={detailId}>反馈内容<Textarea id={detailId} rows={5} maxLength={6000 - pageContextPrefix.length} value={draft.description} placeholder="说说遇到的问题或你的建议…" onChange={event => edit({ description: event.target.value })} /></label>
          <p className="support-hint">仅提交你填写的内容和当前页面名称。</p>
          <Button type="submit">{busy ? '正在提交…' : '提交问题'}</Button>
        </fieldset>
        {error && <p role="alert">{error}</p>}
      </form>;
  return <section className="support-feedback" aria-label="问题反馈">
    {showFormToggle ? <details><summary>记录一个使用问题</summary>{form}</details> : form}
    {notice && <p role="status">{notice}</p>}
    <div className="button-row"><h3>我的问题记录</h3><Button variant="outline" size="sm" disabled={loading} onClick={() => void refresh()}>刷新状态与回复</Button></div>
    {loading && <p role="status">正在加载问题记录…</p>}
    {listError && <p role="alert">暂时无法读取问题记录：{listError}</p>}
    {!loading && !listError && items.length === 0 && <p>还没有提交过问题。</p>}
    {!listError && items.map(item => <details className="support-issue" key={item.id}>
      <summary>{item.title} · {statusLabels[item.status] ?? item.status}</summary>
      <p>问题编号：{item.id}</p><p style={{ whiteSpace: 'pre-wrap' }}>{item.description}</p>
      {item.attachmentExcerpt && <><b>你附带的片段</b><p style={{ whiteSpace: 'pre-wrap' }}>{item.attachmentExcerpt}</p></>}
      <p>提交时间：{new Date(item.createdAtTs).toLocaleString('zh-CN')}</p>
      {item.replies.length === 0 ? <p>暂未收到平台回复。</p> : item.replies.map(reply => <div key={reply.id}><b>平台支持 · {new Date(reply.createdAtTs).toLocaleString('zh-CN')}</b><p style={{ whiteSpace: 'pre-wrap' }}>{reply.body}</p></div>)}
    </details>)}
    {total > 10 && <div className="button-row"><Button disabled={page === 1 || loading} onClick={() => setPage(page - 1)}>上一页</Button><span>第 {page} / {Math.ceil(total / 10)} 页</span><Button disabled={page * 10 >= total || loading} onClick={() => setPage(page + 1)}>下一页</Button></div>}
  </section>;
}
