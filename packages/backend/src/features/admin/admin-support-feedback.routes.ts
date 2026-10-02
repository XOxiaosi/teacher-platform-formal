import { Router, type RequestHandler } from 'express';
import { permissionDenied, validationError, type CommonError, type Result } from '@teacher-platform/contracts';
import type { Response } from 'express';
import type { AdminRequest } from '../../shared/http-admin-auth/index.js';

export interface AdminSupportFeedbackChanges {
  status?: string;
  priority?: string;
  category?: string;
  linkedDesignDoc?: string;
  linkedTaskId?: string;
  linkedCommitSha?: string;
}

export interface AdminSupportFeedbackFilters {
  page?: number;
  pageSize?: number;
  status?: string;
  category?: string;
  priority?: string;
}

/** Narrow host contract: the admin HTTP adapter receives the requirements service from composition. */
export interface AdminSupportFeedbackService {
  summary(): Promise<Result<unknown, CommonError>>;
  list(teacherId?: string, filters?: AdminSupportFeedbackFilters): Promise<Result<unknown, CommonError>>;
  detail(id: string, teacherId?: string): Promise<Result<unknown, CommonError>>;
  manage(input: {
    id: string;
    actorEmail: string;
    expectedUpdatedAt: string;
    changes: AdminSupportFeedbackChanges;
    reply?: { body: string; requestKey: string };
  }): Promise<Result<unknown, CommonError>>;
}

/** The formal board sees only explicit teacher submissions, never automatic conversation capture. */
export function createAdminSupportFeedbackRouter(options: { service: AdminSupportFeedbackService; requireAdmin: RequestHandler }) {
  const router = Router();
  const service = options.service;
  router.use('/feedback', options.requireAdmin);
  router.get('/feedback/summary', async (_req, res) => send(res, await service.summary()));
  router.get('/feedback', async (req, res) => send(res, await service.list(undefined, {
    page: req.query.page === undefined ? undefined : Number(req.query.page),
    pageSize: req.query.pageSize === undefined ? undefined : Number(req.query.pageSize),
    status: typeof req.query.status === 'string' ? req.query.status : undefined,
    category: typeof req.query.category === 'string' ? req.query.category : undefined,
    priority: typeof req.query.priority === 'string' ? req.query.priority : undefined,
  })));
  router.get('/feedback/:id', async (req, res) => send(res, await service.detail(String(req.params.id))));
  router.patch('/feedback/:id', async (req: AdminRequest, res) => {
    if (!req.admin?.email) { send(res, { ok: false, error: permissionDenied('缺少管理员身份') }); return; }
    const body = object(req.body);
    const changes = object(body?.changes);
    if (!body || !changes || typeof body.expectedUpdatedAt !== 'string' || Object.keys(body).some(key => !['expectedUpdatedAt', 'changes'].includes(key))) {
      send(res, { ok: false, error: validationError('请提供版本和修改内容', 'body') }); return;
    }
    send(res, await service.manage({ id: String(req.params.id), actorEmail: req.admin.email, expectedUpdatedAt: body.expectedUpdatedAt, changes: changes as AdminSupportFeedbackChanges }));
  });
  router.post('/feedback/:id/replies', async (req: AdminRequest, res) => {
    if (!req.admin?.email) { send(res, { ok: false, error: permissionDenied('缺少管理员身份') }); return; }
    const body = object(req.body);
    if (!body || Object.keys(body).some(key => !['expectedUpdatedAt', 'body', 'requestKey'].includes(key))
      || typeof body.expectedUpdatedAt !== 'string' || typeof body.body !== 'string' || typeof body.requestKey !== 'string') {
      send(res, { ok: false, error: validationError('回复内容或版本无效', 'body') }); return;
    }
    send(res, await service.manage({ id: String(req.params.id), actorEmail: req.admin.email, expectedUpdatedAt: body.expectedUpdatedAt,
      changes: {}, reply: { body: body.body, requestKey: body.requestKey } }));
  });
  return router;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function send<T>(res: Response, result: Result<T, CommonError>) {
  if (result.ok) res.status(200).json({ ok: true, data: result.value });
  else res.status(result.error.code === 'NOT_FOUND' ? 404 : result.error.code === 'VERSION_CONFLICT' ? 409 : result.error.code === 'PERMISSION_DENIED' ? 403 : result.error.code === 'VALIDATION_ERROR' ? 400 : 500).json({ ok: false, error: result.error });
}
