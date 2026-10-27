import { Router } from 'express';
import type { Response } from 'express';
import { randomUUID, createHash } from 'node:crypto';
import { internalError, notFound, rateLimited, validationError, type CommonError } from '@teacher-platform/contracts';
import type { Logger } from '../../shared/logger/index.js';
import { createRequireAuth, type AuthenticatedRequest } from '../middleware/require-auth.js';
import type { PrivacyRouterOptions } from './privacy.routes.js';
import { createPrivacyDeactivationService, type PublicDeactivationRequest } from './privacy-deactivation-service.js';

function statusFromError(error: CommonError): number {
  if (error.code === 'VALIDATION_ERROR') return 400;
  if (error.code === 'PERMISSION_DENIED') return 401;
  if (error.code === 'NOT_FOUND') return 404;
  if (error.code === 'RATE_LIMITED') return 429;
  return 500;
}

function sendError(res: Response, error: CommonError): void {
  res.status(statusFromError(error)).json({ ok: false, error });
}

function readStringBody(body: unknown, key: string): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const value = (body as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : undefined;
}

/** 隐私操作审计：结构化日志（actor=teacher；失败 action 追加 .failed）。 */
function recordAudit(logger: Logger | undefined, input: {
  actor: string;
  action: string;
  detail?: Record<string, unknown>;
  error?: unknown;
}): void {
  if (!logger) return;
  const action = input.error !== undefined ? `${input.action}.failed` : input.action;
  logger.info('privacy action', {
    actor: input.actor,
    action,
    ...(input.detail ?? {}),
    ...(input.error !== undefined ? { error: input.error } : {}),
  });
}

