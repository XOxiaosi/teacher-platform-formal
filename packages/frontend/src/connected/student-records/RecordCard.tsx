import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../api/client';
import { deleteStudentRecord, reviewStudentRecord } from '../../api/students';
import type { StudentRecordItem } from '../../api/types';
import { RecordSource } from './RecordSource';
import { RecordDetails } from './RecordDetails';
import { displayTime, messageOf } from './load-records';
import { RecordEditor } from './RecordEditor';

interface Props {
  teacherId: string;
  studentId: string;
  record: StudentRecordItem;
  sourceEpoch: number;
  disabled: boolean;
  onSaved: (record: StudentRecordItem) => Promise<void>;
  onDeleted: (recordIds: string[]) => Promise<void>;
  onRefresh: () => Promise<StudentRecordItem | null>;
  onReconcile: () => Promise<StudentRecordItem[]>;
}
const visibilityLabels: Record<string, string> = { internal_only: '仅教师可见', parent_shareable: '允许用于家长表达', needs_review: '分享前需核对' };
const reviewLabels: Record<string, string> = { candidate: '待确认', confirmed: '已确认', rejected: '已拒绝', superseded: '已被新记录替代' };
const importanceLabels: Record<string, string> = { normal: '普通', important: '重要', critical: '重点关注' };
const categoryLabels: Record<string, string> = {
  general_note: '教学备注', assessment: '成绩记录', parent_communication: '家长沟通', lesson_observation: '课堂观察',
  learning_state: '学习状态', goal: '学习目标', achievement: '成长收获', concern: '待关注事项',
  agreement: '约定事项', follow_up: '后续跟进', homework: '作业记录',
};

