import { useRef, useState, type FormEvent } from 'react';
import { ArrowRight, BookOpen, CalendarDays, GraduationCap, LoaderCircle, MessageSquare } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { register } from '../api/auth';

interface RegisterPageProps {
  onRegistered: () => Promise<void>;
  currentAccount?: { displayName: string; email: string };
}

export function RegisterPage({ onRegistered, currentAccount }: RegisterPageProps) {
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting.current || currentAccount) return;
    setError('');
    const name = displayName.trim();
    const address = email.trim();
    if (!name || name.length > 80) { setError('姓名请填写 1–80 个字符。'); return; }
    if (address.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) { setError('请填写有效邮箱，最多 254 个字符。'); return; }
    if (password.length < 8 || password.length > 128) { setError('密码请使用 8–128 个字符。'); return; }
    if (password !== confirmPassword) { setError('两次输入的密码不一致，请重新确认。'); return; }
    submitting.current = true;
    setBusy(true);
    try {
      await register({ email: address, displayName: name, password });
      await onRegistered();
    } catch (registerError) {
      setError(registerError instanceof Error ? registerError.message : '注册失败，请稍后重试。');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return <main className="auth-shell auth-redesign auth-register">
    <aside className="auth-story">
      <a href="/" className="auth-brand"><GraduationCap size={30} /><span>教师工作室<small>TEACHING WORKSPACE</small></span></a>
      <div className="auth-story-content"><span className="auth-eyebrow">每一堂课，都值得被认真记录</span><h2>让教学更从容。<br /><span>让成长有迹可循。</span></h2><p>把记录、排课和家长沟通放在同一个空间，<br />留出更多时间，关注每一位学生。</p><div className="auth-features"><span><MessageSquare size={18} />AI 教学助手</span><span><CalendarDays size={18} />课程与日程</span><span><BookOpen size={18} />学生成长档案</span></div></div>
      <p className="auth-story-footer">专为个人教师设计的日常工作空间</p>
    </aside>
    <section className="auth-login-area"><div className="auth-login-wrap">
      <p className="auth-kicker">{currentAccount ? '当前账号' : '欢迎加入'}</p><h1 id="register-title">{currentAccount ? '你已登录教师工作台' : '注册教师账号'}</h1>
      {currentAccount ? <div className="auth-account">
        <p>当前登录：<strong>{currentAccount.displayName}</strong><br />{currentAccount.email}</p>
        <p>如需注册其他账号，请先在工作台退出当前账号。</p>
        <Button asChild className="auth-submit"><a href="/#/agent">进入当前账号工作台<ArrowRight size={17} /></a></Button>
      </div> : <>
        <p className="auth-intro">创建账号，开始使用你的个人教师工作空间。</p>
        <Card className="auth-card"><CardContent><form onSubmit={submit} aria-labelledby="register-title" noValidate aria-busy={busy}>
          <label htmlFor="register-name">姓名<Input id="register-name" autoComplete="name" placeholder="例如：张老师" value={displayName} onChange={(event) => setDisplayName(event.target.value)} maxLength={80} disabled={busy} required /></label>
          <label htmlFor="register-email">邮箱<Input id="register-email" type="email" autoComplete="email" placeholder="输入你的邮箱" value={email} onChange={(event) => setEmail(event.target.value)} maxLength={254} disabled={busy} required /></label>
          <label htmlFor="register-password">密码<Input id="register-password" type="password" autoComplete="new-password" placeholder="8–128 个字符" value={password} onChange={(event) => setPassword(event.target.value)} minLength={8} maxLength={128} disabled={busy} required /></label>
          <label htmlFor="register-confirm-password">确认密码<Input id="register-confirm-password" type="password" autoComplete="new-password" placeholder="再次输入密码" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} minLength={8} maxLength={128} disabled={busy} required /></label>
          {error && <p className="auth-error" role="alert">{error}</p>}
          <Button disabled={busy} className="auth-submit">{busy && <LoaderCircle className="animate-spin" />}{busy ? '注册中…' : '注册并进入工作台'}{!busy && <ArrowRight size={17} />}</Button>
        </form></CardContent></Card>
        <p className="auth-alternate">已有账号？<a href="/">返回登录</a></p>
      </>}
    </div></section>
  </main>;
}
