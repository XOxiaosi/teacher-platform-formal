import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { createCommunication, listCommunications, updateCommunicationFollowUp, type CommunicationRecord, type CreateCommunication } from '../../api/communications';
import type { StudentRecordItem } from '../../api/types';
import { loadRecords, messageOf } from './load-records';
import { formatDateTime } from '../../shared/date-format';
import { Button } from '@/components/ui/button';
import './communication-panel.css';

const channelNames: Record<string, string> = { wechat: '微信', phone: '电话', offline: '线下', other: '其他' };
const directionNames: Record<string, string> = { inbound: '家长来信', outbound: '教师联系', two_way: '双方交流' };
const visibilityNames: Record<string, string> = { internal_only: '教师内部使用', parent_shareable: '可以用于家长材料', needs_review: '分享范围待核对' };
const reviewNames: Record<string, string> = { confirmed: '已确认', candidate: '待核对', draft: '待核对', rejected: '已否决', superseded: '已被更正' };
const inactive = (item: CommunicationRecord) => ['rejected', 'superseded'].includes(item.record.reviewStatus);
const lines = (value: string) => value.split('\n').map(line => line.trim()).filter(Boolean);
const localTime = (value?: string | null) => new Date((value ? Date.parse(value) : Date.now()) + 8 * 3600_000).toISOString().slice(0, 16);
const instant = (value: string) => new Date(`${value}:00+08:00`).toISOString();

export interface CommunicationPanelProps { teacherId: string; studentId: string; refreshToken?: unknown; onRecordsChanged?: () => Promise<void> }
export function CommunicationPanel(props: CommunicationPanelProps) { return <ScopedCommunicationPanel key={`${props.teacherId}:${props.studentId}`} {...props} />; }
function ScopedCommunicationPanel({ teacherId, studentId, refreshToken, onRecordsChanged }: CommunicationPanelProps) {
  const [items, setItems] = useState<CommunicationRecord[]>([]); const [pendingOnly, setPendingOnly] = useState(false);
  const [loading, setLoading] = useState(true); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [form, setForm] = useState<{ relatedRecordId?: string } | null>(null);
  const live = useRef(true); const sequence = useRef(0);
  useEffect(() => { live.current = true; return () => { live.current = false; sequence.current += 1; }; }, []);
  const reload = useCallback(async () => {
    const current = ++sequence.current; setLoading(true); setError('');
    try { const data = await listCommunications(teacherId, studentId); if (live.current && current === sequence.current) setItems(data); }
    catch (failure) { if (live.current && current === sequence.current) setError(messageOf(failure)); }
    finally { if (live.current && current === sequence.current) setLoading(false); }
  }, [teacherId, studentId]);
  useEffect(() => { void reload(); }, [reload, refreshToken]);
  const changed = async () => {
    if (!live.current) return; setForm(null); setNotice('沟通记录已保存。'); await reload();
    try { await onRecordsChanged?.(); } catch { if (live.current) setError('沟通已保存，相关学生资料未能刷新，请重新刷新。'); }
  };
  const visible = items.filter(item => !pendingOnly || (!inactive(item) && (item.detail.followUps.length || item.detail.nextContactAtTs)));
  return <section className="communication-panel" aria-label="家长沟通记录"><div className="communication-heading"><div><h2>家长沟通</h2><p className="communication-caption">登记实际沟通和后续工作，时间均为北京时间。</p></div><Button size="sm" variant="outline" onClick={() => { setForm({}); setNotice(''); }}>记录已发生的沟通</Button></div>
    {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error} 请刷新核对后再操作。</p>}
    <div className="communication-toolbar"><label className="communication-pending-filter"><input type="checkbox" checked={pendingOnly} onChange={event => setPendingOnly(event.target.checked)} /> 只看未完成跟进</label><Button variant="outline" size="sm" disabled={loading} onClick={() => void reload()}>刷新沟通</Button></div>
    {form && <CommunicationForm key={form.relatedRecordId ?? 'new'} teacherId={teacherId} studentId={studentId} relatedRecordId={form.relatedRecordId} onCancel={() => setForm(null)} onSaved={changed} />}
    {loading && <p role="status">正在读取沟通记录…</p>}
    {!loading && !error && !visible.length && <p className="empty">{pendingOnly ? '暂无未完成跟进' : '暂无沟通记录'}</p>}
    {visible.map(item => <article className="communication-entry" key={item.record.id}><header><strong>{formatDateTime(item.record.occurredAt)}</strong><span>{channelNames[item.detail.channel ?? ''] ?? '渠道待补充'} · {directionNames[item.detail.direction] ?? '方向待补充'}</span><small>{visibilityNames[item.record.visibility] ?? '分享范围待核对'} · {reviewNames[item.record.reviewStatus] ?? '状态待核对'}</small></header><p className="communication-text">{item.record.summary}</p>
      {(['parentConcerns', 'teacherResponses', 'agreements', 'followUps'] as const).map((field, index) => item.detail[field].length > 0 && <div key={field}><h3>{['家长关注点', '教师回应', '双方共识', '待跟进事项'][index]}</h3><ul>{item.detail[field].map((value, i) => <li key={`${field}-${i}`}>{value}</li>)}</ul></div>)}
      {item.detail.nextContactAtTs && <p>下次联系：{formatDateTime(item.detail.nextContactAtTs)}</p>}
      {typeof item.record.structuredData?.relatedRecordId === 'string' && <p>已关联原记录；可在本学生的已保存记录中查看。</p>}
      <div className="button-row"><Button variant="outline" size="sm" disabled={loading || !!error || inactive(item)} onClick={() => { setForm({ relatedRecordId: item.record.id }); setNotice(''); }}>补记沟通结果</Button></div>
      <FollowUpEditor key={item.detail.updatedAtTs} teacherId={teacherId} studentId={studentId} item={item} disabled={loading || !!error || inactive(item)} onSaved={changed} />
    </article>)}
  </section>;
}

