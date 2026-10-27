import { useState, type FormEvent } from 'react';
import { deactivationResult, type PrivacyDeactivationRequest } from '../api/privacy';
import { DeactivationReceipt } from '../components/DeactivationReceipt';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Card, CardContent } from '../components/ui/card';

export function DeactivationResultPage() {
  const [credential, setCredential] = useState('');
  const [receipt, setReceipt] = useState<PrivacyDeactivationRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function lookup(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); setReceipt(null);
    try { setReceipt(await deactivationResult(credential.trim())); }
    catch { setError('暂未取得有效回执，请核对凭据及有效期后查询原结果。'); }
    finally { setBusy(false); }
  }
  return <main className="auth-shell auth-login-area"><section className="auth-login-wrap" style={{ minWidth: 0, overflowWrap: 'anywhere' }} aria-labelledby="deactivation-result-title">
    <p className="auth-kicker">注销回执</p><h1 id="deactivation-result-title">查询注销结果</h1>
    <p className="auth-intro">只读查询不需要登录，仅返回这次请求的处理状态。请使用受理时保存的限时凭据。</p>
    <Card className="auth-card"><CardContent><form onSubmit={event => void lookup(event)} aria-labelledby="deactivation-result-title"><label>只读查询凭据<Input type="password" autoComplete="off" value={credential} required disabled={busy}
      onChange={event => { setCredential(event.target.value); setReceipt(null); setError(''); }} /></label>
      <Button className="auth-submit" disabled={busy}>{busy ? '查询中…' : '查询原结果'}</Button></form></CardContent></Card>
    {receipt && <div className="auth-account"><DeactivationReceipt request={receipt} /></div>}
    {error && <p className="auth-error" role="alert">{error}</p>}
    <p className="auth-alternate"><a href="/">返回登录入口</a></p>
  </section></main>;
}
