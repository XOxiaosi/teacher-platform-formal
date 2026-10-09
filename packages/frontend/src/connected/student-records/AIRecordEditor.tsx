import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { StudentRecordItem } from '../../api/types';
import { createStudentRecordSaver } from '../save-student-record';
import { acknowledgeStudentRecordRequest, readStudentRecordRequest, releaseStudentRecordProposal } from '../student-record-request';
import { cancelPendingAction, confirmPendingAction, getPendingAction, type ConfirmationTurnDto } from '../../api/conversations';
import { ApiError } from '../../api/client';
import { TurnContent } from '../assistant/TurnContent';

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
  const [proposal, setProposal] = useState<ConfirmationTurnDto | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const alive = useRef(true);
  const submitting = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const save = useMemo(() => createStudentRecordSaver({
    isCurrentTeacher: current => alive.current && current === teacherId,
    onProgress: next => { if (alive.current) setProgress(next); },
  }), [teacherId]);

  async function readResult() {
    const result = saved ?? await save(teacherId, studentId, text);
    if (!alive.current) return;
    if ('kind' in result && result.kind === 'confirmation') {
      setProposal(result.turn); setProgress('请核对记录意图，确认后才保存。'); return;
    }
    const record = result as StudentRecordItem;
    setSaved(record); setProposal(null); setProgress('记录已保存');
    try {
      await onSaved(record);
      acknowledgeStudentRecordRequest(teacherId, studentId, record.id);
    } catch { if (alive.current) setError('记录已保存，列表刷新失败。请重试刷新。'); }
  }

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (submitting.current || !text.trim()) return;
    submitting.current = true;
    setBusy(true); setError('');
    try {
      await readResult();
    } catch (cause) {
      if (alive.current) { setProgress(''); setError(cause instanceof Error ? cause.message : '记录保存失败，请重试。'); }
    } finally {
      submitting.current = false;
      if (alive.current) setBusy(false);
    }
  }

  async function resolveProposal(operation: 'confirm' | 'modify' | 'cancel') {
    if (!proposal || submitting.current) return;
    const current = proposal;
    const expiresAt = Date.parse(current.expiresAt);
    if (operation === 'confirm' && (current.status !== 'pending' || !current.actionToken
      || !Number.isFinite(expiresAt) || expiresAt <= Date.now())) return;
    submitting.current = true; setBusy(true); setCancelling(operation !== 'confirm'); setError('');
    try {
      if (operation === 'confirm') {
        const result = await confirmPendingAction(teacherId, current.actionId, current.actionToken!);
        if (!alive.current) return;
        if (result.pendingAction.id !== current.actionId || result.pendingAction.status !== 'consumed') throw new Error('执行结果尚未核实，请重试核对。');
        await readResult();
      } else {
        let status = current.status;
        if (!['cancelled', 'expired'].includes(status)) {
          let result;
          try { result = await cancelPendingAction(teacherId, current.actionId); }
          catch { result = await getPendingAction(teacherId, current.actionId); }
          if (result.pendingAction.id !== current.actionId) throw new Error('撤销回执与原意图不一致');
          status = result.pendingAction.status;
        }
        if (!alive.current) return;
        if (!['cancelled', 'expired'].includes(status)) throw new Error('原意图尚未撤销，请先核对执行结果。');
        releaseStudentRecordProposal(teacherId, studentId, current.actionId);
        setProposal(null); setProgress('原意图已撤销，可修改后重新整理。');
        if (operation === 'cancel') onCancel();
      }
    } catch (cause) {
      if (alive.current) setError(cause instanceof ApiError && ['VALIDATION_ERROR', 'VERSION_CONFLICT'].includes(cause.error.code)
        ? `尚未保存：${cause.error.message}。请修改意图后再确认。`
        : '尚未核实本次操作结果，请重试核对；不会重新提交记录。');
    } finally {
      submitting.current = false;
      if (alive.current) { setBusy(false); setCancelling(false); }
    }
  }

  return <form className="record-editor" aria-label="新增教学记录" onSubmit={event => void submit(event)}>
    <h3>新增教学记录</h3>
    <label>记录内容<textarea required maxLength={6000} value={text} disabled={busy || Boolean(saved) || Boolean(proposal)}
      placeholder="写下课堂表现、作业情况或其他观察…" onChange={event => setText(event.target.value)} /></label>
    {progress && <p role="status" className="record-meta">{progress}</p>}
    {error && <p role="alert">{error}</p>}
    {proposal && <TurnContent turn={proposal} confirmation={{ busy, cancelling,
      onConfirm: () => void resolveProposal('confirm'), onModify: () => void resolveProposal('modify'),
      onCancel: () => void resolveProposal('cancel') }} />}
    <div className="button-row">
      {!proposal && <button type="submit" className="button primary" disabled={busy || !text.trim()}>{busy ? '正在整理…' : saved ? '刷新记录' : '整理记录'}</button>}
      {proposal && ['cancelled', 'expired'].includes(proposal.status) && <button type="button" className="button primary" disabled={busy} onClick={() => void resolveProposal('modify')}>重新整理</button>}
      <button type="button" className="button secondary" onClick={onCancel} disabled={busy}>{proposal ? '关闭并保留意图' : '取消'}</button>
    </div>
  </form>;
}