function CommunicationForm({ teacherId, studentId, relatedRecordId, onCancel, onSaved }: { teacherId: string; studentId: string; relatedRecordId?: string; onCancel: () => void; onSaved: () => Promise<void> }) {
  const [summary, setSummary] = useState(''); const [occurredAt, setOccurredAt] = useState(localTime); const [nextContactAt, setNextContactAt] = useState('');
  const [channel, setChannel] = useState<CreateCommunication['channel']>('wechat'); const [direction, setDirection] = useState<CreateCommunication['direction']>('two_way');
  const [visibility, setVisibility] = useState<CreateCommunication['visibility']>('internal_only'); const [related, setRelated] = useState(relatedRecordId ?? '');
  const [fields, setFields] = useState({ parentConcerns: '', teacherResponses: '', agreements: '', followUps: '' });
  const [records, setRecords] = useState<StudentRecordItem[]>([]); const [recordError, setRecordError] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const saving = useRef(false); const requests = useRef(new Map<string, string>());
  useEffect(() => { let active = true; void loadRecords(teacherId, studentId).then(data => { if (active) setRecords(data.filter(item => item.reviewStatus !== 'superseded' && item.reviewStatus !== 'rejected')); }).catch(failure => { if (active) setRecordError(messageOf(failure)); }); return () => { active = false; }; }, [teacherId, studentId]);
  const submit = async (event: FormEvent) => {
    event.preventDefault(); if (saving.current) return; saving.current = true; setBusy(true); setError('');
    try {
      const body = { summary: summary.trim(), occurredAt: instant(occurredAt), channel, direction, visibility,
        parentConcerns: lines(fields.parentConcerns), teacherResponses: lines(fields.teacherResponses), agreements: lines(fields.agreements), followUps: lines(fields.followUps),
        ...(related && { relatedRecordId: related }), ...(nextContactAt && { nextContactAt: instant(nextContactAt) }) };
      const signature = JSON.stringify(body); if (!requests.current.has(signature)) requests.current.set(signature, crypto.randomUUID());
      await createCommunication(teacherId, studentId, { ...body, clientRequestId: requests.current.get(signature)! }); await onSaved();
    } catch (failure) { setError(messageOf(failure)); } finally { saving.current = false; setBusy(false); }
  };
  return <form className="communication-form" onSubmit={event => void submit(event)}><h3>{relatedRecordId ? '补记本次沟通结果' : '记录已发生的沟通'}</h3><label>沟通时间（北京时间）<input type="datetime-local" required value={occurredAt} onChange={event => setOccurredAt(event.target.value)} /></label><label>沟通渠道<select value={channel} onChange={event => setChannel(event.target.value as CreateCommunication['channel'])}>{Object.entries(channelNames).map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label><label>沟通方向<select value={direction} onChange={event => setDirection(event.target.value as CreateCommunication['direction'])}>{Object.entries(directionNames).map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label><label>实际沟通内容<textarea required maxLength={16000} value={summary} onChange={event => setSummary(event.target.value)} /></label>
    {(['parentConcerns', 'teacherResponses', 'agreements', 'followUps'] as const).map((field, index) => <label key={field}>{['家长关注点', '教师回应', '双方共识', '后续事项'][index]}（每行一项）<textarea value={fields[field]} onChange={event => setFields(old => ({ ...old, [field]: event.target.value }))} /></label>)}
    <label>下次联系时间（可选，北京时间）<input type="datetime-local" value={nextContactAt} onChange={event => setNextContactAt(event.target.value)} /></label><label>分享范围<select value={visibility} onChange={event => setVisibility(event.target.value as CreateCommunication['visibility'])}>{Object.entries(visibilityNames).map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label>
    <label>关联教学记录（可选）<select value={related} onChange={event => setRelated(event.target.value)}><option value="">不关联</option>{relatedRecordId && !records.some(item => item.id === relatedRecordId) && <option value={relatedRecordId}>本次沟通原记录</option>}{records.map(item => <option key={item.id} value={item.id}>{formatDateTime(item.occurredAt)} · {item.summary.slice(0, 70)}</option>)}</select></label>{recordError && <p role="alert">关联记录读取失败：{recordError}</p>}
    {error && <p role="alert">{error}</p>}<div className="dialog-actions"><Button type="button" variant="outline" disabled={busy} onClick={onCancel}>取消</Button><Button disabled={busy || !summary.trim()}>{busy ? '正在保存…' : '保存沟通记录'}</Button></div></form>;
}

function FollowUpEditor({ teacherId, studentId, item, disabled, onSaved }: { teacherId: string; studentId: string; item: CommunicationRecord; disabled: boolean; onSaved: () => Promise<void> }) {
  const [open, setOpen] = useState(false); const [followUps, setFollowUps] = useState(item.detail.followUps.join('\n'));
  const [nextContactAt, setNextContactAt] = useState(item.detail.nextContactAtTs ? localTime(item.detail.nextContactAtTs) : '');
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const saving = useRef(false);
  const submit = async (event: FormEvent) => { event.preventDefault(); if (saving.current) return; saving.current = true; setBusy(true); setError('');
    try { await updateCommunicationFollowUp(teacherId, studentId, item.record.id, { expectedUpdatedAt: item.detail.updatedAtTs, followUps: lines(followUps), nextContactAt: nextContactAt ? instant(nextContactAt) : null }); setOpen(false); await onSaved(); }
    catch (failure) { setError(messageOf(failure)); } finally { saving.current = false; setBusy(false); }
  };
  if (!open) return <Button variant="link" size="sm" disabled={disabled} onClick={() => setOpen(true)}>更新跟进安排</Button>;
  return <form className="communication-form" onSubmit={event => void submit(event)}><p>保留仍需完成的事项，移除已完成事项。实际处理结果请另行“补记沟通结果”，原沟通内容会保留。</p><label>仍需跟进（每行一项）<textarea value={followUps} onChange={event => setFollowUps(event.target.value)} /></label><label>下次联系时间（北京时间）<input type="datetime-local" value={nextContactAt} onChange={event => setNextContactAt(event.target.value)} /></label>{error && <p role="alert">{error}</p>}<div className="dialog-actions"><Button variant="outline" type="button" disabled={busy} onClick={() => setOpen(false)}>取消</Button><Button disabled={busy || disabled}>{busy ? '正在保存…' : '保存跟进安排'}</Button></div></form>;
}
