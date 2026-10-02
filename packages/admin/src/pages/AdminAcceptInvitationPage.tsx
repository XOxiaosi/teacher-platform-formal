import { useState, type FormEvent } from 'react';
import { acceptAdminInvitation } from '../api/adminAuth';

export function AdminAcceptInvitationPage({ token, onGoToLogin }: { token: string; onGoToLogin: () => void }) {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [accepted, setAccepted] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!confirmed || busy) return;
    if (password !== confirmPassword) { setError('两次输入的密码不一致。'); return; }
    setBusy(true); setError('');
    try {
      const account = await acceptAdminInvitation(token, password);
      setAccepted(true);
      setPassword(''); setConfirmPassword('');
      window.history.replaceState(null, '', window.location.pathname);
      document.title = `管理员邀请已接受 · ${account.email}`;
    } catch (failure) { setError(failure instanceof Error ? failure.message : '邀请未能接受'); }
    finally { setBusy(false); }
  }

  return <div className="admin-shell">
    <div className="admin-brand"><div className="brand-mark" aria-hidden="true">管</div><div className="brand-copy"><p className="eyebrow">后台管理</p><h1>教师 AI 工具平台</h1></div></div>
    <section className="admin-card page-card" aria-label="接受管理员邀请">
      <p className="eyebrow">管理员身份设置</p><h2>接受管理员邀请</h2>
      {accepted ? <><p role="status">邀请已接受。请使用刚设置的密码登录。</p><button className="primary-action" type="button" onClick={onGoToLogin}>前往登录</button></> : <>
        <p className="admin-subtitle">设置至少 12 位密码后，邀请令牌会立即失效。</p>
        <form className="admin-form" onSubmit={event => void submit(event)}>
          <label htmlFor="invite-password">设置密码<input id="invite-password" type="password" autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} minLength={12} required /></label>
          <label htmlFor="invite-password-confirm">再次输入密码<input id="invite-password-confirm" type="password" autoComplete="new-password" value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} minLength={12} required /></label>
          <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />我确认接受此管理员邀请并创建账号</label>
          {error && <p className="admin-error" role="alert">{error}</p>}
          <button className="primary-action" type="submit" disabled={!confirmed || busy}>{busy ? '正在保存…' : '接受邀请并设置密码'}</button>
        </form>
      </>}
    </section>
  </div>;
}
