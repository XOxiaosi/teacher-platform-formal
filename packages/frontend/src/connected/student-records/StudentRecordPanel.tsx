import { useCallback, useEffect, useRef, useState } from 'react';
import type { StudentRecordItem } from '../../api/types';
import { RecordCard } from './RecordCard';
import { RecordEditor } from './RecordEditor';
import { loadRecords, messageOf } from './load-records';
import './student-records.css';

export interface StudentRecordPanelProps {
  teacherId: string;
  studentId: string;
  refreshToken?: unknown;
  onRecordsChanged?: () => Promise<void>;
}

export function StudentRecordPanel(props: StudentRecordPanelProps) {
  return <ScopedRecordPanel key={`${props.teacherId}:${props.studentId}`} {...props} />;
}

function ScopedRecordPanel({ teacherId, studentId, refreshToken, onRecordsChanged }: StudentRecordPanelProps) {
  const [records, setRecords] = useState<StudentRecordItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [sourceEpoch, setSourceEpoch] = useState(0);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState('');
  const live = useRef(false);
  const sequence = useRef(0);
  useEffect(() => { live.current = true; return () => { live.current = false; sequence.current += 1; }; }, []);
  const reload = useCallback(async () => {
    const request = ++sequence.current;
    setLoading(true); setError('');
    try {
      const result = await loadRecords(teacherId, studentId);
      if (!live.current || request !== sequence.current) return null;
      setRecords(result); setSourceEpoch((old) => old + 1);
      return result;
    } catch (cause) {
      if (live.current && request === sequence.current) setError(messageOf(cause));
      return null;
    } finally {
      if (live.current && request === sequence.current) setLoading(false);
    }
  }, [teacherId, studentId]);
  useEffect(() => { void reload(); }, [reload, refreshToken]);
  const changed = async (_record: StudentRecordItem) => {
    if (!live.current) return;
    const latest = await reload();
    if (!latest) throw new Error('记录已保存，但列表刷新失败。请刷新记录核对，无需重复保存。');
    if (onRecordsChanged) await onRecordsChanged();
  };
  const deleted = async (recordIds: string[]) => {
    if (!live.current) return;
    const removed = new Set(recordIds);
    setRecords((current) => current.filter((record) => !removed.has(record.id)));
    setSourceEpoch((old) => old + 1);
    setNotice('正式记录已删除；本页已立即移除该记录及其修订版本。');
    const relatedRefresh = onRecordsChanged ? Promise.resolve().then(onRecordsChanged) : Promise.resolve();
    const latest = await reload();
    let relatedRefreshFailed = false;
    try { await relatedRefresh; }
    catch { relatedRefreshFailed = true; }
    if (!latest) {
      setNotice(relatedRefreshFailed
        ? '删除已完成，但记录列表和其他资料区域暂未刷新。请稍后刷新，无需再次删除。'
        : '删除已完成，但列表暂未重新读取。请稍后刷新，无需再次删除。');
      return;
    }
    if (relatedRefreshFailed) setNotice('删除已完成，其他资料区域暂未刷新。请刷新资料，无需再次删除。');
  };
  const afterCreate = async () => {
    setCreating(false);
    const latest = await reload();
    if (!latest) { setNotice('记录已保存，但列表刷新失败。请刷新记录核对，无需重复保存。'); return; }
    setNotice('教学记录已保存。教师原话与正式内容分开留存，审核和分享范围待你核对。');
    if (onRecordsChanged) {
      try { await onRecordsChanged(); }
      catch { setNotice('教学记录已保存，学生资料页暂未同步。请刷新资料，无需重复保存。'); }
    }
  };
  const reconcile = async () => {
    const latest = await reload();
    if (latest === null) throw new Error('未能读取完整记录，请重试核对；保存结果仍未确认。');
    return latest;
  };
  return <section className="student-record-panel" aria-label="正式学生记录">
    <div className="record-panel-heading"><h2>教学记录</h2><div className="button-row"><button className="button secondary small" onClick={() => setCreating((old) => !old)} disabled={loading}>{creating ? '收起新增记录' : '新增教学记录'}</button><button className="button secondary small" onClick={() => void reload()} disabled={loading}>刷新记录</button></div></div>
    {notice && <p role="status">{notice}</p>}
    {creating && <RecordEditor teacherId={teacherId} studentId={studentId} onCancel={() => setCreating(false)} onSaved={afterCreate}
      onReconcile={reconcile} />}
    {loading && <p role="status">正在读取全部记录…</p>}
    {error && <p role="alert">本次未能读取完整记录。{error}{records.length > 0 && ' 下方保留上次记录，请刷新核对后再操作。'}</p>}
    {!loading && !error && <p className="record-count">共 {records.length} 条记录 · 时间均为北京时间</p>}
    {!loading && !error && !records.length && <p className="empty">暂无已保存记录</p>}
    {records.map((record) => <RecordCard key={record.id} teacherId={teacherId} studentId={studentId}
      record={record} sourceEpoch={sourceEpoch} disabled={loading || !!error} onSaved={changed} onDeleted={deleted}
      onRefresh={async () => (await reload())?.find((item) => item.id === record.id) ?? null}
      onReconcile={reconcile} />)}
  </section>;
}
