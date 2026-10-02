import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAiBudgetService } from '../../../src/features/provider-usage/ai-budget-service.js';
import { createOcrBudgetRunner } from '../../../src/features/provider-usage/ocr-budget-runner.js';
import { OcrProviderUsageError } from '../../../src/shared/platform-services/types.js';

const prisma = new PrismaClient();
const service = createAiBudgetService(prisma);
const run = createOcrBudgetRunner(service);
const teachers: string[] = [];
const actor = `ocr-budget-${randomUUID()}@example.test`;
const policy = { model: 'deepseek-flash', teacherDailyTokens: 100_000, platformDailyTokens: 200_000,
  teacherDailyCostMicroCny: 100_000, platformDailyCostMicroCny: 200_000,
  maxInputTokens: 2048, maxOutputTokens: 200, inputMicroCnyPerMillion: 1_000_000, outputMicroCnyPerMillion: 1_000_000 };
async function teacher(status = 'active') {
  const id = randomUUID(); teachers.push(id);
  await prisma.teacherRegistry.create({ data: { id, email: `${id}@example.test`, passwordHash: 'synthetic', displayName: '图片额度核验', status } });
  return id;
}
const response = { text: '图片中的文字', usage: { promptTokens: 1000, completionTokens: 30 } };
beforeEach(async () => {
  await prisma.aiBudgetReservation.deleteMany();
  await prisma.aiBudgetSettings.deleteMany();
});
afterAll(async () => {
  await prisma.aiBudgetReservation.deleteMany(); await prisma.aiBudgetSettings.deleteMany();
  await prisma.adminAuditLog.deleteMany({ where: { actorEmail: actor } });
  await prisma.teacherRegistry.deleteMany({ where: { id: { in: teachers } } });
  await prisma.$disconnect();
});

describe('OCR 的持久额度与逐次真实用量', () => {
  it('发出图片前已预占，并将同一输出上限交给供应商；按回执结算', async () => {
    await service.configure(policy, 0, actor);
    const teacherId = await teacher();
    const result = await run({ teacherId, taskId: 'task-ocr', executionId: 'execution-ocr', channel: 'wechat' }, async limits => {
      expect(limits).toEqual({ maxOutputTokens: 200 });
      expect(await prisma.aiBudgetReservation.findFirst({ where: { teacherId } })).toMatchObject({
        state: 'reserved', heldTokens: 2248, heldCostMicroCny: 2248, teacherId,
        taskId: 'task-ocr', executionId: 'execution-ocr', channel: 'wechat', functionCategory: 'material_ocr',
      });
      return response;
    });
    expect(result).toEqual(response);
    expect(await prisma.aiBudgetReservation.findFirst({ where: { teacherId } })).toMatchObject({
      state: 'reported', heldTokens: 1030, heldCostMicroCny: 1030, promptTokens: 1000, completionTokens: 30,
    });
  });

  it('未配置、错误模型和不足输入预占均不调用供应商', async () => {
    const teacherId = await teacher(); const call = vi.fn(async () => response);
    await expect(run({ teacherId }, call)).rejects.toMatchObject({ reason: 'unconfigured' });
    await service.configure({ ...policy, model: 'deepseek-chat' }, 0, actor);
    await expect(run({ teacherId }, call)).rejects.toMatchObject({ reason: 'invalid' });
    await service.configure({ ...policy, maxInputTokens: 1024 }, 1, actor);
    await expect(run({ teacherId }, call)).rejects.toMatchObject({ reason: 'invalid' });
    expect(call).not.toHaveBeenCalled(); expect(await prisma.aiBudgetReservation.count()).toBe(0);
  });

  it('教师停用和额度不足会在出网前拒绝', async () => {
    await service.configure(policy, 0, actor);
    const call = vi.fn(async () => response);
    await expect(run({ teacherId: await teacher('disabled') }, call)).rejects.toMatchObject({ reason: 'unavailable' });
    await service.configure({ ...policy, platformDailyTokens: 2247 }, 1, actor);
    await expect(run({ teacherId: await teacher() }, call)).rejects.toMatchObject({ reason: 'platform_limit' });
    expect(call).not.toHaveBeenCalled(); expect(await prisma.aiBudgetReservation.count()).toBe(0);
  });

  it('失败重试按物理请求分别记账，未知用量不记零', async () => {
    await service.configure(policy, 0, actor); const teacherId = await teacher();
    await expect(run({ teacherId }, async () => { throw new Error('网络断开'); })).rejects.toThrow('网络断开');
    await expect(run({ teacherId }, async () => response)).resolves.toEqual(response);
    const rows = await prisma.aiBudgetReservation.findMany({ where: { teacherId }, orderBy: { createdAtTs: 'asc' } });
    expect(rows).toHaveLength(2); expect(new Set(rows.map(row => row.id)).size).toBe(2);
    expect(rows[0]).toMatchObject({ state: 'unknown', heldTokens: 2248, promptTokens: null, completionTokens: null });
    expect(rows[1]).toMatchObject({ state: 'reported', heldTokens: 1030 });
  });

  it('没有用量的文本不作为成功交付，保留全额预占', async () => {
    await service.configure(policy, 0, actor); const teacherId = await teacher();
    await expect(run({ teacherId }, async () => ({ text: '不能假定无费用' }))).rejects.toMatchObject({ reason: 'unknown' });
    expect(await prisma.aiBudgetReservation.findFirst({ where: { teacherId } })).toMatchObject({ state: 'unknown', heldTokens: 2248 });
  });

  it('供应商已报告费用但文本截断时，结算真实用量并继续拒绝识别成功', async () => {
    await service.configure(policy, 0, actor); const teacherId = await teacher();
    const partial = new OcrProviderUsageError({ kind: 'invalid_request', status: 502,
      retryable: false, message: '文本截断', usage: response.usage });
    await expect(run({ teacherId }, async () => { throw partial; })).rejects.toBe(partial);
    expect(await prisma.aiBudgetReservation.findFirst({ where: { teacherId } })).toMatchObject({
      state: 'reported', heldTokens: 1030, promptTokens: 1000, completionTokens: 30,
    });
  });

  it('真实用量越界记实并停止后续调用，不交付越界结果', async () => {
    await service.configure(policy, 0, actor); const teacherId = await teacher();
    await expect(run({ teacherId }, async () => ({ text: '太长', usage: { promptTokens: 3000, completionTokens: 400 } })))
      .rejects.toMatchObject({ reason: 'unknown' });
    expect(await prisma.aiBudgetReservation.findFirst({ where: { teacherId } })).toMatchObject({ state: 'overrun', heldTokens: 3400 });
    const next = vi.fn(async () => response);
    await expect(run({ teacherId }, next)).rejects.toMatchObject({ reason: 'unknown' }); expect(next).not.toHaveBeenCalled();
  });

  it('结算失败不返回成功，也不把已知请求改记零费用', async () => {
    await service.configure(policy, 0, actor); const teacherId = await teacher();
    const failing = createOcrBudgetRunner({ ...service, settle: async () => { throw new Error('结算暂不可用'); } });
    await expect(failing({ teacherId }, async () => response)).rejects.toThrow('结算暂不可用');
    expect(await prisma.aiBudgetReservation.findFirst({ where: { teacherId } })).toMatchObject({ state: 'reserved', heldTokens: 2248 });
  });
});
