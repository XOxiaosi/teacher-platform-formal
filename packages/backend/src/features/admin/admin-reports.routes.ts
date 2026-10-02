import { Router, type RequestHandler, type Response } from 'express';
import type { PrismaClient } from '@prisma/client';
import type { CommonError } from '@teacher-platform/contracts';
import type { DatabaseClientPool } from '../../shared/database-pool/index.js';
import { getAdminHealth } from './admin-health.js';
import { getAdminUsageSummary, type AdminUsageSummaryProjector } from './admin-usage-summary.js';
import { getFeedbackSummary } from './feedback-summary.js';
import { dbNotReadyError, type OverviewError } from './teacher-overview.js';

export interface AdminReportsRouterOptions {
  registryPrisma: Pick<PrismaClient, 'teacherRegistry' | 'providerUsage' | 'aiBudgetReservation' | 'userRequirement' | '$queryRaw'>;
  pool: DatabaseClientPool;
  requireAdmin: RequestHandler;
  /** A host-composed reporting router keeps usage-reporting out of the admin feature dependency graph. */
  createUsageCostReportRouter?: (requireAdmin: RequestHandler) => Router;
  summarizeUsageRows?: AdminUsageSummaryProjector;
  legacyFeedbackSummaryEnabled?: boolean;
}

function sendAdminError(res: Response, error: CommonError): void {
  const status = error.code === 'PERMISSION_DENIED' ? 401
    : error.code === 'VALIDATION_ERROR' ? 400
      : error.code === 'NOT_FOUND' ? 404
        : error.code === 'ALREADY_CONSUMED' || error.code === 'VERSION_CONFLICT' ? 409 : 500;
  res.status(status).json({ ok: false, error });
}

function sendOverviewError(res: Response, error: OverviewError): void {
  if (error.code === 'DATABASE_NOT_READY') {
    res.status(503).json({ ok: false, error });
    return;
  }
  sendAdminError(res, error);
}

export function createAdminReportsRouter(options: AdminReportsRouterOptions) {
  const router = Router();

  // Detailed task/channel/function reports are read-only for both administrator roles.
  if (options.createUsageCostReportRouter) {
    router.use(options.createUsageCostReportRouter(options.requireAdmin));
  }

  router.get('/usage/summary', options.requireAdmin, async (req, res) => {
    if (!options.summarizeUsageRows) {
      sendOverviewError(res, dbNotReadyError());
      return;
    }
    const result = await getAdminUsageSummary(options.registryPrisma, {
      from: req.query.from,
      to: req.query.to,
      teacherId: typeof req.query.teacherId === 'string' ? req.query.teacherId : undefined,
    }, options.summarizeUsageRows);
    if (!result.ok) { sendOverviewError(res, result.error); return; }
    res.status(200).json({ ok: true, data: result.value });
  });

  router.get('/health', options.requireAdmin, async (_req, res) => {
    res.status(200).json({ ok: true, data: await getAdminHealth(options.registryPrisma, options.pool) });
  });

  if (options.legacyFeedbackSummaryEnabled) {
    router.get('/feedback/summary', options.requireAdmin, async (req, res) => {
      const limit = typeof req.query.limit === 'string' && req.query.limit !== '' ? Number(req.query.limit) : undefined;
      const result = await getFeedbackSummary(options.registryPrisma, { limit });
      if (!result.ok) { sendOverviewError(res, result.error); return; }
      res.status(200).json({ ok: true, data: result.value });
    });
  }

  return router;
}
