import { useEffect, useRef, useState } from 'react';
import { getTeachingPreferences, saveTeachingPreferences, type TeachingPreferences as SavedPreferences } from '../api/teaching-preferences';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

const empty = { background: '', expression: '' };
export function TeachingPreferences() {
  const [saved, setSaved] = useState<SavedPreferences | null>(null);
  const [draft, setDraft] = useState(empty); const draftRef = useRef(draft); draftRef.current = draft;
  const savedRef = useRef(saved); savedRef.current = saved;
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [newer, setNewer] = useState(false); const alive = useRef(true); const lock = useRef(false);
  const dirty = !!saved && (draft.background !== saved.background || draft.expression !== saved.expression);
  async function read() {
    if (lock.current) return; lock.current = true; setBusy(true); setError('');
    try {
      const next = await getTeachingPreferences(); if (!alive.current) return;
      const changed = savedRef.current && (draftRef.current.background !== savedRef.current.background || draftRef.current.expression !== savedRef.current.expression);
      setSaved(next); setNewer(Boolean(changed));
      if (!changed) setDraft({ background: next.background, expression: next.expression });
      setNotice(changed ? '已读取最新偏好，你尚未保存的输入仍保留。请核对下方已保存内容。' : '已读取当前保存的教学偏好。');
    } catch (failure) { if (alive.current) setError(failure instanceof Error ? failure.message : '教学偏好读取失败'); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  }
  useEffect(() => { alive.current = true; void read(); return () => { alive.current = false; }; }, []);
  async function save(value: typeof empty) {
    if (!saved || lock.current) return; lock.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const next = await saveTeachingPreferences({ ...value, expectedRevision: saved.revision }); if (!alive.current) return;
      setSaved(next); setDraft({ background: next.background, expression: next.expression }); setNewer(false);
      setNotice(next.background || next.expression ? '教学偏好已保存，将用于之后的助手请求。' : '已保存的教学偏好已清除。');
    } catch (failure) { if (alive.current) setError(failure instanceof Error ? failure.message : '教学偏好尚未保存'); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  }
  return <form onSubmit={event => { event.preventDefault(); void save(draft); }}>
    <label htmlFor="teacher-background">教学背景<Input id="teacher-background" value={draft.background} maxLength={4000} disabled={busy || !saved} placeholder="例如：初中数学，主要是一对一辅导" onChange={event => setDraft({ ...draft, background: event.target.value })} /></label>
    <label htmlFor="teacher-expression">常用表达与输出偏好<Textarea id="teacher-expression" value={draft.expression} maxLength={8000} disabled={busy || !saved} placeholder="例如：给家长的反馈简洁温和，先讲具体进步" onChange={event => setDraft({ ...draft, expression: event.target.value })} /></label>
    <p className="support-hint">只有你主动保存的内容会成为偏好。偏好只影响教学背景与表达，不改变学生事实、课时余额或确认规则；本次对话的临时要求不会自动保存。</p>
    {newer && saved && <div role="status"><p>服务器当前已保存的内容：</p><p>教学背景：{saved.background || '未填写'}</p><p>表达偏好：{saved.expression || '未填写'}</p></div>}
    <div className="button-row"><Button disabled={busy || !dirty}>保存教学偏好</Button>
      <Button type="button" variant="outline" disabled={busy || !dirty} onClick={() => { if (saved) { setDraft({ background: saved.background, expression: saved.expression }); setNewer(false); setError(''); } }}>取消修改</Button>
      <Button type="button" variant="outline" disabled={busy} onClick={() => void read()}>重新读取偏好</Button>
      <Button type="button" variant="ghost" disabled={busy || !saved || (!saved.background && !saved.expression)} onClick={() => void save(empty)}>清除已保存偏好</Button></div>
    {busy && <p role="status">正在同步教学偏好…</p>}{error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
  </form>;
}