export function RecordCard({ teacherId, studentId, record, sourceEpoch, disabled, onSaved, onDeleted, onRefresh, onReconcile }: Props) {
  const [displayed, setDisplayed] = useState(record);
  const current = useRef(record);
  const [visibility, setVisibility] = useState(record.visibility);
  const [review, setReview] = useState<'confirmed' | 'rejected'>('confirmed');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [recovery, setRecovery] = useState<'required' | 'loaded' | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteUncertain, setDeleteUncertain] = useState(false);
  const deleteKey = useRef<string | null>(null);
  const live = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => {
    if (current.current.updatedAt !== record.updatedAt) {
      setRecovery('loaded'); setError('记录已有更新，已保留你的选择。请核对最新内容后再操作。');
      if (visibility === current.current.visibility) setVisibility(record.visibility);
    }
    current.current = record; setDisplayed(record);
  }, [record]);
  const confirmed = displayed.reviewStatus === 'confirmed';
  const editable = ['candidate', 'confirmed', 'rejected'].includes(displayed.reviewStatus);
  const targetReview = confirmed ? 'confirmed' : review;
  const unchanged = targetReview === displayed.reviewStatus && visibility === displayed.visibility;

  const save = async () => {
    if (busyRef.current || disabled || recovery || confirmingDelete || !editable || unchanged) return;
    busyRef.current = true; setBusy(true); setError(''); setMessage('');
    try {
      const result = await reviewStudentRecord(teacherId, studentId, displayed.id, targetReview, visibility, displayed.updatedAt);
      if (!live.current) return;
      if (result.id !== displayed.id || result.teacherId !== teacherId || result.studentId !== studentId
        || result.reviewStatus !== targetReview || result.visibility !== visibility || !Number.isFinite(Date.parse(result.updatedAt))) {
        throw new Error('保存回执无法核对，请刷新记录确认当前状态。');
      }
      current.current = result; setDisplayed(result); setVisibility(result.visibility); setReview('confirmed');
      setMessage('已保存。分享范围只表示教师授权，不代表已经发送给家长。');
      try { await onSaved(result); } catch {
        if (live.current) setMessage('已保存，其他页面暂未刷新。请刷新资料，无需重复保存。');
      }
    } catch (cause) {
      if (!live.current) return;
      const explicitRejection = cause instanceof ApiError && [400, 404].includes(cause.status ?? 0);
      setError(`${messageOf(cause)}${explicitRejection ? '' : ' 请先刷新并核对记录，不能直接重复保存。'}`);
      if (!explicitRejection) setRecovery('required');
    } finally {
      if (live.current) { busyRef.current = false; setBusy(false); }
    }
  };
  const refresh = async () => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    try {
      const result = await onRefresh();
      if (!live.current) return;
      if (!result) { setError('未能读取这条记录的最新状态，请重新刷新核对。'); return; }
      current.current = result; setDisplayed(result); setRecovery('loaded');
      setError('已读取最新记录，已保留你的选择。请核对下方状态与内容。');
    } catch (cause) { if (live.current) setError(messageOf(cause)); }
    finally { if (live.current) { busyRef.current = false; setBusy(false); } }
  };
  const deleteCurrent = async () => {
    if (busyRef.current || disabled || !confirmingDelete) return;
    busyRef.current = true; setBusy(true); setError(''); setMessage('');
    deleteKey.current ??= crypto.randomUUID();
    try {
      const receipt = await deleteStudentRecord(teacherId, studentId, displayed.id, {
        expectedUpdatedAt: displayed.updatedAt,
        idempotencyKey: deleteKey.current,
      });
      if (!receipt || receipt.recordId !== displayed.id || receipt.studentId !== studentId
        || !Array.isArray(receipt.redactedRecordIds) || !receipt.redactedRecordIds.includes(displayed.id)
        || new Set(receipt.redactedRecordIds).size !== receipt.redactedRecordIds.length
        || !Number.isFinite(Date.parse(receipt.redactedAt))) {
        throw new Error('删除回执无法核对。请使用同一请求编号重试，避免另发删除请求。');
      }
      if (!live.current) return;
      setConfirmingDelete(false); setDeleteUncertain(false); deleteKey.current = null;
      setMessage(receipt.replayed ? '已读回此前完成的删除结果。' : '正式记录已删除，相关新版本也已失效。');
      await onDeleted(receipt.redactedRecordIds);
    } catch (cause) {
      if (!live.current) return;
      const knownNoMutation = cause instanceof ApiError && [400, 404, 409].includes(cause.status ?? 0);
      if (knownNoMutation) {
        setConfirmingDelete(false); setDeleteUncertain(false); deleteKey.current = null;
        setError(`${messageOf(cause)} 删除未完成。请刷新记录，核对最新版本后再重新操作。`);
        setRecovery('required');
      } else {
        setDeleteUncertain(true);
        setError(`${messageOf(cause)} 删除结果暂时无法确认；再次尝试会使用同一请求编号。`);
      }
    } finally {
      if (live.current) { busyRef.current = false; setBusy(false); }
    }
  };
  return <article className="formal-record-card" aria-label={`${categoryLabels[displayed.category] ?? displayed.category}记录`}>
    <header><h3>{categoryLabels[displayed.category] ?? displayed.category}</h3><span>{reviewLabels[displayed.reviewStatus] ?? displayed.reviewStatus}</span></header>
    <p className="record-meta">发生时间：<time dateTime={displayed.occurredAt}>{displayTime(displayed.occurredAt)}</time><br />
      保存时间：<time dateTime={displayed.createdAt}>{displayTime(displayed.createdAt)}</time><br />
      更新时间：<time dateTime={displayed.updatedAt}>{displayTime(displayed.updatedAt)}</time></p>
    <p>重要程度：{importanceLabels[displayed.importance] ?? displayed.importance}</p>
    <h4>记录内容</h4><p className="record-full-text">{displayed.summary}</p>
    <RecordDetails data={displayed.structuredData} version={displayed.updatedAt} supersedesId={displayed.supersedesId} />
    <p>审核状态：{reviewLabels[displayed.reviewStatus] ?? displayed.reviewStatus}<br />分享范围：{visibilityLabels[displayed.visibility] ?? displayed.visibility}</p>
    <RecordSource teacherId={teacherId} studentId={studentId} recordId={displayed.id} sourceRecordId={displayed.sourceRecordId} epoch={sourceEpoch} />
    {editable && <div className="record-review-controls">
      {!confirmed && <label>审核结果<select value={review} disabled={busy || disabled || !!recovery || confirmingDelete} onChange={(event) => { setReview(event.target.value as 'confirmed' | 'rejected'); setMessage(''); }}>
        <option value="confirmed">确认记录</option>{displayed.reviewStatus === 'candidate' && <option value="rejected">拒绝记录</option>}
      </select></label>}
      <label>调整分享范围<select value={visibility} disabled={busy || disabled || !!recovery || confirmingDelete} onChange={(event) => { setVisibility(event.target.value); setMessage(''); }}>
        {Object.entries(visibilityLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <p className="record-meta">选择“允许用于家长表达”后，需点击保存。来源失效的内容仍需重新核对。</p>
      <button className="button secondary" disabled={busy || disabled || !!recovery || confirmingDelete || unchanged} onClick={() => void save()}>{busy ? '处理中…' : confirmed ? '保存分享范围' : '保存审核结果'}</button>
    </div>}
    {editable && displayed.category !== 'parent_communication' && <div className="record-action-row">
      <button className="button secondary small" disabled={disabled || busy || !!recovery || editing || confirmingDelete} onClick={() => { setEditing(true); setError(''); setMessage(''); }}>修订记录</button>
    </div>}
    {editing && <RecordEditor teacherId={teacherId} studentId={studentId} record={displayed} onCancel={() => setEditing(false)}
      onReconcile={onReconcile} onSaved={async (saved) => { setEditing(false); await onSaved(saved); }} />}
    <div className="record-action-row">
      <button className="button secondary small" disabled={disabled || busy || !!recovery || editing || confirmingDelete}
        onClick={() => { setConfirmingDelete(true); setError(''); setMessage(''); }}>
        删除正式记录
      </button>
    </div>
    {confirmingDelete && <div className="record-delete-confirm" role="alertdialog" aria-label="确认删除正式记录" aria-modal="false">
      <h4>确认删除这条正式记录？</h4>
      <p>对象：{categoryLabels[displayed.category] ?? displayed.category}，发生于 {displayTime(displayed.occurredAt)}。</p>
      <p>删除会同时移除这条记录的全部修订版本、成绩或沟通明细，并使引用它的未发送反馈草稿失效。若没有其他有效记录使用关联原话，原话和记录审计正文也会清除。</p>
      <p>此前保存的反馈报告仍保留生成时的依据。此操作不可撤销，备份恢复不会让这条记录重新出现。</p>
      {deleteUncertain && <p role="status">当前无法确认服务器是否已完成删除；关闭窗口不会撤销已提交请求。再次打开后可用同一个请求编号读取结果或安全重放。</p>}
      <div className="dialog-actions">
        <button type="button" className="button secondary" disabled={busy} onClick={() => {
          setConfirmingDelete(false);
          if (!deleteUncertain) deleteKey.current = null;
        }}>{deleteUncertain ? '关闭并保留状态' : '取消'}</button>
        <button type="button" className="button danger" disabled={busy || disabled} onClick={() => void deleteCurrent()}>
          {busy ? '正在删除…' : deleteUncertain ? '使用同一请求重试' : '确认删除'}
        </button>
      </div>
    </div>}
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {recovery && <div className="button-row">
      <button className="button secondary" disabled={busy} onClick={() => void refresh()}>刷新并核对记录</button>
      {recovery === 'loaded' && <button className="button secondary" disabled={busy || disabled} onClick={() => { setRecovery(null); setError(''); setMessage(unchanged ? '当前记录已是所选状态，无需重复保存。' : '已核对最新记录，请确认是否保存所选范围。'); }}>已核对，保留选择继续</button>}
    </div>}
  </article>;
}
