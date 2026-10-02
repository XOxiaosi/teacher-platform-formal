import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSupportFeedbackService, teacherSupportItem, type SupportFeedbackClient } from '../../../src/features/requirements/support-feedback-service.js';
import { createRequirementService } from '../../../src/features/requirements/index.js';
import { createRequirementRouter } from '../../../src/app/routes/requirements.routes.js';
import { createAdminSupportFeedbackRouter } from '../../../src/features/admin/admin-support-feedback.routes.js';
import { createRequireAdmin } from '../../../src/shared/http-admin-auth/index.js';
import type { AuthenticatedRequest } from '../../../src/app/middleware/require-auth.js';

const prisma = new PrismaClient();
const service = createSupportFeedbackService(async () => prisma);
const legacy = createRequirementService(prisma);
const teacherId = `support-${randomUUID()}`; const otherId = `support-${randomUUID()}`;
const adminEmail = 'support-operator@example.test';
const submission = () => ({ submissionKey: randomUUID(), title: '保存后没有找到记录', description: '在学生页面保存之后，列表未显示新记录。', category: 'bug_report' });
beforeAll(async () => { for (const id of [teacherId, otherId]) await prisma.teacherRegistry.create({ data: { id, email: `${id}@example.test`, passwordHash: 'synthetic', displayName: '化名老师' } }); });
afterAll(async () => {
  const rows = await prisma.userRequirement.findMany({ where: { teacherId: { in: [teacherId, otherId] } }, select: { id: true } });
  await prisma.adminAuditLog.deleteMany({ where: { objectId: { in: rows.map(row => row.id) } } });
  await prisma.userRequirement.deleteMany({ where: { teacherId: { in: [teacherId, otherId] } } });
  await prisma.teacherRegistry.deleteMany({ where: { id: { in: [teacherId, otherId] } } }); await prisma.$disconnect();
});
async function created() {
  const result = await service.submit(teacherId, submission());
  if (!result.ok) throw new Error(result.error.message); return result.value;
}
function app() {
  const server = express(); server.use(express.json());
  server.use((req, _res, next) => { if (typeof req.headers['test-owner'] === 'string') (req as AuthenticatedRequest).teacherId = req.headers['test-owner']; next(); });
  server.use('/api/v1/admin', createAdminSupportFeedbackRouter({ service, requireAdmin: createRequireAdmin({ validateToken: async token => token === 'test-admin'
    ? { ok: true, value: { email: adminEmail } } : { ok: false, error: { code: 'PERMISSION_DENIED', message: '未登录' } } }) }));
  server.use('/api/v1', createRequirementRouter({ requirements: legacy })); return server;
}

