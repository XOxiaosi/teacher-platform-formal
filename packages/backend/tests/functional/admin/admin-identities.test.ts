import express from 'express';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { createAdminAuthService, createAdminRouter, hashAdminPassword } from '../../../src/features/admin/index.js';
import { createAdminBudgetRouter } from '../../../src/features/provider-usage/ai-budget.routes.js';
import { createAiBudgetService } from '../../../src/features/provider-usage/ai-budget-service.js';
import { summarizeUsageRows } from '../../../src/features/provider-usage/usage-summary.js';
import { createAdminUsageCostReportRouter, createUsageCostReportService } from '../../../src/features/usage-reporting/index.js';
import type { DatabaseClientPool } from '../../../src/shared/database-pool/index.js';

const prisma = new PrismaClient();
const suffix = randomBytes(5).toString('hex');
const bootstrapEmail = `f20-bootstrap-${suffix}@example.com`;
const ownerEmail = `f20-owner-${suffix}@example.com`;
const operatorEmail = `f20-operator-${suffix}@example.com`;
const teacherInviteEmail = `f20-teacher-invite-${suffix}@example.com`;
const bootstrapPassword = 'bootstrap-password-123';
const ownerPassword = 'owner-123';
const operatorPassword = 'oper-1234';
const ownerAuth = createAdminAuthService({
  email: bootstrapEmail,
  passwordHash: hashAdminPassword(bootstrapPassword),
  prisma,
});
const app = express();
app.use(express.json());
app.use('/api/v1/admin', createAdminRouter({
  authService: ownerAuth,
  registryPrisma: prisma,
  identityPrisma: prisma,
  pool: {} as DatabaseClientPool,
  createUsageCostReportRouter: requireAdmin => createAdminUsageCostReportRouter(createUsageCostReportService(prisma), requireAdmin),
  createAdminBudgetRouter: ({ requireAdmin, requireOwner }) => createAdminBudgetRouter(
    createAiBudgetService({ aiBudgetSettings: prisma.aiBudgetSettings, $transaction: prisma.$transaction.bind(prisma) }),
    requireAdmin,
    requireOwner,
  ),
  summarizeUsageRows,
}));

afterAll(async () => {
  await prisma.adminInvitation.deleteMany({ where: { email: { in: [ownerEmail, operatorEmail] } } });
  await prisma.teacherInvitation.deleteMany({ where: { email: teacherInviteEmail } });
  await prisma.adminAccount.deleteMany({ where: { email: { in: [bootstrapEmail, ownerEmail, operatorEmail] } } });
  await prisma.adminAuditLog.deleteMany({
    where: { actorEmail: { in: [bootstrapEmail, ownerEmail, operatorEmail] } },
  });
  await prisma.$disconnect();
});

