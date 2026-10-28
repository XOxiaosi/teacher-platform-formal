import { useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { WechatMessageActivity } from './WechatMessageActivity';
import { beginWechatConnection, cancelWechatConnection, getWechatConnection, pollWechatConnection, unbindWechatConnection,
  type WechatConnection as Connection, type WechatLoginAttempt } from '../api/wechat';

const labels: Record<Connection['status'], string> = {
  unavailable: '暂不可用', disconnected: '尚未连接', pending: '等待扫码', scanned: '等待手机确认',
  verification_required: '需要验证码', expired: '二维码已过期', failed: '连接失败', connecting: '正在连接', connected: '已连接',
};
const message = (error: unknown) => error instanceof Error ? error.message : '微信连接暂时不可用，请重试';

export function WechatConnection({ embedded = false }: { embedded?: boolean }) {
  const [connection, setConnection] = useState<Connection | null>(null);
  const [attempt, setAttempt] = useState<WechatLoginAttempt | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmUnbind, setConfirmUnbind] = useState(false);
  const [verificationCode, setVerificationCode] = useState('');
  const [secondsLeft, setSecondsLeft] = useState(0);
  const generation = useRef(0);
  const activeAttempt = useRef<WechatLoginAttempt | null>(null);
  const mounted = useRef(true);
  const awaitingScan = !!attempt && ['pending', 'scanned', 'verification_required'].includes(connection?.status ?? '');
  async function refresh() {
    setError('');
    try { const result = await getWechatConnection(); if (mounted.current) setConnection(result); }
    catch (failure) { if (mounted.current) setError(message(failure)); }
  }
  useEffect(() => {
    mounted.current = true; void refresh();
    return () => {
      mounted.current = false; generation.current += 1;
      const current = activeAttempt.current; activeAttempt.current = null;
      if (current) void cancelWechatConnection(current.state).catch(() => undefined);
    };
  }, []);
  useEffect(() => {
    if (!attempt || !awaitingScan) return;
    const deadline = performance.now() + attempt.expiresInMs;
    const current = generation.current;
    const update = () => {
      if (current !== generation.current) return;
      const remaining = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
      setSecondsLeft(remaining);
      if (remaining) return;
      const expiredGeneration = ++generation.current;
      setBusy(false);
      setConnection(previous => ({ available: true, bound: previous?.bound ?? false, status: 'expired' }));
      // Reconcile a phone confirmation that won the server-side cancellation
      // race. Never manufacture success from a client timer or a QR scan alone.
      void cancelWechatConnection(attempt.state).then(() => getWechatConnection()).then(result => {
        if (mounted.current && expiredGeneration === generation.current && result.bound) {
          activeAttempt.current = null; setAttempt(null); setConnection(result);
        }
      }).catch(failure => { if (mounted.current && expiredGeneration === generation.current) setError(message(failure)); });
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [attempt, awaitingScan]);
  useEffect(() => {
    if (attempt || !connection?.available || !['connecting', 'connected'].includes(connection.status)) return;
    const current = generation.current; let cancelled = false; let timer: ReturnType<typeof setTimeout>;
    async function readStatus() {
      try {
        const result = await getWechatConnection();
        if (!cancelled && current === generation.current) setConnection(result);
      } catch (failure) { if (!cancelled && current === generation.current) setError(message(failure)); }
      if (!cancelled && current === generation.current) timer = setTimeout(() => void readStatus(), 5000);
    }
    timer = setTimeout(() => void readStatus(), 2000);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [attempt, connection?.available, connection?.status]);
  useEffect(() => {
    if (!attempt || ['verification_required', 'expired', 'failed'].includes(connection?.status ?? '')) return;
    const current = generation.current;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await pollWechatConnection(attempt!.state);
        if (cancelled || current !== generation.current) return;
        setConnection({ available: true, ...next });
        if (next.status === 'connected') { activeAttempt.current = null; setAttempt(null); return; }
        if (['expired', 'failed', 'verification_required'].includes(next.status)) return;
        timer = setTimeout(() => void poll(), 2000);
      } catch (failure) {
        if (!cancelled && current === generation.current) { setError(message(failure)); setConnection(previous => ({ available: true, bound: previous?.bound ?? false, status: 'failed' })); }
      }
    }
    timer = setTimeout(() => void poll(), 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [attempt, connection?.status === 'verification_required', connection?.status === 'expired' || connection?.status === 'failed']);
  async function begin() {
    const current = ++generation.current; setBusy(true); setError(''); setAttempt(null); setVerificationCode('');
    const prior = activeAttempt.current; activeAttempt.current = null;
    try {
      if (prior) await cancelWechatConnection(prior.state);
      const result = await beginWechatConnection();
      if (!mounted.current || current !== generation.current) { await cancelWechatConnection(result.state); return; }
      activeAttempt.current = result; setAttempt(result);
      setConnection(previous => ({ available: true, bound: previous?.bound ?? false, status: 'pending' }));
    } catch (failure) { if (mounted.current && current === generation.current) setError(message(failure)); }
    finally { if (mounted.current && current === generation.current) setBusy(false); }
  }
  async function cancel() {
    generation.current += 1; setBusy(true); setError('');
    const current = activeAttempt.current; activeAttempt.current = null; setAttempt(null);
    try { if (current) await cancelWechatConnection(current.state); await refresh(); }
    catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }
  async function unbind() {
    generation.current += 1; setBusy(true); setError(''); setAttempt(null); activeAttempt.current = null;
    try { await unbindWechatConnection(); setConfirmUnbind(false); await refresh(); }
    catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }
  async function verify() {
    if (!attempt) return;
    const current = generation.current; setBusy(true); setError('');
    try {
      const result = await pollWechatConnection(attempt.state, verificationCode);
      if (mounted.current && current === generation.current) setConnection({ available: true, ...result });
    } catch (failure) { if (mounted.current && current === generation.current) setError(message(failure)); }
    finally { if (mounted.current && current === generation.current) setBusy(false); }
  }
  const showQr = attempt && awaitingScan;
  return <section className={embedded ? "settings-stack" : "page settings-configuration"}>
    {!embedded && <header className="page-header"><div><h1>微信连接</h1><p>在微信中继续你的教学工作，资料与网页保持一致。</p></div><Button asChild variant="outline"><a href="#/settings">返回设置</a></Button></header>}
    <Card className="white-card settings-form wechat-connection"><CardContent>
      <div className="settings-card-heading"><h2>微信 ChatBot</h2><Badge variant={connection?.status === 'connected' ? 'default' : 'secondary'}>{connection ? labels[connection.status] : '正在查询'}</Badge></div>
      {error && <p role="alert">{error}</p>}
      {!connection ? <p role="status">正在读取微信连接状态…</p> : connection.status === 'unavailable'
        ? <p>微信连接服务暂不可用，请稍后重试或联系工作室管理员。</p>
        : connection.status === 'connected' ? <p role="status">微信已连接。你可以在微信私聊中发起教学查询、整理资料，并核对重要操作。</p>
        : connection.status === 'connecting' ? <p role="status">微信关联已保存，正在建立消息连接，请稍候。</p>
        : <p role="status">{labels[connection.status]}。{connection.bound ? '已有微信关联仍保留，可以重新扫码恢复连接。' : '请使用你自己的微信扫码，并在手机上确认。'}</p>}
      <p className="settings-helper">如果正在手机上查看本页，请先在电脑或另一块屏幕打开本页，再使用手机微信扫码。</p>
      <p className="settings-helper">打开二维码 → 用微信扫一扫并在手机确认 → 在微信机器人私聊中继续。使用期间请保持这台电脑上的教师工作台服务运行。</p>
      <p className="settings-helper">表达清楚的指令会直接执行，含糊时再向你确认；网页操作不会自动发微信通知。</p>
      {showQr && <div className="wechat-login-qr"><QRCodeSVG value={attempt.qrContent} size={224} marginSize={4} title="使用手机微信扫描连接二维码" /><p className="settings-helper">二维码剩余 {secondsLeft} 秒，过期后可刷新</p></div>}
      {connection?.status === 'verification_required' && <div><label htmlFor="wechat-verification">手机微信显示的验证码</label><Input id="wechat-verification" inputMode="numeric" value={verificationCode} onChange={event => setVerificationCode(event.target.value.replace(/\D/g, ''))} maxLength={12} /><Button disabled={busy || !/^\d{4,12}$/.test(verificationCode)} onClick={() => void verify()}>提交验证码</Button></div>}
      <div className="button-row">
        {connection?.available && <Button disabled={busy} onClick={() => void begin()}>{attempt ? '刷新二维码' : connection.bound ? '重新连接' : '打开连接二维码'}</Button>}
        {attempt && <Button disabled={busy} variant="outline" onClick={() => void cancel()}>取消连接</Button>}
        <Button disabled={busy || !!attempt} variant="outline" onClick={() => void refresh()}>刷新状态</Button>
        {connection?.bound && <Button disabled={busy} variant="outline" onClick={() => setConfirmUnbind(true)}>解除关联</Button>}
      </div>
      {confirmUnbind && <div role="alertdialog" aria-labelledby="wechat-unbind-title"><h3 id="wechat-unbind-title">解除微信关联？</h3><p>解除后将停止此微信的教学消息处理。学生档案和教学资料会继续保留。</p><div className="button-row"><Button disabled={busy} variant="outline" onClick={() => setConfirmUnbind(false)}>保留关联</Button><Button disabled={busy} onClick={() => void unbind()}>确认解除关联</Button></div></div>}
    </CardContent></Card>
    {connection?.available && <WechatMessageActivity />}
  </section>;
}
