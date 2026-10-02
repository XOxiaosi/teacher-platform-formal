import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { permissionDenied } from '@teacher-platform/contracts';
import { createAdminRouter } from '../../../src/features/admin/admin.routes.js';
import type { AdminAuthService } from '../../../src/features/admin/admin-auth-service.js';
import { createAdminBudgetRouter } from '../../../src/features/provider-usage/ai-budget.routes.js';
import { createAiBudgetService } from '../../../src/features/provider-usage/ai-budget-service.js';
import { summarizeUsageRows } from '../../../src/features/provider-usage/usage-summary.js';
import { createAdminUsageCostReportRouter, createUsageCostReportService } from '../../../src/features/usage-reporting/index.js';
import type { DatabaseClientPool } from '../../../src/shared/database-pool/index.js';

const from = '2026-10-01T00:00:00.000Z';
const to = '2026-10-02T00:00:00.000Z';

const authService = {
  login: async () => ({ ok: false as const, error: permissionDenied('unused') }),
  logout: async () => ({ ok: true as const, value: { ok: true as const } }),
  getMe: async () => ({ ok: false as const, error: permissionDenied('unused') }),
  bootstrapOwner: async () => ({ ok: false as const, error: permissionDenied('unused') }),
  validateToken: async (token: string) => token === 'owner-token' || token === 'operator-token'
    ? { ok: true as const, value: {
        email: token === 'owner-token' ? 'owner@example.test' : 'operator@example.test',
        role: token === 'owner-token' ? 'platform_owner' as const : 'operations_admin' as const,
        bootstrapRequired: false,
      } }
    : { ok: false as const, error: permissionDenied('unused') },
} as unknown as AdminAuthService;

const registryPrisma = {
  teacherRegistry: {}, teacherInvitation: {}, sessionStore: {}, adminAuditLog: {},
  userRequirement: {}, userRequirementReply: {},
  aiBudgetReservation: { findMany: async () => [] },
  providerUsage: { findMany: async () => [] },
  aiBudgetSettings: {},
  $transaction: async () => { throw new Error('budget write must be rejected before service access'); },
  $queryRaw: async () => [],
} as never;

function app() {
  const server = express();
  server.use(express.json());
  server.use('/api/v1/admin', createAdminRouter({
    authService,
    registryPrisma,
    pool: {} as DatabaseClientPool,
    createUsageCostReportRouter: requireAdmin => createAdminUsageCostReportRouter(createUsageCostReportService(registryPrisma), requireAdmin),
    createAdminBudgetRouter: ({ requireAdmin, requireOwner }) => createAdminBudgetRouter(
      createAiBudgetService({ aiBudgetSettings: registryPrisma.aiBudgetSettings, $transaction: registryPrisma.$transaction.bind(registryPrisma) }),
      requireAdmin,
      requireOwner,
    ),
    summarizeUsageRows,
  }));
  return server;
}

describe('管理员角色路由边界', () => {
  it('运营与负责人都能通过真实 admin router 读取成本报表；运营不能改额度或结算', async () => {
    const server = app();
    const operatorCookie = 'adminToken=operator-token';
    const ownerCookie = 'adminToken=owner-token';
    const query = { from, to };

    const operatorReport = await request(server).get('/api/v1/admin/usage/cost-report').query(query).set('Cookie', operatorCookie);
    const ownerReport = await request(server).get('/api/v1/admin/usage/cost-report').query(query).set('Cookie', ownerCookie);
    expect(operatorReport.status).toBe(200);
    expect(ownerReport.status).toBe(200);
    expect(operatorReport.body.data.totals.calls).toBe(0);

    expect((await request(server).put('/api/v1/admin/usage/budget').set('Cookie', operatorCookie)
      .send({ confirm: true, expectedVersion: 0, policy: {} })).status).toBe(403);
    expect((await request(server).post('/api/v1/admin/usage/budget/reconcile').set('Cookie', operatorCookie)
      .send({ confirm: true })).status).toBe(403);
  });
});
