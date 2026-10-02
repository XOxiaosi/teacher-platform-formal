import { Router, type Response } from 'express';
import type { PrismaClient } from '@prisma/client';
import { internalError, permissionDenied, validationError, type CommonError } from '@teacher-platform/contracts';
import { createRequireAdminSession, parseAdminToken, type AdminRequest } from '../../shared/http-admin-auth/index.js';
import { createLoginLockoutMiddleware, recordLoginResult, type LoginLockoutConfig } from '../../shared/login-lockout/index.js';
import type { RateLimiter } from '../../shared/rate-limit/index.js';
import type { AdminAuthService } from './admin-auth-service.js';
import { createAdminIdentityService } from './admin-identity-service.js';

const ADMIN_COOKIE_NAME = 'adminToken';

export interface AdminAuthRouterOptions {
  authService: AdminAuthService;
  loginLimiter?: RateLimiter;
  loginLockoutConfig?: LoginLockoutConfig;
  identityPrisma?: PrismaClient;
}

function secureAttribute(): string {
  return process.env.NODE_ENV === 'production' ? '; Secure' : '';
}

function setAdminCookie(res: Response, token: string): void {
  res.setHeader('Set-Cookie', `${ADMIN_COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Path=/api/v1/admin${secureAttribute()}`);
}

function clearAdminCookie(res: Response): void {
  res.setHeader('Set-Cookie', `${ADMIN_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/api/v1/admin; Max-Age=0${secureAttribute()}`);
}

function statusFromAdminError(error: CommonError): number {
  if (error.code === 'PERMISSION_DENIED') return 401;
  if (error.code === 'VALIDATION_ERROR') return 400;
  if (error.code === 'NOT_FOUND') return 404;
  if (error.code === 'ALREADY_CONSUMED' || error.code === 'VERSION_CONFLICT') return 409;
  return 500;
}

function sendAdminError(res: Response, error: CommonError): void {
  res.status(statusFromAdminError(error)).json({ ok: false, error });
}

function stringField(body: unknown, key: string): string | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined;
  const value = (body as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : undefined;
}

function hasOnlyKeys(body: unknown, allowed: readonly string[]): boolean {
  return typeof body === 'object' && body !== null && !Array.isArray(body)
    && Object.keys(body).every(key => allowed.includes(key));
}

export function createAdminAuthRouter(options: AdminAuthRouterOptions) {
  const router = Router();
  const requireAdminSession = createRequireAdminSession(options.authService);
  const loginLockout = options.loginLimiter
    ? createLoginLockoutMiddleware({
        limiter: options.loginLimiter,
        ...(options.loginLockoutConfig ? { config: options.loginLockoutConfig } : {}),
      })
    : null;
  const identityService = options.identityPrisma ? createAdminIdentityService(options.identityPrisma) : undefined;

  router.post('/auth/login', loginLockout ?? ((_req, _res, next) => next()), async (req, res) => {
    const email = stringField(req.body, 'email');
    const password = stringField(req.body, 'password');
    if (email === undefined || password === undefined) {
      sendAdminError(res, validationError('请求体必须包含 email/password', 'body'));
      return;
    }
    const result = await options.authService.login({ email, password });
    if (!result.ok) {
      const locked = recordLoginResult(res, false);
      if (locked.locked) {
        res.setHeader('Retry-After', String(Math.max(1, Math.ceil(locked.retryAfterMs / 1000))));
        res.status(429).json({ ok: false, error: { code: 'RATE_LIMITED', message: '多次失败已锁定，请稍后重试', field: 'rate' } });
        return;
      }
      sendAdminError(res, result.error);
      return;
    }
    recordLoginResult(res, true);
    setAdminCookie(res, result.value.token);
    res.status(200).json({ ok: true, data: {
      email: result.value.email,
      role: result.value.role,
      bootstrapRequired: result.value.bootstrapRequired,
    } });
  });

  router.post('/auth/logout', async (req, res) => {
    const token = parseAdminToken(req.headers.cookie);
    if (token) await options.authService.logout(token);
    clearAdminCookie(res);
    res.status(200).json({ ok: true, data: { ok: true } });
  });

  router.get('/auth/me', requireAdminSession, (req: AdminRequest, res) => {
    if (!req.admin) {
      sendAdminError(res, permissionDenied('缺少管理员身份'));
      return;
    }
    res.status(200).json({ ok: true, data: {
      ...(req.admin.id ? { id: req.admin.id } : {}),
      email: req.admin.email,
      role: req.admin.role,
      bootstrapRequired: req.admin.bootstrapRequired === true,
    } });
  });

  router.post('/auth/bootstrap-owner', requireAdminSession, async (req: AdminRequest, res) => {
    if (!req.admin || req.admin.role !== 'bootstrap' || req.admin.bootstrapRequired !== true) {
      sendAdminError(res, permissionDenied('当前会话不能执行首次负责人引导'));
      return;
    }
    const email = stringField(req.body, 'email');
    const password = stringField(req.body, 'password');
    if (!hasOnlyKeys(req.body, ['confirm', 'email', 'password']) || req.body.confirm !== true || !email || !password) {
      sendAdminError(res, validationError('请填写邮箱和密码，并明确确认创建首位负责人', 'body'));
      return;
    }
    const token = parseAdminToken(req.headers.cookie);
    if (!token) {
      sendAdminError(res, permissionDenied('管理员引导会话已失效'));
      return;
    }
    const result = await options.authService.bootstrapOwner({ bootstrapToken: token, email, password, ip: req.ip });
    if (!result.ok) {
      sendAdminError(res, result.error);
      return;
    }
    setAdminCookie(res, result.value.token);
    res.status(201).json({ ok: true, data: { id: result.value.id, email: result.value.email, role: result.value.role } });
  });

  router.post('/auth/accept-invitation', async (req, res) => {
    if (!identityService) {
      sendAdminError(res, internalError('管理员身份暂不可用'));
      return;
    }
    const token = stringField(req.body, 'token');
    const password = stringField(req.body, 'password');
    if (!hasOnlyKeys(req.body, ['confirm', 'token', 'password']) || req.body.confirm !== true || !token || !password) {
      sendAdminError(res, validationError('请填写邀请令牌和密码，并明确确认接受邀请', 'body'));
      return;
    }
    const result = await identityService.acceptInvitation({ token, password, ip: req.ip });
    if (!result.ok) {
      sendAdminError(res, result.error);
      return;
    }
    res.status(201).json({ ok: true, data: result.value });
  });

  return router;
}
