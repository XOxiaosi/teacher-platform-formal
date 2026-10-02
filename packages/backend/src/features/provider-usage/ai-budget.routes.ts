import { Router, type RequestHandler, type Response } from 'express';
import type { AdminRequest } from '../../shared/http-admin-auth/index.js';
import { AiBudgetError } from './ai-budget-policy.js';
import type { AiBudgetService } from './ai-budget-service.js';

export function sendBudgetError(res: Response, error: unknown) {
  const known = error instanceof AiBudgetError;
  const status = known && error.reason === 'invalid' ? 400 : known && error.reason === 'changed' ? 409 : 503;
  res.status(status).json({ ok: false, error: { code: status === 400 ? 'VALIDATION_ERROR' : status === 409 ? 'VERSION_CONFLICT' : 'SAFETY_BLOCK',
    message: known ? error.message : 'AI 额度暂时无法读取或保存，请稍后重试' } });
}

export function createAdminBudgetRouter(service: AiBudgetService, requireAdmin: RequestHandler, requireOwner: RequestHandler) {
  const router = Router();
  router.get('/usage/budget', requireAdmin, async (_req, res) => {
    try { res.json({ ok: true, data: { policy: await service.policy(), usage: await service.snapshot() } }); }
    catch (error) { sendBudgetError(res, error); }
  });
  router.put('/usage/budget', requireOwner, async (req: AdminRequest, res) => {
    try {
      if (!req.admin || !req.body || req.body.confirm !== true
        || Object.keys(req.body).some(key => !['confirm', 'expectedVersion', 'policy'].includes(key))) {
        throw new AiBudgetError('invalid', '请核对额度与计价后明确确认保存');
      }
      const policy = await service.configure(req.body.policy, req.body.expectedVersion, req.admin.email);
      res.json({ ok: true, data: { version: policy.version } });
    } catch (error) { sendBudgetError(res, error); }
  });
  router.get('/usage/budget/unresolved', requireAdmin, async (req, res) => {
    try {
      if (req.query.cursor !== undefined && typeof req.query.cursor !== 'string') throw new AiBudgetError('invalid', '页码无效');
      res.json({ ok: true, data: await service.unresolved(req.query.cursor) });
    } catch (error) { sendBudgetError(res, error); }
  });
  router.post('/usage/budget/reconcile', requireOwner, async (req: AdminRequest, res) => {
    try {
      if (!req.admin || !req.body || req.body.confirm !== true
        || Object.keys(req.body).some(key => !['confirm', 'id', 'expectedState', 'promptTokens', 'completionTokens', 'reference'].includes(key))) {
        throw new AiBudgetError('invalid', '请核对供应商凭证并明确确认结算');
      }
      res.json({ ok: true, data: await service.reconcile(req.body, req.admin.email) });
    } catch (error) { sendBudgetError(res, error); }
  });
  return router;
}