describe('F20 管理员身份与角色边界', () => {
  it('首次登录只建立临时引导会话；显式创建 owner 后可邀请运营并撤销其旧会话', async () => {
    await prisma.adminAccount.create({ data: {
      email: ownerEmail,
      passwordHash: hashAdminPassword('legacy-unassigned-password-123'),
      role: null,
      status: 'active',
    } });
    const bootstrapAgent = request.agent(app);
    const bootstrapLogin = await bootstrapAgent.post('/api/v1/admin/auth/login').send({ email: bootstrapEmail, password: bootstrapPassword });
    expect(bootstrapLogin.status).toBe(200);
    expect(bootstrapLogin.body.data).toMatchObject({ role: 'bootstrap', bootstrapRequired: true });
    expect(await prisma.adminAccount.count()).toBe(1);
    expect((await prisma.adminAccount.findUniqueOrThrow({ where: { email: ownerEmail } })).role).toBeNull();
    expect((await request(app).post('/api/v1/admin/auth/login').send({ email: ownerEmail, password: 'legacy-unassigned-password-123' })).status).toBe(401);

    const bootstrapCookie = (bootstrapLogin.headers['set-cookie'] as string[])[0]!.split(';')[0]!;
    expect((await bootstrapAgent.get('/api/v1/admin/auth/me')).body.data.role).toBe('bootstrap');
    expect((await bootstrapAgent.get('/api/v1/admin/teachers')).status).toBe(403);
    expect((await bootstrapAgent.post('/api/v1/admin/auth/bootstrap-owner').send({ email: ownerEmail, password: ownerPassword })).status).toBe(400);
    await bootstrapAgent.post('/api/v1/admin/auth/bootstrap-owner').send({
      confirm: true, email: ownerEmail, password: ownerPassword.slice(0, 8),
    }).expect(400);
    expect(await prisma.adminAccount.count()).toBe(1);
    expect((await prisma.adminAccount.findUniqueOrThrow({ where: { email: ownerEmail } })).role).toBeNull();

    const bootstrapped = await bootstrapAgent.post('/api/v1/admin/auth/bootstrap-owner').send({
      confirm: true, email: ownerEmail, password: ownerPassword,
    });
    expect(bootstrapped.status).toBe(201);
    expect(bootstrapped.body.data).toMatchObject({ email: ownerEmail, role: 'platform_owner' });
    expect(await prisma.adminAuditLog.count({ where: { actorEmail: bootstrapEmail, action: 'admin.bootstrap-owner' } })).toBe(1);
    expect((await request(app).get('/api/v1/admin/auth/me').set('Cookie', bootstrapCookie)).status).toBe(401);

    const oldEnvLogin = await request(app).post('/api/v1/admin/auth/login').send({ email: bootstrapEmail, password: bootstrapPassword });
    expect(oldEnvLogin.status).toBe(401);

    const ownerAgent = request.agent(app);
    expect((await ownerAgent.post('/api/v1/admin/auth/login').send({ email: ownerEmail, password: ownerPassword })).status).toBe(200);
    const noConfirm = await ownerAgent.post('/api/v1/admin/identities/invitations').send({ email: operatorEmail, role: 'operations_admin' });
    expect(noConfirm.status).toBe(400);
    const invite = await ownerAgent.post('/api/v1/admin/identities/invitations').send({
      confirm: true, email: operatorEmail, role: 'operations_admin', expiresInHours: 24,
    });
    expect(invite.status).toBe(201);
    const rawToken = invite.body.data.token as string;
    const invitation = invite.body.data.invitation as { id: string; updatedAtTs: string };
    const storedInvitation = await prisma.adminInvitation.findUnique({ where: { id: invitation.id } });
    expect(storedInvitation?.tokenHash).not.toBe(rawToken);
    expect(await prisma.adminAuditLog.count({ where: { actorEmail: ownerEmail, action: 'admin.invitation.create', objectId: invitation.id } })).toBe(1);

    await request(app).post('/api/v1/admin/auth/accept-invitation').send({
      confirm: true, token: rawToken, password: operatorPassword.slice(0, 8),
    }).expect(400);
    const accepted = await request(app).post('/api/v1/admin/auth/accept-invitation').send({ confirm: true, token: rawToken, password: operatorPassword });
    expect(accepted.status).toBe(201);
    expect(accepted.body.data).toMatchObject({ email: operatorEmail, role: 'operations_admin', status: 'active' });
    const listed = await ownerAgent.get('/api/v1/admin/identities/invitations');
    expect(listed.body.data.items.find((item: { id: string }) => item.id === invitation.id)).not.toHaveProperty('tokenHash');

    const operatorAgent = request.agent(app);
    expect((await operatorAgent.post('/api/v1/admin/auth/login').send({ email: operatorEmail, password: operatorPassword })).status).toBe(200);
    const me = await operatorAgent.get('/api/v1/admin/auth/me');
    expect(me.body.data).toMatchObject({ email: operatorEmail, role: 'operations_admin', bootstrapRequired: false });
    expect((await ownerAgent.get('/api/v1/admin/identities')).status).toBe(200);
    expect((await operatorAgent.get('/api/v1/admin/identities')).status).toBe(403);
    const teacherInvite = await operatorAgent.post('/api/v1/admin/invitations').send({ email: teacherInviteEmail });
    expect(teacherInvite.status).toBe(201);
    const teacherInvitation = teacherInvite.body.data.invitation as { id: string; status: string };
    const teacherInviteToken = teacherInvite.body.data.token as string;
    expect(teacherInvitation.status).toBe('pending');
    const storedTeacherInvitation = await prisma.teacherInvitation.findUnique({ where: { id: teacherInvitation.id } });
    expect(storedTeacherInvitation?.tokenHash).not.toBe(teacherInviteToken);
    const teacherInvitations = await operatorAgent.get('/api/v1/admin/invitations');
    expect(teacherInvitations.status).toBe(200);
    expect(teacherInvitations.body.data.items.find((item: { id: string }) => item.id === teacherInvitation.id)).not.toHaveProperty('tokenHash');
    const revokedTeacherInvite = await operatorAgent.post(`/api/v1/admin/invitations/${teacherInvitation.id}/revoke`);
    expect(revokedTeacherInvite.status).toBe(200);
    expect(revokedTeacherInvite.body.data.invitation).toMatchObject({ id: teacherInvitation.id, status: 'revoked' });
    expect((await operatorAgent.get('/api/v1/admin/usage/summary')
      .query({ from: '2026-10-01T00:00:00.000Z', to: '2026-10-03T00:00:00.000Z' })).status).toBe(200);
    const operatorCostReport = await operatorAgent.get('/api/v1/admin/usage/cost-report')
      .query({ from: '2026-10-01T00:00:00.000Z', to: '2026-10-03T00:00:00.000Z' });
    expect(operatorCostReport.status).toBe(200);
    expect(operatorCostReport.body.data).toMatchObject({ totals: { calls: 0 }, otherOperatingCosts: { status: 'unregistered', amountMicroCny: null } });
    expect((await operatorAgent.put('/api/v1/admin/usage/budget').send({ confirm: true, expectedVersion: 0, policy: {} })).status).toBe(403);
    expect((await operatorAgent.post('/api/v1/admin/usage/budget/reconcile').send({ confirm: true })).status).toBe(403);

    const owner = await prisma.adminAccount.findUniqueOrThrow({ where: { email: ownerEmail } });
    const lastOwnerDemotion = await ownerAgent.patch(`/api/v1/admin/identities/${owner.id}`).send({
      confirm: true, expectedUpdatedAt: owner.updatedAtTs.toISOString(), role: 'operations_admin',
    });
    expect(lastOwnerDemotion.status).toBe(400);
    const lastOwnerDisable = await ownerAgent.patch(`/api/v1/admin/identities/${owner.id}`).send({
      confirm: true, expectedUpdatedAt: owner.updatedAtTs.toISOString(), status: 'disabled',
    });
    expect(lastOwnerDisable.status).toBe(400);
    expect((await ownerAgent.get('/api/v1/admin/usage/cost-report')
      .query({ from: '2026-10-01T00:00:00.000Z', to: '2026-10-03T00:00:00.000Z' })).status).toBe(200);

    const operator = await prisma.adminAccount.findUniqueOrThrow({ where: { email: operatorEmail } });
    const disabled = await ownerAgent.patch(`/api/v1/admin/identities/${operator.id}`).send({
      confirm: true, expectedUpdatedAt: operator.updatedAtTs.toISOString(), status: 'disabled',
    });
    expect(disabled.status).toBe(200);
    expect((await operatorAgent.get('/api/v1/admin/auth/me')).status).toBe(401);
    expect(await prisma.adminAuditLog.count({ where: { actorEmail: ownerEmail, action: 'admin.identity.update', objectId: operator.id } })).toBe(1);
  });
});
