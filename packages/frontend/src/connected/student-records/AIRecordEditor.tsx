import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { StudentRecordItem } from '../../api/types';
import { createStudentRecordSaver } from '../save-student-record';
import { acknowledgeStudentRecordRequest, readStudentRecordRequest } from '../student-record-request';

interface Props {
  teacherId: string;
  studentId: string;
  onCancel: () => void;
  onSaved: (record: StudentRecordItem) => Promise<void>;
}

/** Creation uses AI classification; the existing RecordEditor remains the manual correction form. */
export function AIRecordEditor(props: Props) {
  return <RecordForm key={`${props.teacherId}:${props.studentId}`} {...props} />;
}

function initialContent(teacherId: string, studentId: string) {
  try { return { text: readStudentRecordRequest(teacherId, studentId)?.originalText ?? '', error: '' }; }
  catch (cause) { return { text: '', error: cause instanceof Error ? cause.message : '无法恢复记录内容。' }; }
}

function RecordForm({ teacherId, studentId, onCancel, onSaved }: Props) {
  const [initial] = useState(() => initialContent(teacherId, studentId));
  const [text, setText] = useState(initial.text);
  const [error, setError] = useState(initial.error);
  const [progress, setProgress] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<StudentRecordItem | null>(null);
  const alive = useRef(true);
  const submitting = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const save = useMemo(() => createStudentRecordSaver({
    isCurrentTeacher: current => alive.current && current === teacherId,
    onProgress: next => { if (alive.current) setProgress(next); },
  }), [teacherId]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current || !text.trim()) return;
    submitting.current = true;
    setBusy(true); setError('');
    try {
      const result = saved ?? await save(teacherId, studentId, text);
      if (!alive.current) return;
      setSaved(result);
      setProgress('记录已保存');
      try {
        await onSaved(result);
        acknowledgeStudentRecordRequest(teacherId, studentId, result.id);
      } catch {
        if (alive.current) setError('记录已保存，列表刷新失败。请重试刷新。');
      }
    } catch (cause) {
      if (alive.current) { setProgress(''); setError(cause instanceof Error ? cause.message : '记录保存失败，请重试。'); }
    } finally {
      submitting.current = false;
      if (alive.current) setBusy(false);
    }
  }

  return <form className="record-editor" aria-label="新增教学记录" onSubmit={event => void submit(event)}>
    <h3>新增教学记录</h3>
    <label>记录内容<textarea required maxLength={6000} value={text} disabled={busy || Boolean(saved)}
      placeholder="写下课堂表现、作业情况或其他观察…" onChange={event => setText(event.target.value)} /></label>
    {progress && <p role="status" className="record-meta">{progress}</p>}
    {error && <p role="alert">{error}</p>}
    <div className="button-row">
      <button type="submit" className="button primary" disabled={busy || !text.trim()}>{busy ? '保存中…' : saved ? '刷新记录' : '保存记录'}</button>
      <button type="button" className="button secondary" onClick={onCancel} disabled={busy}>取消</button>
    </div>
  </form>;
}
