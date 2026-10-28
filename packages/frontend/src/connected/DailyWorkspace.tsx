import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { getDailyWorkspace, saveDailyNote, saveLinkedMemo, type DailyWorkspace as DailyWorkspaceData } from '../api/daily-workspace';
import type { MemoData } from '../api/types';
import type { DemoData, Schedule } from '../preview/data';
import { groupObjectLabel, schedulesInRange } from '../preview/recurrence';
import { formatDateTime } from '../shared/date-format';
import { Button } from '@/components/ui/button';
import { isTeacherMemo, MemoText } from '../shared/memo-display';
import './student-records/communication-panel.css';

const localTime = (value: string | null) => value ? new Date(Date.parse(value) + 8 * 3600_000).toISOString().slice(0, 16) : '';
const instant = (value: string) => value ? new Date(`${value}:00+08:00`).toISOString() : null;
const errorText = (error: unknown) => error instanceof Error ? error.message : '保存未完成，请重试。';
const tagsOf = (memo?: MemoData): Record<string, unknown> => memo?.tags && typeof memo.tags === 'object' && !Array.isArray(memo.tags) ? memo.tags : {};
function useRequestKey() { const keys = useRef(new Map<string, string>()); return (body: unknown) => { const key = JSON.stringify(body); if (!keys.current.has(key)) keys.current.set(key, crypto.randomUUID()); return keys.current.get(key)!; }; }

