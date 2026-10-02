import { randomBytes } from 'node:crypto';
import { err, notFound, ok, validationError, type CommonError, type Result } from '@teacher-platform/contracts';
import type { IlinkLoginProvider, IlinkSession } from './ilink-login-provider.js';
import type { WechatSessionRepository } from './wechat-session-repository.js';
import type { WechatDriverStatus } from './types.js';

export type WechatConnectionStatus = 'disconnected' | 'pending' | 'scanned' | 'verification_required' | 'expired' | 'failed' | 'connecting' | 'connected';
export interface WechatConnectionView { status: WechatConnectionStatus; bound: boolean; }
export interface WechatConnectionService {
  read(teacherId: string): Promise<Result<WechatConnectionView, CommonError>>;
  begin(teacherId: string): Promise<Result<{ state: string; qrContent: string; expiresInMs: number }, CommonError>>;
  poll(teacherId: string, state: string, verificationCode?: string): Promise<Result<WechatConnectionView, CommonError>>;
  cancel(teacherId: string, state: string): Promise<Result<{ cancelled: boolean; bound: boolean }, CommonError>>;
  unbind(teacherId: string): Promise<Result<void, CommonError>>;
}
interface Attempt { teacherId: string; qrcode: string; baseUrl?: string; expiresAt: number; status: WechatConnectionStatus; persisted?: boolean; polling?: Promise<Result<WechatConnectionView, CommonError>>; }

/** Login attempts belong to the authenticated teacher. Cancelling invalidates
 * in-flight provider results before they can persist or activate a session. */
export function createWechatConnectionService(options: {
  provider: IlinkLoginProvider; repository: WechatSessionRepository; ttlMs: number;
  activate(teacherId: string, session: IlinkSession): Promise<void>;
  deactivate(teacherId: string): Promise<void>;
  runtimeStatus(teacherId: string): Promise<WechatDriverStatus | null>;
  now?: () => number; maxAttempts?: number;
}): WechatConnectionService {
  const attempts = new Map<string, Attempt>();
  const locks = new Map<string, Promise<unknown>>();
  const now = options.now ?? (() => performance.now());
  async function locked<T>(teacherId: string, work: () => Promise<T>): Promise<T> {
    const previous = locks.get(teacherId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(work);
    locks.set(teacherId, next);
    try { return await next; } finally { if (locks.get(teacherId) === next) locks.delete(teacherId); }
  }
  function invalidate(teacherId: string) { for (const [state, entry] of attempts) if (entry.teacherId === teacherId) attempts.delete(state); }
  function prune() { for (const [state, entry] of attempts) if (entry.expiresAt <= now()) attempts.delete(state); }
  async function attemptView(teacherId: string, status: WechatConnectionStatus): Promise<Result<WechatConnectionView, CommonError>> {
    return ok({ status, bound: await options.repository.hasBinding(teacherId) });
  }
  async function view(teacherId: string): Promise<Result<WechatConnectionView, CommonError>> {
    const bound = await options.repository.hasBinding(teacherId);
    if (!bound) return ok({ status: 'disconnected', bound: false });
    const runtime = await options.runtimeStatus(teacherId);
    return ok({ status: runtime === 'connected' ? 'connected' : runtime === 'connecting' ? 'connecting' : 'failed', bound });
  }
  return {
    read: view,
    async begin(teacherId) {
      const reserved = await locked(teacherId, async () => {
        prune(); invalidate(teacherId);
        if (attempts.size >= (options.maxAttempts ?? 1000)) return null;
        const state = randomBytes(32).toString('base64url');
        const attempt: Attempt = { teacherId, qrcode: '', expiresAt: now() + options.ttlMs, status: 'pending' };
        attempts.set(state, attempt);
        return { state, attempt };
      });
      if (!reserved) return err(validationError('连接请求较多，请稍后重试'));
      const { state, attempt } = reserved;
      const created = await options.provider.create();
      if (attempts.get(state) !== attempt || attempt.expiresAt <= now()) return err(validationError('本次连接已取消或过期，请重新打开二维码'));
      if (!created.ok) { attempts.delete(state); return created; }
      attempt.qrcode = created.value.qrcode;
      return ok({ state, qrContent: created.value.qrContent, expiresInMs: Math.max(0, attempt.expiresAt - now()) });
    },
    async poll(teacherId, state, verificationCode) {
      const attempt = attempts.get(state);
      if (!attempt) return attemptView(teacherId, 'expired');
      if (attempt.teacherId !== teacherId) return err(notFound('连接请求不存在'));
      if (attempt.expiresAt <= now()) { attempts.delete(state); return attemptView(teacherId, 'expired'); }
      if (attempt.status === 'connected' || attempt.status === 'connecting') return view(teacherId);
      if (['expired', 'failed'].includes(attempt.status)) return attemptView(teacherId, attempt.status);
      if (verificationCode !== undefined && !/^\d{4,12}$/.test(verificationCode)) return err(validationError('请输入手机微信中显示的数字验证码', 'verificationCode'));
      if (attempt.polling) return attempt.polling;
      const polling = (async () => {
        const result = await options.provider.poll({ qrcode: attempt.qrcode, baseUrl: attempt.baseUrl, verificationCode });
        return locked(teacherId, async (): Promise<Result<WechatConnectionView, CommonError>> => {
          if (attempts.get(state) !== attempt || attempt.expiresAt <= now()) return attemptView(teacherId, 'expired');
          if (!result.ok) return result;
          if (result.value.status === 'redirect') {
            attempt.baseUrl = result.value.baseUrl; attempt.status = 'scanned';
            return attemptView(teacherId, 'scanned');
          }
          if (result.value.status !== 'confirmed') {
            attempt.status = result.value.status;
            return attemptView(teacherId, attempt.status);
          }
          const saved = await options.repository.save(teacherId, result.value.session);
          if (!saved.ok) { attempt.status = 'failed'; return saved; }
          attempt.persisted = true;
          attempt.status = 'connecting';
          try { await options.activate(teacherId, result.value.session); }
          catch { attempt.status = 'failed'; }
          return view(teacherId);
        });
      })();
      attempt.polling = polling;
      try { return await polling; } finally { attempt.polling = undefined; }
    },
    async cancel(teacherId, state) {
      const attempt = attempts.get(state);
      if (attempt && attempt.teacherId !== teacherId) return err(notFound('连接请求不存在'));
      return locked(teacherId, async () => {
        const committed = attempt?.persisted === true;
        attempts.delete(state);
        return ok({ cancelled: !committed, bound: await options.repository.hasBinding(teacherId) });
      });
    },
    async unbind(teacherId) {
      return locked(teacherId, async () => {
        invalidate(teacherId);
        const removed = await options.repository.remove(teacherId);
        if (!removed.ok) return removed;
        await options.deactivate(teacherId);
        return ok(undefined);
      });
    },
  };
}
