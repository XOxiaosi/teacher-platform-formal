import { useMemo, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/client';
import { createStudentRecord, updateStudentRecord } from '../../api/students';
import type { StudentRecordItem } from '../../api/types';
import { messageOf } from './load-records';

const categories = [
  ['lesson_observation', '课堂观察'], ['homework', '作业记录'], ['assessment', '测评记录'],
  ['learning_state', '学习状态'], ['goal', '学习目标'], ['achievement', '成长收获'],
  ['concern', '待关注事项'], ['agreement', '约定事项'], ['follow_up', '后续跟进'],
  ['general_note', '一般备注'],
] as const;
const importanceLabels: Record<string, string> = { normal: '普通', important: '重要', critical: '重点关注' };

interface Props {
  teacherId: string;
  studentId: string;
  record?: StudentRecordItem;
  onCancel: () => void;
  onSaved: (record: StudentRecordItem) => Promise<void>;
  onReconcile: () => Promise<StudentRecordItem[]>;
}

function beijingDateTime(date: Date): string {
  return Number.isNaN(date.getTime()) ? '' : new Date(date.getTime() + 8 * 3600_000).toISOString().slice(0, 16);
}

export function RecordEditor({ teacherId, studentId, record, onCancel, onSaved, onReconcile }: Props) {
  const initialDate = useMemo(() => record ? beijingDateTime(new Date(record.occurredAt)) : beijingDateTime(new Date()), [record]);
  const [category, setCategory] = useState(record?.category ?? 'general_note');
  const [summary, setSummary] = useState(record?.summary ?? '');
  const [originalText, setOriginalText] = useState('');
  const [summaryTouched, setSummaryTouched] = useState(Boolean(record));
  const [occurredAt, setOccurredAt] = useState(initialDate);
  const [importance, setImportance] = useState(record?.importance ?? 'normal');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const submittedAt = useRef(0);
  const submitting = useRef(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting.current || uncertain || !summary.trim() || (!record && !originalText.trim())) return;
    const when = new Date(`${occurredAt}+08:00`);
    if (Number.isNaN(when.getTime())) { setError('发生时间无效，请重新选择。'); return; }
    submitting.current = true;
    submittedAt.current = Date.now();
    setBusy(true); setError(''); setNotice('');
    try {
      const saved = record
        ? await updateStudentRecord(teacherId, studentId, record.id, {
          expectedUpdatedAt: record.updatedAt,
          category,
          summary: summary.trim(),
          occurredAt: when.toISOString(),
          importance: importance as 'normal' | 'important' | 'critical',
        })
        : await createStudentRecord(teacherId, studentId, {
          category,
          summary: summary.trim(),
          originalText: originalText.trim(),
          occurredAt: when.toISOString(),
          importance: importance as 'normal' | 'important' | 'critical',
        });
      if (saved.teacherId !== teacherId || saved.studentId !== studentId || saved.summary !== summary.trim()
        || saved.category !== category || saved.importance !== importance
        || (record && saved.id !== record.id && saved.supersedesId !== record.id)
        || (!record && (!saved.sourceRecordId || saved.reviewStatus !== 'candidate' || saved.visibility !== 'needs_review'))) {
        throw new Error('保存回执无法核对，请刷新记录确认当前状态。');
      }
      try { await onSaved(saved); }
      catch { setNotice('记录已保存，但列表刷新失败。请刷新记录核对，无需重复提交。'); }
    } catch (cause) {
      setError(messageOf(cause));
      const status = cause instanceof ApiError ? cause.status : undefined;
      const outcomeUnknown = status === undefined || status === null || status < 400 || status >= 500;
      setUncertain(outcomeUnknown);
      if (outcomeUnknown) {
        setError(`${messageOf(cause)} 保存结果暂时无法确认，请先刷新记录，避免重复提交。`);
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const reconcile = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const latest = await onReconcile();
      const recent = latest.find((item) => item.teacherId === teacherId && item.studentId === studentId
        && item.category === category && item.summary === summary.trim()
        && Date.parse(item.createdAt) >= submittedAt.current - 5000
        && (record ? item.id === record.id || item.supersedesId === record.id : Boolean(item.sourceRecordId)));
      if (recent) {
        setUncertain(false);
        setNotice('已在正式记录中读回刚才提交的内容。');
        await onSaved(recent);
      } else {
        setUncertain(false);
        setError('已重新读取记录，未发现刚才提交的内容。请核对列表后再决定是否重试。');
      }
    } catch (cause) { setError(`刷新记录失败：${messageOf(cause)}`); }
    finally { setBusy(false); }
  };

  return <form className="record-editor" aria-label={record ? '修订正式学生记录' : '新增正式学生记录'} onSubmit={(event) => void submit(event)}>
    <h3>{record ? '修订教学记录' : '新增教学记录'}</h3>
    <label>记录类别<select value={category} disabled={busy} onChange={(event) => setCategory(event.target.value)}>
      {categories.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></label>
    <label>发生时间（北京时间）<input type="datetime-local" required value={occurredAt} disabled={busy} onChange={(event) => setOccurredAt(event.target.value)} /></label>
    {!record && <>
      <label>教师原话<textarea required maxLength={16000} value={originalText} disabled={busy} onChange={(event) => {
        setOriginalText(event.target.value);
        if (!summaryTouched) setSummary(event.target.value);
      }} /></label>
      <p className="record-meta">教师原话会作为来源原文保存；整理后的记录单独保存，之后修订不会覆盖原话。</p>
    </>}
    <label>正式记录内容<textarea required maxLength={16000} value={summary} disabled={busy} onChange={(event) => { setSummaryTouched(true); setSummary(event.target.value); }} /></label>
    {record && <p className="record-meta">修订会生成新版本，保留原版本、教师原话及当前审核和分享范围。</p>}
    <label>重要程度<select value={importance} disabled={busy} onChange={(event) => setImportance(event.target.value)}>
      {Object.entries(importanceLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></label>
    <p className="record-meta">新记录默认待确认、分享前需核对。重要标记只帮助后续查找，不会自动联系家长。</p>
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {uncertain && <button type="button" className="button secondary" disabled={busy} onClick={() => void reconcile()}>{busy ? '正在刷新…' : '刷新记录并核对'}</button>}
    <div className="dialog-actions">
      <button type="button" className="button secondary" disabled={busy} onClick={onCancel}>取消</button>
      <button type="submit" className="button primary" disabled={busy || uncertain || !summary.trim() || (!record && !originalText.trim())}>
        {busy ? '正在保存…' : record ? '保存为新版本' : '保存正式记录'}
      </button>
    </div>
  </form>;
}