describe('Explicit support feedback', () => {
  it('stores original submitted content, optional consented excerpt and concurrent retries exactly once', async () => {
    const input = { ...submission(), shareExcerpt: true, attachmentExcerpt: '仅提交此合成片段' };
    const results = await Promise.all([service.submit(teacherId, input), service.submit(teacherId, input)]);
    expect(results.every(result => result.ok)).toBe(true);
    const ids = results.map(result => result.ok && result.value.id); expect(new Set(ids).size).toBe(1);
    expect(await prisma.userRequirement.count({ where: { teacherId, submissionKey: input.submissionKey } })).toBe(1);
    const row = await prisma.userRequirement.findFirstOrThrow({ where: { teacherId, submissionKey: input.submissionKey } });
    expect(row).toMatchObject({ contextSummary: input.title, verbatimQuote: input.description, attachmentExcerpt: input.attachmentExcerpt, sourceType: 'support_form', status: 'new' });
    expect(await service.submit(teacherId, { ...input, description: '复用编号修改正文' })).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
    expect(await service.submit(teacherId, { ...input, category: 'privacy' })).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
    const changed = await service.manage({ id: row.id, actorEmail: adminEmail, expectedUpdatedAt: row.updatedAtTs.toISOString(), changes: { category: 'ux' } });
    expect(changed.ok).toBe(true);
    expect(await service.submit(teacherId, input)).toMatchObject({ ok: true, value: { id: row.id, category: 'ux' } });
  });
  it('rejects unconsented excerpts and oversized or malformed submissions', async () => {
    expect(await service.submit(teacherId, { ...submission(), attachmentExcerpt: '未确认分享' })).toMatchObject({ ok: false });
    expect(await service.submit(teacherId, { ...submission(), title: '长'.repeat(121) })).toMatchObject({ ok: false });
    expect(await service.list(teacherId, { pageSize: 101 })).toMatchObject({ ok: false });
  });
  it('isolates teacher records and formally exposes only explicitly submitted support content', async () => {
    const row = await created();
    const privateRecord = await legacy.createRequirement({ teacherId, category: 'feature', verbatimQuote: '自动捕获的私有对话，不是发送给客服的内容', sourceType: 'agent_conversation' });
    expect(privateRecord.ok).toBe(true);
    expect(await service.detail(row.id, otherId)).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    const own = await service.list(otherId); expect(own).toMatchObject({ ok: true, value: { items: [], total: 0 } });
    if (!privateRecord.ok) return;
    expect(await service.detail(privateRecord.value.id)).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    const board = await service.list(undefined); expect(board.ok && board.value.items.some(item => item.id === privateRecord.value.id)).toBe(false);
  });
  it('appends replies, changes status, preserves original content and omits administrator identity in teacher data', async () => {
    const row = await created(); const requestKey = randomUUID();
    const reply = await service.manage({ id: row.id, actorEmail: adminEmail, expectedUpdatedAt: row.updatedAtTs, changes: {}, reply: { body: '已收到，我们正在核对保存结果。', requestKey } });
    expect(reply.ok).toBe(true); if (!reply.ok) return;
    expect(reply.value.verbatimQuote).toBe(row.verbatimQuote); expect(reply.value.replies).toHaveLength(1);
    expect(await service.manage({ id: row.id, actorEmail: adminEmail, expectedUpdatedAt: row.updatedAtTs, changes: {}, reply: { body: '已收到，我们正在核对保存结果。', requestKey } })).toMatchObject({ ok: true });
    expect(await prisma.userRequirementReply.count({ where: { requirementId: row.id, teacherId } })).toBe(1);
    const updated = await service.manage({ id: row.id, actorEmail: adminEmail, expectedUpdatedAt: reply.value.updatedAtTs, changes: { status: 'in_progress' } });
    expect(updated).toMatchObject({ ok: true, value: { status: 'in_progress' } });
    const read = await service.detail(row.id, teacherId); if (!read.ok) throw new Error('read failed');
    expect(teacherSupportItem(read.value)).toMatchObject({ description: row.verbatimQuote, replies: [{ body: '已收到，我们正在核对保存结果。' }] });
    expect(JSON.stringify(teacherSupportItem(read.value))).not.toContain(adminEmail);
    expect(await prisma.adminAuditLog.count({ where: { objectId: row.id } })).toBe(2);
    expect(await service.manage({ id: row.id, actorEmail: adminEmail, expectedUpdatedAt: row.updatedAtTs, changes: { status: 'done' } })).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
  });
  it('serializes concurrent administrator edits and rolls back replies and status when auditing fails', async () => {
    const row = await created();
    const results = await Promise.all(['triaged', 'in_progress'].map(status => service.manage({ id: row.id, actorEmail: adminEmail, expectedUpdatedAt: row.updatedAtTs, changes: { status } })));
    expect(results.filter(result => result.ok)).toHaveLength(1);
    expect(results.find(result => !result.ok)).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
    const before = await service.detail(row.id); if (!before.ok) throw new Error('read failed');
    const broken = createSupportFeedbackService(async () => ({
      ...prisma,
      $transaction: async (run: (tx: object) => Promise<unknown>) => prisma.$transaction(async tx => run({ ...tx, adminAuditLog: { create: async () => { throw new Error('audit unavailable'); } } })),
    } as unknown as SupportFeedbackClient));
    expect(await broken.manage({ id: row.id, actorEmail: adminEmail, expectedUpdatedAt: before.value.updatedAtTs, changes: { status: 'done' }, reply: { body: '不应部分写入', requestKey: randomUUID() } })).toMatchObject({ ok: false });
    expect(await service.detail(row.id)).toEqual(before);
  });
  it('legacy APIs cannot forge or rewrite formal support submissions and their DTO excludes added fields', async () => {
    const row = await created();
    expect(await legacy.createRequirement({ teacherId, sourceType: 'support_form', category: 'bug_report', verbatimQuote: '伪造' })).toMatchObject({ ok: false });
    expect(await legacy.updateRequirement({ teacherId, requirementId: row.id, expectedUpdatedAt: row.updatedAtTs, changes: { status: 'done' } })).toMatchObject({ ok: false });
    const old = await legacy.createRequirement({ teacherId, sourceType: 'manual', category: 'other', verbatimQuote: '尚未提交平台支持的原话' });
    if (!old.ok) throw new Error('create failed');
    const result = await request(app()).patch(`/api/v1/requirements/${old.value.id}`).set('test-owner', teacherId)
      .send({ expectedUpdatedAt: old.value.updatedAtTs.toISOString(), changes: { sourceType: { set: 'support_form' } } });
    expect(result.status).toBe(400);
    expect((await prisma.userRequirement.findUniqueOrThrow({ where: { id: old.value.id } })).sourceType).toBe('manual');
    const list = await legacy.listRequirements({ teacherId }); if (!list.ok) throw new Error('read failed');
    const item = list.value.items.find(item => item.id === row.id); expect(item).not.toHaveProperty('submissionKey'); expect(item).not.toHaveProperty('replies');
  });
  it('teacher and administrator routes enforce identity, body boundaries and a full reply readback', async () => {
    const server = app();
    expect((await request(server).get('/api/v1/support-feedback')).status).toBe(400);
    expect((await request(server).get('/api/v1/admin/feedback')).status).toBe(401);
    expect((await request(server).post('/api/v1/support-feedback').set('test-owner', teacherId).send({ ...submission(), teacherId: otherId })).status).toBe(400);
    const submitted = await request(server).post('/api/v1/support-feedback').set('test-owner', teacherId).send(submission()); expect(submitted.status).toBe(201);
    const item = submitted.body.data;
    expect((await request(server).get(`/api/v1/support-feedback/${item.id}`).set('test-owner', otherId)).status).toBe(404);
    const reply = await request(server).post(`/api/v1/admin/feedback/${item.id}/replies`).set('Cookie', 'adminToken=test-admin').send({ expectedUpdatedAt: item.updatedAtTs, body: '平台已记录该问题', requestKey: randomUUID() });
    expect(reply.status).toBe(200);
    const read = await request(server).get(`/api/v1/support-feedback/${item.id}`).set('test-owner', teacherId);
    expect(read.body.data.replies).toMatchObject([{ body: '平台已记录该问题' }]); expect(JSON.stringify(read.body)).not.toContain(adminEmail);
    const rejected = await request(server).patch(`/api/v1/admin/feedback/${item.id}`).set('Cookie', 'adminToken=test-admin').send({ expectedUpdatedAt: reply.body.data.updatedAtTs, changes: { verbatimQuote: '覆写原话' } });
    expect(rejected.status).toBe(400);
  });
  it('keeps administrator engineering links private across new and legacy teacher reads', async () => {
    const server = app();
    const row = await created();
    const links = { linkedDesignDoc: 'internal/support-design', linkedTaskId: 'internal-support-task', linkedCommitSha: 'abcdef1234567890' };
    const managed = await request(server).patch(`/api/v1/admin/feedback/${row.id}`).set('Cookie', 'adminToken=test-admin')
      .send({ expectedUpdatedAt: row.updatedAtTs, changes: links });
    expect(managed.status).toBe(200);
    expect(managed.body.data).toMatchObject(links);
    const detail = await request(server).get(`/api/v1/support-feedback/${row.id}`).set('test-owner', teacherId).expect(200);
    const list = await request(server).get('/api/v1/support-feedback').set('test-owner', teacherId).expect(200);
    const oldList = await request(server).get('/api/v1/requirements').set('test-owner', teacherId).expect(200);
    const oldDetail = await legacy.getRequirement({ requirementId: row.id, teacherId });
    expect(oldDetail.ok).toBe(true);
    expect(oldList.body.data.items.find((item: { id: string }) => item.id === row.id)).toMatchObject({
      linkedDesignDoc: null, linkedTaskId: null, linkedCommitSha: null,
    });
    for (const response of [detail.body, list.body, oldList.body, oldDetail]) {
      for (const value of Object.values(links)) expect(JSON.stringify(response)).not.toContain(value);
    }
    expect(await prisma.userRequirement.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject(links);
    const legacyRecord = await legacy.createRequirement({ teacherId, sourceType: 'manual', category: 'other', verbatimQuote: '保留旧记录关联字段', ...links });
    expect(legacyRecord).toMatchObject({ ok: true, value: links });
    if (!legacyRecord.ok) throw new Error('legacy create failed');
    expect(await legacy.getRequirement({ requirementId: legacyRecord.value.id, teacherId })).toMatchObject({ ok: true, value: links });
  });
});
