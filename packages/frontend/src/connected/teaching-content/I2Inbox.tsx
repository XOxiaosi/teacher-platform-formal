import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui/button';
import { i2Api, type I2Package, type I2Registration } from './i2-api';
import { ApiError } from '../../api/client';
import { i2QuestionType } from './i2-display';
import './i2-inbox.css';

/** Mounted independently of the editor so refresh/errors never discard a teacher's draft. */
export function I2Inbox({ teacherId, onRegistered }: { teacherId: string; onRegistered: () => void }) {
  return <I2InboxAccount key={teacherId} onRegistered={onRegistered} />;
}
function I2InboxAccount({ onRegistered }: { onRegistered: () => void }) {
  const [rows, setRows] = useState<I2Package[]>([]);
  const [selected, setSelected] = useState<I2Package | null>(null);
  const [registration, setRegistration] = useState<I2Registration | null>(null);
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [unknown, setUnknown] = useState(false); const [notice, setNotice] = useState('');
  const unknownAction = useRef<'register' | 'deactivate'>('register');
  const alive = useRef(true); const epoch = useRef(0); const mutating = useRef(false);
  const operations = useRef(new Map<string, string>());
  const detailHeading = useRef<HTMLHeadingElement>(null); const refreshButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; epoch.current++; }; }, []);
  const load = useCallback(async () => {
    const scope = ++epoch.current; setBusy(true); setError('');
    try { const result = await i2Api.list(); if (alive.current && scope === epoch.current) setRows(result.items); }
    catch (failure) { if (alive.current && scope === epoch.current) setError(message(failure)); }
    finally { if (alive.current && scope === epoch.current) setBusy(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (selected) detailHeading.current?.focus(); }, [selected?.id]);
  useEffect(() => { if (selected && notice && !busy) detailHeading.current?.focus(); }, [notice, busy, selected?.id]);
  const open = async (row: I2Package) => {
    if (mutating.current || busy) return;
    const scope = ++epoch.current; setBusy(true); setError(''); setSelected(null); setRegistration(null); setUnknown(false); setNotice('');
    try { const result = row.unavailable ? row : await i2Api.get(row.id); if (alive.current && scope === epoch.current) { setSelected(result); setRegistration(result.registration ?? null); } }
    catch (failure) { if (alive.current && scope === epoch.current) { setSelected({ ...row, unavailable: true, title: '交接审计记录', questions: undefined }); setError(message(failure)); } }
    finally { if (alive.current && scope === epoch.current) setBusy(false); }
  };
  const act = async (kind: 'register' | 'deactivate' | 'query') => {
    if (!selected || mutating.current || busy) return;
    const row = selected; const scope = epoch.current; mutating.current = true; setBusy(true); setError(''); setNotice('');
    const key = `${kind}:${row.id}:${row.payloadDigest}`;
    const requestId = operations.current.get(key) ?? crypto.randomUUID(); operations.current.set(key, requestId);
    try {
      if (kind === 'register') {
        const result = await i2Api.register(row.id, requestId, row.payloadDigest);
        if (!alive.current || scope !== epoch.current) return;
        setRegistration(result); setUnknown(false); setNotice('试卷已登记并冻结。'); onRegistered();
      } else if (kind === 'query') {
        if (unknown && unknownAction.current === 'deactivate') {
          const result = await i2Api.list();
          if (!alive.current || scope !== epoch.current) return;
          const current = result.items.find(item => item.id === row.id);
          if (!current) throw new Error('尚未找到原停用对象，请保留页面并重试查询。');
          setSelected({ ...row, status: current.status }); setUnknown(false);
          setNotice(current.status === 'inactive' ? '已找回原停用结果。' : '尚未停用，可用原操作编号重试。'); return;
        }
        const result = await i2Api.registration(row.id);
        if (!alive.current || scope !== epoch.current) return;
        setRegistration(result.registration); setUnknown(false);
        setNotice(result.registration ? '已找回原登记回执。' : '尚无登记结果，可用原操作编号重新登记。');
        if (result.registration) onRegistered();
      } else {
        await i2Api.deactivate(row.id, requestId);
        if (!alive.current || scope !== epoch.current) return;
        setSelected({ ...row, status: 'inactive' }); setNotice(registration ? '已停用；冻结试卷与原映射保留。' : '已停用；材料保留，不会新建正式试卷。'); onRegistered();
      }
    } catch (failure) {
      if (alive.current && scope === epoch.current) {
        setError(message(failure));
        if (kind !== 'query' && (!(failure instanceof ApiError) || failure.status === null || failure.status === 408 || failure.status >= 500)) { unknownAction.current = kind; setUnknown(true); }
      }
    } finally { mutating.current = false; if (alive.current && scope === epoch.current) setBusy(false); }
  };
  return <section className="i2-inbox white-card" aria-label="题库试卷交接">
    <div className="i2-inbox-heading"><div><h2>题库交接</h2><p>收到的材料需由你核对并主动登记。登记后保留固定版本。</p></div>
      <Button ref={refreshButton} type="button" variant="outline" disabled={busy || unknown} onClick={() => { setSelected(null); setRegistration(null); void load(); }}>刷新交接</Button></div>
    {busy && <p role="status">正在读取或核验权限…</p>}
    {error && <p role="alert" className="content-message error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!selected && !busy && !rows.length && !error && <p>暂无待登记的题库试卷。</p>}
    {!selected && <ul className="i2-package-list">{rows.map(row => <li key={row.id}><Button type="button" variant="ghost" disabled={busy} onClick={() => void open(row)}>{row.title || '交接审计记录'}{row.assessmentRef && ` · 发布版 ${row.assessmentRef.releaseVersion}`} · {stateLabel(row.status === 'inactive' ? 'inactive' : row.registrationState)}</Button></li>)}</ul>}
    {selected && <div className="i2-package-detail">
      <h3 tabIndex={-1} ref={detailHeading}>{selected.title || '交接审计记录'}</h3><p>{selected.assessmentRef && `发布版 ${selected.assessmentRef.releaseVersion} · `}{selected.status === 'inactive' ? '已停用' : registration ? '已登记，内容冻结' : stateLabel(selected.registrationState)}</p>
      <p className="i2-digest">内容摘要：{selected.payloadDigest}</p>
      {selected.restoredIdentity && <p role="note">此材料已迁移恢复。原接收与登记回执保持原签发身份，下方显示恢复后的本地映射。</p>}
      {selected.diagnostic && <p role="note">{selected.diagnostic}</p>}
      {selected.questions && <div className="content-table-scroll"><table className="content-table"><thead><tr><th>题号</th><th>题型</th><th>满分</th><th>知识点</th></tr></thead><tbody>{selected.questions.map(q => <tr key={q.itemId}><th scope="row">{q.displayNumber}</th><td>{i2QuestionType(q.type)}</td><td>{q.maxScore}</td><td>{q.knowledgePoints?.join('、') || '—'}</td></tr>)}</tbody></table></div>}
      {registration && <div role="status"><p>本地试卷：{registration.examId} · 固定版本 {registration.documentVersion}</p><p>已保存 {registration.items.length} 个题项映射。</p></div>}
      <div className="i2-package-actions">{unknown || selected.unavailable ? <Button type="button" disabled={busy} onClick={() => void act('query')}>{unknown && unknownAction.current === 'deactivate' ? '查询原停用结果' : '查询原登记结果'}</Button> : !registration && selected.status !== 'inactive' && selected.accessState === 'available' ? <Button type="button" disabled={busy} onClick={() => void act('register')}>核对完成，登记为正式试卷</Button> : null}
        {!unknown && selected.status !== 'inactive' && <Button type="button" variant="outline" disabled={busy} onClick={() => void act('deactivate')}>停用此试卷</Button>}
        <Button type="button" variant="ghost" disabled={busy || unknown} onClick={() => { epoch.current++; setSelected(null); setRegistration(null); setError(''); setNotice(''); void load().then(() => requestAnimationFrame(() => refreshButton.current?.focus())); }}>返回交接列表</Button></div>
    </div>}
  </section>;
}
function message(error: unknown) { return error instanceof Error ? error.message : '操作尚未确认，请查询原结果。'; }
function stateLabel(state: string) { return state === 'registered' ? '已登记' : state === 'pending' || state === 'received' ? '待你登记' : state === 'inactive' ? '已停用' : '待核对状态'; }