export function DailyWorkspace(props: { teacherId: string; data: DemoData; onChanged: () => Promise<void> }) { return <ScopedDailyWorkspace key={props.teacherId} {...props} />; }
function ScopedDailyWorkspace({ teacherId, data, onChanged }: { teacherId: string; data: DemoData; onChanged: () => Promise<void> }) {
  const [date, setDate] = useState(data.businessDate ?? new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10));
  const [state, setState] = useState<DailyWorkspaceData | null>(null); const [loading, setLoading] = useState(true); const [error, setError] = useState('');
  const [showDone, setShowDone] = useState(false); const [editMemo, setEditMemo] = useState<MemoData | 'new' | null>(null); const [notice, setNotice] = useState('');
  const live = useRef(true); const sequence = useRef(0);
  const selectedDate = useRef(date); selectedDate.current = date;
  useEffect(() => { live.current = true; return () => { live.current = false; sequence.current += 1; }; }, []);
  const reload = useCallback(async () => {
    const current = ++sequence.current; setLoading(true); setError('');
    try { const result = await getDailyWorkspace(teacherId, date); if (live.current && current === sequence.current) setState(result); }
    catch (failure) { if (live.current && current === sequence.current) setError(errorText(failure)); }
    finally { if (live.current && current === sequence.current) setLoading(false); }
  }, [teacherId, date]);
  useEffect(() => { setState(null); void reload(); }, [reload]);
  const changed = async () => { if (!live.current || selectedDate.current !== date) return; setEditMemo(null); setNotice('已保存，可在以后再次查看。'); await reload(); try { await onChanged(); } catch { if (live.current && selectedDate.current === date) setError('内容已保存，工作台刷新失败，请重新读取。'); } };
  const visibleMemos = state?.memos.filter(isTeacherMemo) ?? [];
  const schedules = schedulesInRange(data, date, date); const activeMemos = visibleMemos.filter(memo => memo.status === 'active');
  return <section className="page preview-page daily-workspace"><header className="page-header"><div><h1>备忘与每日回顾</h1><p>事实来自已保存资料，复盘与下一步行动由你补充。</p></div><Button asChild variant="outline"><a href="#/today">返回今日</a></Button></header>
    <div className="communication-form"><label>回顾日期（北京时间）<input type="date" value={date} onChange={event => { if (event.target.value) { setDate(event.target.value); setNotice(''); } }} /></label><Button variant="outline" disabled={loading} onClick={() => void reload()}>刷新回顾</Button></div>
    {notice && <p role="status">{notice}</p>}{loading && <p role="status">正在读取回顾…</p>}{error && <p role="alert">{error}</p>}
    {!loading && !error && state && <>
      <section className="white-card communication-form"><h2>当天课程与记录</h2><p>课程 {schedules.length} 次，已完成 {schedules.filter(item => item.status === '已完成').length} 次，已取消 {schedules.filter(item => item.status === '已取消').length} 次；保存了 {state.records.length} 条教学记录。</p>
        {schedules.map(schedule => <p key={schedule.id}>{schedule.start}–{schedule.end} · {audience(schedule, data)} · {schedule.location || '地点待补充'} · {schedule.status}</p>)}
        {!schedules.length && <p>当天没有课程安排。</p>}
        {state.records.map(record => <article key={record.id}><a href={`#/students/${encodeURIComponent(record.studentId)}`}>{data.students.find(student => student.id === record.studentId)?.name ?? '查看学生'}</a> · {formatDateTime(record.occurredAt)} · {record.reviewStatus === 'confirmed' ? '已确认' : '待核对'}<p className="communication-text">{record.summary}</p></article>)}
        <p>当前未完成备忘：{activeMemos.length} 项；当天记录待核对：{state.records.filter(record => record.reviewStatus !== 'confirmed').length} 条。<a href="#/captures">打开待核对材料</a></p>
      </section>
      <DailyNoteForm key={`${date}:${state.note?.updatedAt ?? 'new'}`} teacherId={teacherId} date={date} note={state.note} onSaved={changed} />
      {!!state.savedDates.length && <section><h2>已保存回顾</h2><div className="button-row">{state.savedDates.map(day => <Button key={day} variant="link" onClick={() => setDate(day)}>{day}</Button>)}</div></section>}
      <section className="white-card communication-form"><div className="record-panel-heading"><h2>备忘与待办</h2><Button variant="outline" onClick={() => setEditMemo('new')}>新增备忘</Button></div><label><input type="checkbox" checked={showDone} onChange={event => setShowDone(event.target.checked)} /> 查看已完成</label>
        {editMemo && <LinkedMemoForm key={editMemo === 'new' ? 'new' : editMemo.id} teacherId={teacherId} data={data} memo={editMemo === 'new' ? undefined : editMemo} onCancel={() => setEditMemo(null)} onSaved={changed} />}
        {visibleMemos.filter(memo => showDone ? memo.status === 'done' : memo.status === 'active').map(memo => { const tags = tagsOf(memo); const student = data.students.find(item => item.id === tags.studentId); const schedule = data.schedules.find(item => item.id === tags.scheduleId && !item.voided); return <article key={memo.id} className="communication-entry"><strong>{memo.title}</strong><MemoText text={memo.content} /><p>{memo.status === 'done' ? '已完成' : '未完成'}{memo.dueAt && ` · 跟进时间 ${formatDateTime(memo.dueAt)}`}</p>{student && <p>关联学生：<a href={`#/students/${student.id}`}>{student.name}</a></p>}{schedule && <p>关联课程：{schedule.day} {schedule.start}–{schedule.end} · {audience(schedule, data)}</p>}<Button variant="outline" size="sm" onClick={() => setEditMemo(memo)}>编辑备忘</Button></article>; })}
        {!visibleMemos.some(memo => showDone ? memo.status === 'done' : memo.status === 'active') && <p className="empty">{showDone ? '暂无已完成备忘' : '暂无未完成备忘'}</p>}
      </section>
    </>}
  </section>;
}
function audience(schedule: Schedule, data: DemoData) { return schedule.format === '小班' ? groupObjectLabel(data, schedule.participants) : data.students.find(student => student.id === schedule.participants[0])?.name ?? '对象待补充'; }

