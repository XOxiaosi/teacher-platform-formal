import { useEffect, useState } from 'react';
import type { PreviewActions } from './PreviewApp';
import type { Feedback } from './data';
import type { FeedbackHistory, FeedbackHistorySnapshot } from '../contracts/feedback-lifecycle';
import { Button } from '@/components/ui/button';
import { formatDateTime } from '../shared/date-format';

const statusName = (status: string | null) => ({ draft: '草稿', reviewed: '已核对', sent: '已发送', archived: '已归档' })[status || ''] || '历史版本';

export function FeedbackLifecycle({ actions, feedback }: { actions: PreviewActions; feedback: Feedback }) {
  const change = (status: 'reviewed' | 'sent' | 'archived') => actions.open(status === 'sent' ? '记录已发送' : status === 'reviewed' ? '核对反馈' : '归档反馈', <StatusConfirmation actions={actions} feedback={feedback} status={status} />);
  const download = () => {
    const blob = new Blob([`${feedback.title}\n\n${feedback.content}\n`], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob); const link = document.createElement('a');
    link.href = url; link.download = `${feedback.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80) || '家长反馈'}.txt`;
    link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return <>
    <Button variant="outline" size="sm" onClick={download}>导出正文</Button>
    {actions.viewFeedbackHistory && <Button variant="outline" size="sm" onClick={() => actions.open('反馈版本与发送记录', <History actions={actions} feedback={feedback} />)}>版本与发送记录</Button>}
    {actions.changeFeedbackStatus && <>
      {(!feedback.status || feedback.status === '草稿') && <Button variant="outline" size="sm" onClick={() => change('reviewed')}>标记已核对</Button>}
      {feedback.status === '已核对' && <Button variant="outline" size="sm" onClick={() => change('sent')}>记录已发送</Button>}
      {feedback.status !== '已归档' && <Button variant="outline" size="sm" onClick={() => change('archived')}>归档</Button>}
    </>}
  </>;
}

function StatusConfirmation({ actions, feedback, status }: { actions: PreviewActions; feedback: Feedback; status: 'reviewed' | 'sent' | 'archived' }) {
  const [sentAt, setSentAt] = useState(() => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 16));
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const submit = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const instant = status === 'sent' ? new Date(`${sentAt}:00+08:00`).toISOString() : undefined;
      await actions.changeFeedbackStatus!(feedback, status, instant);
      actions.close(); actions.toast(status === 'sent' ? '已保存发送时间与正文快照' : status === 'reviewed' ? '反馈已核对' : '反馈已归档');
    } catch (failure) { setError(failure instanceof Error ? failure.message : '保存失败，请重试。'); }
    finally { setBusy(false); }
  };
  return <section><p>{status === 'sent' ? '请确认这份正文已由你发给家长。此操作只登记发送事实，正文和发送时间将保留，之后不能修改正文。' : status === 'reviewed' ? '请核对下面的正文。已核对版本会保留；之后改写将另存为待核对草稿。' : '归档后可继续查看正文、依据和历史记录，不能再修改正文。'}</p><h3>{feedback.title}</h3><p className="feedback-body">{feedback.content}</p>
    {status === 'sent' && <label>实际发送时间（北京时间）<input type="datetime-local" required value={sentAt} onChange={event => setSentAt(event.target.value)} /></label>}
    {error && <p role="alert">{error}</p>}<div className="dialog-actions"><Button variant="outline" disabled={busy} onClick={actions.close}>取消</Button><Button disabled={busy || (status === 'sent' && !sentAt)} onClick={() => void submit()}>{busy ? '正在保存…' : '确认保存'}</Button></div>
  </section>;
}

function Version({ value, label }: { value: FeedbackHistorySnapshot | null; label: string }) {
  if (!value) return null;
  return <section><h4>{label} · {statusName(value.status)}</h4>{value.title !== null && <strong>{value.title}</strong>}{value.content !== null ? <p className="feedback-body">{value.content}</p> : <p>这条历史没有正文快照。</p>}{value.sentAt && <p>发送时间：{formatDateTime(value.sentAt)}（北京时间）</p>}</section>;
}
function History({ actions, feedback }: { actions: PreviewActions; feedback: Feedback }) {
  const [data, setData] = useState<FeedbackHistory | null>(null); const [page, setPage] = useState(1);
  const [error, setError] = useState(''); const [loading, setLoading] = useState(true); const [retry, setRetry] = useState(0);
  useEffect(() => {
    let alive = true; setLoading(true); setError('');
    void actions.viewFeedbackHistory!(feedback.id, page).then(value => { if (alive) setData(value); }).catch(failure => { if (alive) setError(failure instanceof Error ? failure.message : '历史读取失败'); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [feedback.id, page, retry]);
  return <section>{loading ? <p role="status">正在读取历史…</p> : error ? <><p role="alert">{error}</p><Button onClick={() => setRetry(value => value + 1)}>重试</Button></> : data && <>
    <Version label="当前保存版本" value={data.current} />
    {data.items.length ? data.items.map(item => <details key={item.id}><summary>{formatDateTime(item.timestamp)} · {statusName(item.after?.status ?? null)}</summary><Version label="变更前" value={item.before} /><Version label="变更后" value={item.after} /></details>) : <p>没有历史变更记录。</p>}
    <div className="dialog-actions"><Button variant="outline" disabled={page === 1} onClick={() => setPage(value => value - 1)}>上一页</Button><span>第 {page} 页，共 {data.total} 条</span><Button variant="outline" disabled={page * 20 >= data.total} onClick={() => setPage(value => value + 1)}>下一页</Button></div>
  </>}</section>;
}
