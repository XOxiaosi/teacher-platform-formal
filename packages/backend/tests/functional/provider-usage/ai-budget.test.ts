import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAiBudgetService } from '../../../src/features/provider-usage/ai-budget-service.js';
import { budgetCost, chinaBudgetDay } from '../../../src/features/provider-usage/ai-budget-policy.js';
import { createAdminBudgetRouter } from '../../../src/features/provider-usage/ai-budget.routes.js';
import { createRequireAdmin } from '../../../src/shared/http-admin-auth/index.js';
import { createDshBudgetBridge } from '../../../src/app/teaching-runtime/dsh-budget-bridge.js';
import { budgetedStream, createHostBudgetBridge } from '../../../../../scripts/dsh-host-budget.js';
import type { DshHostRunRequest } from '../../../src/app/teaching-runtime/dsh-adapter-contract.js';

const prisma = new PrismaClient();
const secondClient = new PrismaClient();
const service = createAiBudgetService(prisma);
const anotherProcess = createAiBudgetService(secondClient);
const teachers: string[] = [];
const actor = `budget-${randomUUID()}@example.test`;
const policy = { model: 'deepseek-chat', teacherDailyTokens: 200, platformDailyTokens: 300,
  teacherDailyCostMicroCny: 200, platformDailyCostMicroCny: 300,
  maxInputTokens: 60, maxOutputTokens: 40, inputMicroCnyPerMillion: 1_000_000, outputMicroCnyPerMillion: 1_000_000 };
async function teacher() {
  const id = randomUUID(); teachers.push(id);
  await prisma.teacherRegistry.create({ data: { id, email: `${id}@example.test`, passwordHash: 'synthetic', displayName: '合成教师' } });
  return id;
}
const reserve = (teacherId: string, budget = service, id = randomUUID()) => budget.reserve({ id, teacherId, model: policy.model, settingsVersion: 1 });
beforeEach(async () => {
  await prisma.aiBudgetReservation.deleteMany();
  await prisma.aiBudgetSettings.deleteMany();
});
afterAll(async () => {
  await prisma.aiBudgetReservation.deleteMany(); await prisma.aiBudgetSettings.deleteMany();
  await prisma.adminAuditLog.deleteMany({ where: { actorEmail: actor } });
  await prisma.teacherRegistry.deleteMany({ where: { id: { in: teachers } } });
  await Promise.all([prisma.$disconnect(), secondClient.$disconnect()]);
});