function DailyNoteForm({ teacherId, date, note, onSaved }: { teacherId: string; date: string; note: DailyWorkspaceData['note']; onSaved: () => Promise<void> }) {
  const [reflection, setReflection] = useState(note?.reflection ?? ''); const [nextAction, setNextAction] = useState(note?.nextAction ?? ''); const [followUpAt, setFollowUpAt] = useState(localTime(note?.followUpAt ?? null));
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const saving = useRef(false); const requestKey = useRequestKey();
  const submit = async (event: FormEvent) => { event.preventDefault(); if (saving.current) return; saving.current = true; setBusy(true); setError('');
    try { const body = { date, expectedUpdatedAt: note?.updatedAt ?? null, reflection: reflection.trim(), nextAction: nextAction.trim(), followUpAt: instant(followUpAt) }; await saveDailyNote(teacherId, { ...body, clientRequestId: requestKey(body) }); await onSaved(); }
    catch (failure) { setError(errorText(failure)); } finally { saving.current = false; setBusy(false); }
  };
  return <form className="white-card communication-form" onSubmit={event => void submit(event)}><h2>每日复盘</h2><label>当天复盘<textarea maxLength={10000} value={reflection} onChange={event => setReflection(event.target.value)} /></label><label>下一步行动<textarea maxLength={10000} value={nextAction} onChange={event => setNextAction(event.target.value)} /></label><label>跟进时间（可选，北京时间）<input type="datetime-local" value={followUpAt} onChange={event => setFollowUpAt(event.target.value)} /></label><p>这里是你的复盘和计划，不会自动更改课程、教学记录或联系家长。</p>{error && <p role="alert">{error}</p>}<Button disabled={busy || (!reflection.trim() && !nextAction.trim())}>{busy ? '正在保存…' : '保存每日复盘'}</Button></form>;
}
function LinkedMemoForm({ teacherId, data, memo, onCancel, onSaved }: { teacherId: string; data: DemoData; memo?: MemoData; onCancel: () => void; onSaved: () => Promise<void> }) {
  const tags = tagsOf(memo); const [title, setTitle] = useState(memo?.title ?? ''); const [content, setContent] = useState(memo?.content ?? ''); const [dueAt, setDueAt] = useState(localTime(memo?.dueAt ?? null));
  const [studentId, setStudentId] = useState(typeof tags.studentId === 'string' ? tags.studentId : ''); const [scheduleId, setScheduleId] = useState(typeof tags.scheduleId === 'string' ? tags.scheduleId : ''); const [done, setDone] = useState(memo?.status === 'done');
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const saving = useRef(false); const requestKey = useRequestKey();
  const submit = async (event: FormEvent) => { event.preventDefault(); if (saving.current) return; saving.current = true; setBusy(true); setError('');
    try { const body = { ...(memo && { id: memo.id, expectedUpdatedAt: memo.updatedAt }), title: title.trim(), content: content.trim(), dueAt: instant(dueAt), studentId: studentId || null, scheduleId: scheduleId || null, done }; await saveLinkedMemo(teacherId, { ...body, clientRequestId: requestKey(body) }); await onSaved(); }
    catch (failure) { setError(errorText(failure)); } finally { saving.current = false; setBusy(false); }
  };
  return <form className="communication-form" onSubmit={event => void submit(event)}><h3>{memo ? '编辑备忘' : '新增备忘'}</h3><label>备忘标题<input required maxLength={160} value={title} onChange={event => setTitle(event.target.value)} /></label><label>备忘内容<textarea required maxLength={10000} value={content} onChange={event => setContent(event.target.value)} /></label><label>备忘跟进时间（北京时间）<input type="datetime-local" value={dueAt} onChange={event => setDueAt(event.target.value)} /></label><label>关联学生<select value={studentId} onChange={event => { setStudentId(event.target.value); setScheduleId(''); }}><option value="">不关联学生</option>{data.students.map(student => <option key={student.id} value={student.id}>{student.name} · {student.grade}</option>)}</select></label><label>关联课程<select value={scheduleId} onChange={event => setScheduleId(event.target.value)}><option value="">不关联课程</option>{data.schedules.filter(schedule => !schedule.voided && (!studentId || schedule.participants.includes(studentId))).map(schedule => <option key={schedule.id} value={schedule.id}>{schedule.day} {schedule.start} · {audience(schedule, data)}</option>)}</select></label><label><input type="checkbox" checked={done} onChange={event => setDone(event.target.checked)} /> 已完成</label>{error && <p role="alert">{error}</p>}<div className="dialog-actions"><Button type="button" variant="outline" disabled={busy} onClick={onCancel}>取消</Button><Button disabled={busy || !title.trim() || !content.trim()}>{busy ? '正在保存…' : '保存备忘'}</Button></div></form>;
}
