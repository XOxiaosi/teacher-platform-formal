import { Router, type RequestHandler } from 'express';
import { parseSessionToken, type TokenAuthService, type AuthenticatedRequest } from '../../shared/http-auth/index.js';
import { createSlidingWindowLimiter } from '../../shared/rate-limit/index.js';
import type { WechatConnectionService } from './wechat-connection-service.js';
import type { WechatMessageActivity } from './wechat-message-history.js';

function sessionOnly(auth: TokenAuthService): RequestHandler {
  return async (req: AuthenticatedRequest, res, next) => {
    const token = parseSessionToken(req.headers.cookie);
    const result = token ? await auth.validateToken(token) : undefined;
    if (!result?.ok) { res.status(401).json({ ok: false, error: { code: 'PERMISSION_DENIED', message: '请先登录教师账号' } }); return; }
    req.teacherId = result.value.teacherId; next();
  };
}

/** Session-only account association; all secrets remain behind this router. */
export function createWechatConnectionRouter(auth: TokenAuthService, service: WechatConnectionService,
  listMessages?: (teacherId: string) => Promise<WechatMessageActivity[]>): Router {
  const router = Router();
  const limiter = createSlidingWindowLimiter({ maxKeys: 10_000 });
  router.use('/auth/wechat', sessionOnly(auth), (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  router.get('/auth/wechat/connection', async (req: AuthenticatedRequest, res) => {
    const result = await service.read(req.teacherId!);
    res.status(result.ok ? 200 : 500).json(result.ok ? { ok: true, data: { available: true, ...result.value } } : result);
  });
  if (listMessages) router.get('/auth/wechat/messages', async (req: AuthenticatedRequest, res) => {
    try { res.json({ ok: true, data: { items: await listMessages(req.teacherId!) } }); }
    catch { res.status(503).json({ ok: false, error: { code: 'INTERNAL_ERROR', message: '微信消息状态暂时无法读取，请稍后刷新' } }); }
  });
  router.post('/auth/wechat/qrcode', async (req: AuthenticatedRequest, res) => {
    const limit = await limiter.check(`begin:${req.teacherId}`, 60_000, 10);
    if (!limit.allowed) { res.status(429).json({ ok: false, error: { code: 'RATE_LIMITED', message: '二维码刷新较频繁，请稍后重试' } }); return; }
    const result = await service.begin(req.teacherId!);
    res.status(result.ok ? 200 : 503).json(result.ok ? { ok: true, data: result.value } : result);
  });
  router.post('/auth/wechat/login/status', async (req: AuthenticatedRequest, res) => {
    const state = req.body?.state;
    if (typeof state !== 'string' || !state || state.length > 128 || (req.body.verificationCode !== undefined && typeof req.body.verificationCode !== 'string')) {
      res.status(400).json({ ok: false, error: { code: 'VALIDATION_ERROR', message: '连接请求无效，请重新打开二维码' } }); return;
    }
    const result = await service.poll(req.teacherId!, state, req.body.verificationCode);
    res.status(result.ok ? 200 : result.error.code === 'NOT_FOUND' ? 404 : 400).json(result.ok ? { ok: true, data: result.value } : result);
  });
  router.post('/auth/wechat/cancel', async (req: AuthenticatedRequest, res) => {
    if (typeof req.body?.state !== 'string') { res.status(400).json({ ok: false, error: { code: 'VALIDATION_ERROR', message: '连接请求无效' } }); return; }
    const result = await service.cancel(req.teacherId!, req.body.state);
    res.status(result.ok ? 200 : 404).json(result.ok ? { ok: true, data: result.value } : result);
  });
  router.post('/auth/wechat/unbind', async (req: AuthenticatedRequest, res) => {
    const result = await service.unbind(req.teacherId!);
    res.status(result.ok ? 200 : 500).json(result.ok ? { ok: true, data: { unbound: true } } : result);
  });
  return router;
}

export function createUnavailableWechatConnectionRouter(auth: TokenAuthService): Router {
  const router = Router();
  router.get('/auth/wechat/connection', sessionOnly(auth), (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, data: { available: false, status: 'unavailable', bound: false } });
  });
  return router;
}
