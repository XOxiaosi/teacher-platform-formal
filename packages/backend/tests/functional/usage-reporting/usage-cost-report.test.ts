import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createUsageCostReportService } from '../../../src/features/usage-reporting/usage-cost-report.js';
import { createAdminUsageCostReportRouter } from '../../../src/features/usage-reporting/admin-usage-cost-report.routes.js';
import { createRequireAdmin } from '../../../src/shared/http-admin-auth/index.js';

const prisma = new PrismaClient();
const service = createUsageCostReportService(prisma);
const teacherIds = [randomUUID(), randomUUID(), randomUUID()];
const reservationIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
const adminEmail = `usage-report-${randomUUID()}@example.test`;
const taskId = `task-${randomUUID()}`;
const secondTaskId = `task-${randomUUID()}`;
const executionIds = [randomUUID(), randomUUID(), randomUUID()];
const range = { from: '2026-10-01T00:00:00.000Z', to: '2026-10-03T16:00:00.000Z' };

async function addTeacher(id: string) {
  await prisma.teacherRegistry.create({ data: { id, email: `${id}@example.test`, passwordHash: 'synthetic', displayName: '合成教师' } });
}

async function addReservation(input: {
  index: number; teacherIndex: number; taskId?: string | null; executionId?: string | null;
  channel?: string | null; functionCategory?: string | null; state: string;
  promptTokens?: number | null; completionTokens?: number | null; heldCostMicroCny: number; createdAtTs: Date;
}) {
  const settings = { id: reservationIds[input.index], teacherId: teacherIds[input.teacherIndex], dayKey: '2026-10-02',
    model: 'synthetic-only', settingsVersion: 1, state: input.state, maxInputTokens: 100, maxOutputTokens: 80,
    inputMicroCnyPerMillion: 1_000_000, outputMicroCnyPerMillion: 1_000_000,
    reservedTokens: 180, reservedCostMicroCny: 180, heldTokens: input.heldCostMicroCny,
    heldCostMicroCny: input.heldCostMicroCny, promptTokens: input.promptTokens ?? null,
    completionTokens: input.completionTokens ?? null, taskId: input.taskId ?? null,
    executionId: input.executionId ?? null, channel: input.channel ?? null,
    functionCategory: input.functionCategory ?? null, createdAtTs: input.createdAtTs };
  await prisma.aiBudgetReservation.create({ data: settings });
}

async function addOutcome(teacherIndex: number, executionId: string, outcome: string, rowTaskId: string) {
  await prisma.providerUsage.create({ data: {
    teacherId: teacherIds[teacherIndex], providerName: 'synthetic', model: 'synthetic-only',
    promptTokens: 9000, completionTokens: 8000, taskId: rowTaskId, executionId,
    eventKey: `usage-report-${randomUUID()}`, outcome, usageStatus: 'reported',
    synthetic: false, requestAt: new Date('2026-10-02T01:00:00.000Z'),
  } });
}

beforeAll(async () => {
  for (const id of teacherIds) await addTeacher(id);
  await addReservation({ index: 0, teacherIndex: 0, taskId, executionId: executionIds[0], channel: 'web',
    functionCategory: 'students', state: 'reported', promptTokens: 3, completionTokens: 2,
    heldCostMicroCny: 5, createdAtTs: new Date('2026-10-02T01:00:00.000Z') });
  await addReservation({ index: 1, teacherIndex: 0, taskId, executionId: executionIds[1], channel: 'web',
    functionCategory: 'students', state: 'unknown', heldCostMicroCny: 40,
    createdAtTs: new Date('2026-10-02T02:00:00.000Z') });
  await addReservation({ index: 2, teacherIndex: 1, taskId: secondTaskId, executionId: executionIds[2], channel: 'wechat',
    functionCategory: 'feedback', state: 'overrun', promptTokens: 7, completionTokens: 4,
    heldCostMicroCny: 11, createdAtTs: new Date('2026-10-02T03:00:00.000Z') });
  await addReservation({ index: 3, teacherIndex: 2, taskId: null, executionId: null, channel: null,
    functionCategory: null, state: 'reported', promptTokens: 2, completionTokens: 1,
    heldCostMicroCny: 3, createdAtTs: new Date('2026-10-01T10:00:00.000Z') });
  await addOutcome(0, executionIds[0], 'failed', taskId);
  await addOutcome(0, executionIds[1], 'outcome_unknown', taskId);
  await addOutcome(1, executionIds[2], 'completed', secondTaskId);
});

