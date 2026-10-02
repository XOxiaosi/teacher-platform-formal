import { Router, type RequestHandler } from 'express';
import { UsageCostReportError, type UsageCostReportService } from './usage-cost-report.js';

export function createAdminUsageCostReportRouter(service: UsageCostReportService, requireAdmin: RequestHandler) {
  const router = Router();
  router.get('/usage/cost-report', requireAdmin, async (req, res) => {
    try {
      const data = await service.report({
        from: req.query.from,
        to: req.query.to,
        teacherId: req.query.teacherId,
        channel: req.query.channel,
        functionCategory: req.query.functionCategory,
      });
      res.json({ ok: true, data });
    } catch (error) {
      const known = error instanceof UsageCostReportError;
      const validation = known && error.code === 'invalid';
      res.status(validation ? 400 : 503).json({
        ok: false,
        error: {
          code: validation ? 'VALIDATION_ERROR' : 'DATABASE_NOT_READY',
          message: validation ? error.message : '用量费用报表暂时无法读取，请稍后重试。',
        },
      });
    }
  });
  return router;
}
