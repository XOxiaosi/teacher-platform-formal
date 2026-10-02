import { useState, type FormEvent } from 'react';
import { useAdminAuth } from '../app/admin-auth-context';

export function AdminBootstrapPage() {
  const { email: bootstrapEmail, bootstrapOwner, error: contextError, logout } = useAdminAuth();
  const [email, setEmail] = useState(bootstrapEmail ?? '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [complete, setComplete] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!confirmed || busy) return;
    if (password !== confirmPassword) { setError('两次输入的密码不一致。'); return; }
    setBusy(true); setError('');
    try {
      await bootstrapOwner(email.trim(), password);
      setComplete(true);
      setPassword(''); setConfirmPassword('');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '首位负责人未创建');
    } finally { setBusy(false); }
  }

  return <div className="admin-shell">
    <div className="admin-brand"><div className="brand-mark" aria-hidden="true">管</div><div className="brand-copy"><p className="eyebrow">后台管理</p><h1>教师 AI 工具平台</h1></div></div>
    <section className="admin-card page-card" aria-label="首次负责人引导">
      <p className="eyebrow">管理员身份设置</p><h2>创建首位平台负责人</h2>
      {complete ? <><p role="status">负责人已创建并登录。现在可以管理其他管理员身份。</p><a href="/admin/">进入管理后台</a></> : <>
        <p className="admin-subtitle">当前环境尚无管理员账号。此引导只可成功完成一次；创建后，环境引导凭据不再作为管理员身份使用。</p>
        <form className="admin-form" onSubmit={event => void submit(event)}>
          <label htmlFor="owner-email">负责人邮箱<input id="owner-email" type="email" autoComplete="email" value={email} onChange={event => setEmail(event.target.value)} required /></label>
          <label htmlFor="owner-password">设置密码（至少 12 位）<input id="owner-password" type="password" autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} minLength={12} required /></label>
          <label htmlFor="owner-password-confirm">再次输入密码<input id="owner-password-confirm" type="password" autoComplete="new-password" value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} minLength={12} required /></label>
          <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />我确认创建此邮箱对应的首位平台负责人</label>
          {(error || contextError) && <p className="admin-error" role="alert">{error || contextError}</p>}
          <button className="primary-action" type="submit" disabled={!confirmed || busy}>{busy ? '正在创建…' : '创建负责人'}</button>
        </form>
        <button className="secondary-action" type="button" onClick={() => void logout()}>退出引导</button>
      </>}
    </section>
  </div>;
}