afterAll(async () => {
  await prisma.aiBudgetReservation.deleteMany({ where: { id: { in: reservationIds } } });
  await prisma.providerUsage.deleteMany({ where: { teacherId: { in: teacherIds } } });
  await prisma.teacherRegistry.deleteMany({ where: { id: { in: teacherIds } } });
  await prisma.$disconnect();
});

describe('管理逐次 AI 用量成本报表', () => {
  it('按预算调用事实归集同一 task 的多轮调用，不重复加入 ProviderUsage 汇总', async () => {
    const report = await service.report(range);
    expect(report.totals).toMatchObject({ calls: 4, knownUsageCalls: 3, unresolvedCalls: 1,
      promptTokens: 12, completionTokens: 7, totalTokens: 19,
      estimatedCostMicroCny: 19, heldCostMicroCny: 40,
      failedExecutions: 1, unknownExecutions: 1 });
    expect(report.byTask).toEqual(expect.arrayContaining([
      expect.objectContaining({ taskId, calls: 2, knownUsageCalls: 1, unresolvedCalls: 1,
        estimatedCostMicroCny: 5, heldCostMicroCny: 40, failedExecutions: 1, unknownExecutions: 1 }),
    ]));
    expect(report.totals.promptTokens).not.toBe(12 + 9000 * 3);
    expect(report.otherOperatingCosts).toEqual({ status: 'unregistered', amountMicroCny: null });
  });

  it('支持时间、教师、渠道、功能和未分类过滤；共享汇总不含教师正文', async () => {
    const daily = await service.report({ from: '2026-10-02T00:00:00.000Z', to: '2026-10-03T16:00:00.000Z' });
    expect(daily.totals.calls).toBe(3);
    const byTeacher = await service.report({ ...range, teacherId: teacherIds[0] });
    expect(byTeacher.totals.calls).toBe(2);
    const byChannel = await service.report({ ...range, channel: 'wechat' });
    expect(byChannel.totals.calls).toBe(1);
    const byFunction = await service.report({ ...range, functionCategory: 'students' });
    expect(byFunction.totals.calls).toBe(2);
    const unclassified = await service.report({ ...range, channel: 'unclassified', functionCategory: 'unclassified' });
    expect(unclassified.totals.calls).toBe(1);
    expect(JSON.stringify(unclassified)).not.toContain('合成教师');
    expect(JSON.stringify(unclassified)).not.toContain('synthetic-only prompt text');
  });

  it('报表重复读取不改写调用量，失败与未知执行保留状态和预留金额', async () => {
    const first = await service.report(range);
    const second = await service.report(range);
    expect(second.totals).toEqual(first.totals);
    expect(first.totals.failedExecutions).toBe(1);
    expect(first.totals.unknownExecutions).toBe(1);
    expect(first.totals.heldCostMicroCny).toBe(40);
  });

  it('管理员 cookie 才能读取；教师身份头不能访问，非法时间范围明确拒绝', async () => {
    const requireAdmin = createRequireAdmin({ validateToken: async token => token === 'synthetic-admin'
      ? { ok: true, value: { email: adminEmail } }
      : { ok: false, error: { code: 'PERMISSION_DENIED', message: '未登录' } } });
    const app = express();
    app.use(createAdminUsageCostReportRouter(service, requireAdmin));
    await request(app).get('/usage/cost-report').query(range).set('x-teacher-id', teacherIds[0]).expect(401);
    await request(app).get('/usage/cost-report').query(range).set('Cookie', 'adminToken=synthetic-admin').expect(200);
    await request(app).get('/usage/cost-report').query({ from: range.to, to: range.from }).set('Cookie', 'adminToken=synthetic-admin').expect(400);
  });
});
