import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../api/client';
import { deactivate, deactivationStatus, type PrivacyDeactivationRequest } from '../api/privacy';
import { DeactivationReceipt } from './DeactivationReceipt';
import { Card, CardContent } from './ui/card';

export function AccountDeactivation({ ownerKey }: { ownerKey: string }) {
  const [request, setRequest] = useState<PrivacyDeactivationRequest | null>(null);
  const [credential, setCredential] = useState('');
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [confirm, setConfirm] = useState('');
  const [checked, setChecked] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [recoveringCredential, setRecoveringCredential] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const generation = useRef(0);
  async function readCurrent(generationId: number) {
    setBusy(true); setMessage('');
    try {
      const current = await deactivationStatus();
      if (generation.current !== generationId) return;
      setRequest(current); setChecked(true); setUncertain(false);
    } catch {
      if (generation.current === generationId) setMessage('暂时无法核验原请求。请查询原状态，尚不能确认是否已受理。');
    } finally { if (generation.current === generationId) setBusy(false); }
  }
  useEffect(() => {
    const current = ++generation.current;
    setRequest(null); setCredential(''); setPassword(''); setConfirm(''); setEmail(''); setChecked(false); setUncertain(false); setRecoveringCredential(false);
    void readCurrent(current);
    return () => { generation.current++; };
  }, [ownerKey]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    const current = generation.current;
    setBusy(true); setMessage('');
    try {
      const accepted = await deactivate({ email, password, confirm });
      if (generation.current !== current) return;
      if (request && accepted.requestId !== request.requestId) {
        setUncertain(true); setRecoveringCredential(false);
        setMessage('凭据核验结果与原请求不一致，请查询原请求状态。'); return;
      }
      setRequest(accepted); setCredential(accepted.receiptCredential); setUncertain(false); setRecoveringCredential(false);
    } catch (error) {
      if (generation.current !== current) return;
      const rejected = error instanceof ApiError && [400, 401, 429].includes(error.status ?? 0);
      setUncertain(!rejected);
      if (!rejected) setRecoveringCredential(false);
      setMessage(rejected ? error.message : '受理结果尚未确认。请查询原请求状态，避免重复操作。');
    } finally {
      if (generation.current === current) { setPassword(''); setConfirm(''); setBusy(false); }
    }
  }
  function saveCredential() {
    const blob = new Blob([JSON.stringify({ credential, expiresAt: request?.receiptExpiresAt })], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a'); link.href = url; link.download = 'deactivation-receipt.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
  return <Card className="white-card settings-form"><CardContent><section aria-label="注销账号">
    <h2>注销账号</h2>
    <p>提交后进入维护处理队列，账号与数据尚未删除。实际完成后账号将无法登录，请先下载需要保留的数据。</p>
    {request && <><DeactivationReceipt request={request} /><button className="button secondary" disabled={busy} onClick={() => {
      setRecoveringCredential(true); setUncertain(false); setPassword(''); setConfirm(''); setMessage('');
    }}>恢复/更新只读查询凭据</button></>}
    {checked && !uncertain && (!request || recoveringCredential) && <form onSubmit={event => void submit(event)}>
      {request && <p>重新核验将取回原请求的只读凭据，处理仍按原请求进行。</p>}
      <label>账号邮箱<input type="email" value={email} onChange={event => setEmail(event.target.value)} required autoComplete="email" disabled={busy} /></label>
      <label>当前密码<input type="password" value={password} onChange={event => setPassword(event.target.value)} required autoComplete="current-password" disabled={busy} /></label>
      <label>再次输入邮箱确认<input value={confirm} onChange={event => setConfirm(event.target.value)} required autoComplete="off" disabled={busy} /></label>
      <button className="button secondary" disabled={busy}>{request ? '确认恢复/更新只读查询凭据' : '提交注销请求'}</button>
      {request && <button type="button" className="button secondary" disabled={busy} onClick={() => {
        setRecoveringCredential(false); setPassword(''); setConfirm('');
      }}>取消凭据核验</button>}
    </form>}
    {credential && <div><p>请立即保存只读查询凭据。退出登录或注销后可凭它查询原结果；凭据到期后失效，请妥善保管。</p>
      <label>只读查询凭据<input value={credential} readOnly autoComplete="off" /></label>
      <button className="button secondary" onClick={saveCredential}>保存查询凭据</button></div>}
    <div className="button-row"><button className="button secondary" disabled={busy} onClick={() => void readCurrent(generation.current)}>查询原请求状态</button>
      <a href="/deactivation-result">使用只读凭据查询结果</a></div>
    {busy && <p role="status">正在核验…</p>}{message && <p role="alert">{message}</p>}
  </section></CardContent></Card>;
}