describe('持久AI额度与费用预占', () => {
  it('供应商附带缓存命中数时仍结算，缓存数字进入调用日志', async () => {
    const configured = await service.configure(policy, 0, actor);
    const teacherId = await teacher();
    const identifiers = { sessionId: 'cache-usage', executionId: 'execution' };
    const onCall = vi.fn(async () => {});
    const bridge = createDshBudgetBridge({ service, teacherId, ...identifiers,
      policy: { ...policy, version: configured.version }, onCall });
    await bridge.handle({ type: 'budget_reserve', callId: 1, ...identifiers });
    await bridge.handle({ type: 'budget_settle', callId: 1, ...identifiers,
      usage: { promptTokens: 20, completionTokens: 10, cacheHitTokens: 8 } });
    expect(bridge.usage).toMatchObject({ modelCalls: 1, inputTokens: 20, outputTokens: 10, usageStatus: 'reported' });
    expect(onCall).toHaveBeenLastCalledWith(expect.objectContaining({ cacheHitTokens: 8 }));
    expect(await prisma.aiBudgetReservation.findFirst({ where: { teacherId } })).toMatchObject({ state: 'reported', heldTokens: 30 });
  });
  it('用数据库时刻结算未知和已报告消耗，不受主机时钟偏移影响', async () => {
    await service.configure(policy, 0, actor);
    const id = await teacher();
    const row = await reserve(id);
    const [before] = await prisma.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2000-01-01T00:00:00.000Z'));
    try {
      const unknown = await service.settle(row.id, id, null);
      const reported = await service.settle(row.id, id, { promptTokens: 1, completionTokens: 1 });
      const [after] = await prisma.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
      for (const item of [unknown, reported]) {
        expect(item.settledAtTs!.getTime()).toBeGreaterThanOrEqual(before.now.getTime());
        expect(item.settledAtTs!.getTime()).toBeLessThanOrEqual(after.now.getTime());
      }
    } finally { vi.useRealTimers(); }
  });
  it('未配置额度时拒绝调用，不展示无限额度', async () => {
    const id = await teacher();
    await expect(reserve(id)).rejects.toMatchObject({ reason: 'unconfigured' });
    expect(await service.snapshot(id)).toMatchObject({ configured: false });
    expect(await prisma.aiBudgetReservation.count()).toBe(0);
  });
  it('配置带版本检查与同事务管理员审计，零额度明确停止调用', async () => {
    const beforeAudits = await prisma.adminAuditLog.count({ where: { actorEmail: actor, action: 'ai-budget.configure' } });
    const first = await service.configure(policy, 0, actor);
    expect(first.version).toBe(1);
    await expect(service.configure(policy, 0, actor)).rejects.toMatchObject({ reason: 'changed' });
    const next = await service.configure({ ...policy, teacherDailyTokens: 0 }, 1, actor);
    const id = await teacher();
    await expect(service.reserve({ id: randomUUID(), teacherId: id, model: policy.model, settingsVersion: next.version })).rejects.toMatchObject({ reason: 'teacher_limit' });
    expect(await prisma.adminAuditLog.count({ where: { actorEmail: actor, action: 'ai-budget.configure', objectType: 'AiBudgetSettings' } })).toBe(beforeAudits + 2);
  });
  it('两个连接并发时教师和平台上限都不能被绕过', async () => {
    await service.configure(policy, 0, actor);
    const a = await teacher(); const b = await teacher();
    const teacherCalls = await Promise.allSettled([reserve(a), reserve(a, anotherProcess), reserve(a)]);
    expect(teacherCalls.filter(result => result.status === 'fulfilled')).toHaveLength(2);
    expect(teacherCalls.filter(result => result.status === 'rejected')).toHaveLength(1);
    const platformCalls = await Promise.allSettled([reserve(b), reserve(b, anotherProcess)]);
    expect(platformCalls.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(await prisma.aiBudgetReservation.count()).toBe(3);
    expect(await service.snapshot(a)).toMatchObject({ heldTokens: 200, remainingTokens: 0 });
    expect(await service.snapshot(b)).toMatchObject({ heldTokens: 100, remainingTokens: 100 });
  });
  it('费用先于token达到上限时同样阻止新调用', async () => {
    await service.configure({ ...policy, teacherDailyCostMicroCny: 99 }, 0, actor);
    await expect(reserve(await teacher())).rejects.toMatchObject({ reason: 'teacher_limit' });
    expect(await prisma.aiBudgetReservation.count()).toBe(0);
  });
  it('父子调用协议与真实数据库贯通：模型开始前额度已持久占用，完整响应后才释放差额', async () => {
    await service.configure({ ...policy, maxInputTokens: 10_000, maxOutputTokens: 800,
      teacherDailyTokens: 30_000, platformDailyTokens: 60_000, teacherDailyCostMicroCny: 30_000, platformDailyCostMicroCny: 60_000 }, 0, actor);
    const id = await teacher(); const configured = (await service.policy())!;
    const bounds = { model: configured.model, version: configured.version, maxInputTokens: configured.maxInputTokens, maxOutputTokens: configured.maxOutputTokens };
    const call: DshHostRunRequest = { sessionId: 'synthetic-session', executionId: 'synthetic-execution', sessionRoot: '/synthetic',
      resume: false, message: '查询', model: policy.model, tools: [], history: [], budget: bounds };
    const parent = createDshBudgetBridge({ service, teacherId: id, sessionId: call.sessionId, executionId: call.executionId, policy: bounds });
    const host = createHostBudgetBridge(call, frame => { void parent.handle({ ...frame }).then(result => host.receive(result), () => host.fail()); });
    let requests = 0;
    const stream = budgetedStream(bounds, host, value => value)({ provider: 'deepseek-official', model: policy.model, maxTokens: 800,
      messages: [{ role: 'user', content: [{ type: 'text', text: '查询' }] }] }, async function* () {
      expect(await anotherProcess.snapshot(id)).toMatchObject({ heldTokens: 10_800, unresolvedCalls: 1 }); requests += 1;
      yield { type: 'usage', usage: { inputTokens: 20, cacheReadTokens: 10, outputTokens: 10, reasoningTokens: 8, totalTokens: 40 } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    });
    for await (const chunk of stream) expect(chunk).toBeDefined();
    expect(requests).toBe(1); expect(parent.pending).toBe(false);
    expect(await service.snapshot(id)).toMatchObject({ heldTokens: 40, heldCostMicroCny: 40, unresolvedCalls: 0 });
    host.close();
  });
  it('DSH 执行最多发出八次模型请求，重建与并发恢复共用持久计数', async () => {
    const configured = await service.configure({ ...policy, maxInputTokens: 10_000, maxOutputTokens: 800,
      teacherDailyTokens: 100_000, platformDailyTokens: 200_000,
      teacherDailyCostMicroCny: 100_000, platformDailyCostMicroCny: 200_000 }, 0, actor);
    const id = await teacher();
    const anotherTeacherId = await teacher();
    const bounds = { model: configured.model, version: configured.version, maxInputTokens: configured.maxInputTokens, maxOutputTokens: configured.maxOutputTokens };
    const failures: unknown[] = [];
    const provider = vi.fn(async function* () {
      if (provider.mock.calls.length > 1) yield { type: 'usage', usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    });
    const open = (teacherId: string, executionId: string, budgetService = service) => {
      const call: DshHostRunRequest = { sessionId: 'synthetic-session', executionId, sessionRoot: '/synthetic', resume: true,
        message: '查询', model: policy.model, tools: [], history: [], budget: bounds };
      const parent = createDshBudgetBridge({ service: budgetService, teacherId, sessionId: call.sessionId, executionId,
        policy: bounds, limitExecutionAttempts: true });
      const host = createHostBudgetBridge(call, frame => {
        void parent.handle({ ...frame }).then(result => host.receive(result), error => { failures.push(error); host.fail(); });
      });
      const send = budgetedStream(bounds, host, value => value);
      return { close: () => host.close(), async run() {
        const stream = send({ provider: 'deepseek-official', model: policy.model, maxTokens: 800,
          messages: [{ role: 'user', content: [{ type: 'text', text: '查询' }] }] }, provider);
        for await (const chunk of stream) expect(chunk).toBeDefined();
      } };
    };
    const executionId = 'same-execution';
    const first = open(id, executionId);
    const resumed = [open(id, executionId), open(id, executionId, anotherProcess)];
    const independent = [open(anotherTeacherId, executionId), open(id, 'new-execution')];
    try {
      for (let i = 0; i < 7; i += 1) await first.run();
      first.close();
      const outcomes = await Promise.allSettled(resumed.map(host => host.run()));
      expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).toHaveLength(1);
      expect(outcomes.find(outcome => outcome.status === 'rejected')).toMatchObject({ reason: { message: 'DSH_BUDGET_UNAVAILABLE' } });
      expect(failures).toEqual([expect.objectContaining({ reason: 'execution_limit' })]);
      expect(provider).toHaveBeenCalledTimes(8);
      expect(await prisma.aiBudgetReservation.count({ where: { teacherId: id, executionId, state: 'unknown' } })).toBe(1);
      expect(await prisma.aiBudgetReservation.count({ where: { teacherId: id, executionId } })).toBe(8);
      await Promise.all(independent.map(host => host.run()));
      expect(provider).toHaveBeenCalledTimes(10);
    } finally {
      [first, ...resumed, ...independent].forEach(host => host.close());
    }
  });
  it('未知消耗在服务重建后保留全额；完整结算幂等，冲突与跨教师结算拒绝', async () => {
    await service.configure(policy, 0, actor);
    const a = await teacher(); const b = await teacher(); const row = await reserve(a);
    await service.settle(row.id, a, null);
    expect(await anotherProcess.snapshot(a)).toMatchObject({ heldTokens: 100, heldCostMicroCny: 100, unresolvedCalls: 1 });
    await expect(service.settle(row.id, b, { promptTokens: 1, completionTokens: 1 })).rejects.toMatchObject({ reason: 'invalid' });
    const usage = { promptTokens: 20, completionTokens: 10 };
    await service.settle(row.id, a, usage); await anotherProcess.settle(row.id, a, usage);
    expect(await service.snapshot(a)).toMatchObject({ heldTokens: 30, heldCostMicroCny: 30, unresolvedCalls: 0 });
    await expect(service.settle(row.id, a, { promptTokens: 20, completionTokens: 11 })).rejects.toMatchObject({ reason: 'changed' });
    await expect(reserve(a, service, row.id)).rejects.toMatchObject({ reason: 'duplicate' });
  });
  it.each(['reserved', 'unknown'])('旧日%s全额结转教师与平台额度，额度足够可继续且不伪造结算', async state => {
    await service.configure(policy, 0, actor);
    const id = await teacher(); const row = await reserve(id);
    if (state === 'unknown') await service.settle(row.id, id, null);
    await prisma.aiBudgetReservation.update({ where: { id: row.id }, data: { dayKey: '2000-01-01' } });
    expect(await service.snapshot(id)).toMatchObject({ heldTokens: 100, heldCostMicroCny: 100,
      remainingTokens: 100, unresolvedCalls: 1, reconciliationRequired: false });
    await expect(reserve(id)).resolves.toMatchObject({ teacherId: id });
    await expect(reserve(id)).rejects.toMatchObject({ reason: 'teacher_limit' });
    const other = await teacher(); await reserve(other);
    await expect(reserve(other)).rejects.toMatchObject({ reason: 'platform_limit' });
    expect(await service.snapshot()).toMatchObject({ heldTokens: 300, heldCostMicroCny: 300, remainingTokens: 0 });
    expect(await prisma.aiBudgetReservation.findUnique({ where: { id: row.id } })).toMatchObject({
      state, dayKey: '2000-01-01', heldTokens: 100, heldCostMicroCny: 100, promptTokens: null, completionTokens: null });
    await service.settle(row.id, id, { promptTokens: 10, completionTokens: 10 });
    // Reported usage remains attributed to its original day; only the old hold
    // leaves today's conservative budget, without releasing any current call.
    expect(await service.snapshot(id)).toMatchObject({ heldTokens: 100, heldCostMicroCny: 100, remainingTokens: 100 });
    expect(await service.snapshot()).toMatchObject({ heldTokens: 200, heldCostMicroCny: 200 });
    await expect(reserve(id)).resolves.toMatchObject({ teacherId: id });
  });
  it('跨日预占参与并发平台限额，今日未知调用只计一次，旧日已结算不结转', async () => {
    await service.configure({ ...policy, teacherDailyTokens: 500, teacherDailyCostMicroCny: 500 }, 0, actor);
    const a = await teacher(); const b = await teacher(); const c = await teacher();
    const old = await reserve(a); await service.settle(old.id, a, null);
    await prisma.aiBudgetReservation.update({ where: { id: old.id }, data: { dayKey: '2000-01-01' } });
    const current = await reserve(a); await service.settle(current.id, a, null);
    const settled = await reserve(a); await service.settle(settled.id, a, { promptTokens: 10, completionTokens: 10 });
    await prisma.aiBudgetReservation.update({ where: { id: settled.id }, data: { dayKey: '2000-01-01' } });
    expect(await service.snapshot()).toMatchObject({ heldTokens: 200, heldCostMicroCny: 200, unresolvedCalls: 2 });
    const outcomes = await Promise.allSettled([reserve(b, service), reserve(c, anotherProcess)]);
    expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter(result => result.status === 'rejected')).toHaveLength(1);
    expect(await service.snapshot()).toMatchObject({ heldTokens: 300, remainingTokens: 0 });
  });
  it('供应商回报越过单次上限时记录实际费用并停止后续调用', async () => {
    await service.configure(policy, 0, actor);
    const id = await teacher(); const row = await reserve(id);
    await service.settle(row.id, id, { promptTokens: 61, completionTokens: 1 });
    expect(await service.snapshot(id)).toMatchObject({ heldTokens: 62, reconciliationRequired: true });
    await expect(reserve(await teacher())).rejects.toMatchObject({ reason: 'unknown' });
    await prisma.aiBudgetReservation.update({ where: { id: row.id }, data: { dayKey: '2000-01-01' } });
    expect(await service.snapshot(id)).toMatchObject({ heldTokens: 62, reconciliationRequired: true });
    await expect(reserve(await teacher())).rejects.toMatchObject({ reason: 'unknown' });
  });
  it('整数计价向上取整，北京日期边界不依赖服务器时区', () => {
    expect(budgetCost(1, 1, { inputMicroCnyPerMillion: 1, outputMicroCnyPerMillion: 1 })).toBe(1);
    expect(chinaBudgetDay(new Date('2026-10-02T15:59:59Z')).day).toBe('2026-10-02');
    expect(chinaBudgetDay(new Date('2026-10-02T16:00:00Z'))).toEqual({ day: '2026-10-03', resetsAt: '2026-10-03T16:00:00.000Z' });
  });
  it('管理员核对不能提前释放正在处理的调用，旧调用凭证结算有审计与状态冲突保护', async () => {
    await service.configure(policy, 0, actor); const id = await teacher(); const row = await reserve(id);
    const input = { id: row.id, expectedState: 'reserved', promptTokens: 2, completionTokens: 1, reference: 'synthetic-provider-bill-001' };
    await expect(service.reconcile(input, actor)).rejects.toMatchObject({ reason: 'invalid' });
    await prisma.aiBudgetReservation.update({ where: { id: row.id }, data: { createdAtTs: new Date('2000-01-01') } });
    await expect(service.reconcile(input, actor)).resolves.toMatchObject({ state: 'reconciled' });
    await expect(service.reconcile(input, actor)).rejects.toMatchObject({ reason: 'changed' });
    expect(await service.snapshot(id)).toMatchObject({ heldTokens: 3, unresolvedCalls: 0 });
    expect(await prisma.adminAuditLog.count({ where: { actorEmail: actor, objectId: row.id, action: 'ai-budget.reconcile' } })).toBe(1);
    await expect(service.settle(row.id, id, { promptTokens: 2, completionTokens: 1 })).resolves.toMatchObject({ state: 'reconciled' });
  });
  it('审计写入失败时额度配置整笔回滚', async () => {
    await prisma.$executeRawUnsafe(`CREATE FUNCTION reject_budget_audit() RETURNS trigger AS $$ BEGIN IF NEW.action = 'ai-budget.configure' THEN RAISE EXCEPTION 'synthetic budget audit failure'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER reject_budget_audit BEFORE INSERT ON "AdminAuditLog" FOR EACH ROW EXECUTE FUNCTION reject_budget_audit()`);
    try {
      await expect(service.configure(policy, 0, actor)).rejects.toThrow();
      expect(await service.policy()).toBeNull();
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER reject_budget_audit ON "AdminAuditLog"');
      await prisma.$executeRawUnsafe('DROP FUNCTION reject_budget_audit()');
    }
  });
  it('管理员cookie专用，教师头不能改限额，未确认或版本冲突不写入', async () => {
    const auth = createRequireAdmin({ validateToken: async token => token === 'synthetic-admin'
      ? { ok: true, value: { email: actor } } : { ok: false, error: { code: 'PERMISSION_DENIED', message: '未登录' } } });
    const app = express(); app.use(express.json()); app.use(createAdminBudgetRouter(service, auth, auth));
    await request(app).get('/usage/budget').set('x-teacher-id', await teacher()).expect(401);
    await request(app).put('/usage/budget').set('Cookie', 'adminToken=synthetic-admin').send({ policy, expectedVersion: 0 }).expect(400);
    await request(app).put('/usage/budget').set('Cookie', 'adminToken=synthetic-admin').send({ policy, expectedVersion: 0, confirm: true }).expect(200);
    await request(app).put('/usage/budget').set('Cookie', 'adminToken=synthetic-admin').send({ policy, expectedVersion: 0, confirm: true }).expect(409);
    expect(await service.policy()).toMatchObject({ version: 1 });
  });
});