export function createPrivacyDeactivationRouter(options: PrivacyRouterOptions): Router {
  const router = Router();
  router.use(createPrivacyDeactivationResultRouter(options));
  const requireAuth = createRequireAuth(options.authService);
  const logger = options.logger;
  const service = createPrivacyDeactivationService(options);
  const confirmPhrase = options.confirmPhrase ?? 'DELETE';
  router.use('/privacy/deactivate', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  async function checkRateLimit(res: Response, teacherId: string, _kind: 'deactivate') {
    if (!options.limiter) return true;
    const result = await options.limiter.check(`privacy:deactivate:${teacherId}`,
      options.rateLimitConfig?.deactivateWindowMs ?? 600000, options.rateLimitConfig?.deactivateMax ?? 3);
    if (result.allowed) return true;
    res.setHeader('Retry-After', String(Math.max(1, Math.ceil(result.retryAfterMs / 1000))));
    sendError(res, rateLimited('操作过于频繁，请稍后重试'));
    return false;
  }
  // POST /api/v1/privacy/deactivate → 邮箱+密码双验证 + confirm 二次确认 → 持久受理，等待显式维护窗口
  router.post('/privacy/deactivate', requireAuth, async (req: AuthenticatedRequest, res) => {
    const teacherId = req.teacherId;
    if (!teacherId) {
      sendError(res, validationError('缺少身份信息', 'teacherId'));
      return;
    }
    if (!(await checkRateLimit(res, teacherId, 'deactivate'))) return;

    const email = readStringBody(req.body, 'email');
    const password = readStringBody(req.body, 'password');
    const confirm = readStringBody(req.body, 'confirm');
    if (email === undefined || password === undefined || confirm === undefined
      || Object.keys(req.body).some(key => !['email', 'password', 'confirm'].includes(key))) {
      recordAudit(logger, { actor: teacherId, action: 'privacy.deactivate', error: validationError('缺少字段', 'body') });
      sendError(res, validationError('请求体必须包含 email/password/confirm', 'body'));
      return;
    }

    // 1. 邮箱匹配（owner 隔离：只能注销当前 session 教师的账号）
    let teacher;
    try {
      teacher = await options.registryPrisma.teacherRegistry.findUnique({ where: { id: teacherId } });
    } catch {
      recordAudit(logger, { actor: teacherId, action: 'privacy.deactivate', error: 'account_unavailable' });
      res.status(503).json({ ok: false, error: internalError('账号暂时无法核验，请稍后重试。') });
      return;
    }
    if (!teacher) {
      recordAudit(logger, { actor: teacherId, action: 'privacy.deactivate', error: notFound('教师不存在') });
      sendError(res, notFound('教师不存在'));
      return;
    }
    if (teacher.email !== email.trim().toLowerCase()) {
      recordAudit(logger, { actor: teacherId, action: 'privacy.deactivate', error: validationError('邮箱与当前账号不匹配', 'email') });
      sendError(res, validationError('邮箱与当前账号不匹配', 'email'));
      return;
    }

    // 2. 密码验证（auth-service verifyCredentials，不签发会话；统一错误防枚举）
    const verified = await options.authService.verifyCredentials({ teacherId, email, password });
    if (!verified.ok) {
      const error = verified.error.code === 'PERMISSION_DENIED'
        ? validationError('邮箱或密码错误', 'password')
        : verified.error;
      recordAudit(logger, { actor: teacherId, action: 'privacy.deactivate', error });
      sendError(res, error);
      return;
    }

    // 3. 二次确认：confirm=邮箱 或 固定短语（服务端门禁；前端不传裸 confirm）
    const confirmOk = confirm.trim().toLowerCase() === email.trim().toLowerCase()
      || confirm.trim() === confirmPhrase;
    if (!confirmOk) {
      recordAudit(logger, { actor: teacherId, action: 'privacy.deactivate', error: validationError('二次确认不匹配', 'confirm') });
      sendError(res, validationError('二次确认不匹配（需输入邮箱或确认短语）', 'confirm'));
      return;
    }

    try {
      const accepted = await service.accept(teacherId, randomUUID());
      const data = { ...accepted.request, receiptCredential: accepted.receiptCredential };
      recordAudit(logger, { actor: teacherId, action: 'privacy.deactivate', detail: { requestId: data.requestId, status: data.status } });
      res.status(202).json({ ok: true, data });
    } catch {
      recordAudit(logger, { actor: teacherId, action: 'privacy.deactivate', error: 'request_unavailable' });
      res.status(503).json({ ok: false, error: internalError('注销请求暂时无法确认，请查询原请求状态。') });
    }
  });
  router.get('/privacy/deactivate/status', requireAuth, async (req: AuthenticatedRequest, res) => {
    if (Object.keys(req.query).length) { sendError(res, validationError('状态查询不接受其他账号或请求标识')); return; }
    try { res.json({ ok: true, data: await service.getOwner(req.teacherId!) }); }
    catch { res.status(503).json({ ok: false, error: internalError('暂时无法核验原注销请求，请稍后查询。') }); }
  });
  return router;
}

/** Public capability permits read-only status; mount before authenticated tenant middleware. */
export function createPrivacyDeactivationResultRouter(options: PrivacyRouterOptions): Router {
  const router = Router();
  const service = createPrivacyDeactivationService(options);
  router.post('/privacy/deactivate/result', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (options.limiter) {
      const key = createHash('sha256').update(req.ip ?? 'unknown').digest('hex');
      const result = await options.limiter.check(`privacy:receipt:${key}`, 600000, 30);
      if (!result.allowed) { res.setHeader('Retry-After', String(Math.max(1, Math.ceil(result.retryAfterMs / 1000)))); sendError(res, rateLimited('查询过于频繁，请稍后重试')); return; }
    }
    const credential = readStringBody(req.body, 'credential');
    let request: PublicDeactivationRequest | null = null;
    try {
      if (credential && credential.length <= 512 && Object.keys(req.body).length === 1 && Object.keys(req.query).length === 0) request = await service.getResult(credential);
    } catch { res.status(503).json({ ok: false, error: internalError('回执暂时无法核验，请稍后查询原结果。') }); return; }
    if (!request) { res.status(404).json({ ok: false, error: notFound('回执凭据无效或已过期') }); return; }
    res.json({ ok: true, data: request });
  });
  return router;
}
