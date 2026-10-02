import { createHash, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAiBudgetService } from '../../../src/features/provider-usage/ai-budget-service.js';
import { createOcrBudgetRunner } from '../../../src/features/provider-usage/ocr-budget-runner.js';
import { createDeepSeekOcrAdapter } from '../../../src/shared/platform-services/ocr/deepseek.js';

// Real image preparation and PostgreSQL reservations; only the external response
// is synthetic. No live provider request or teacher material is used.
const prisma = new PrismaClient();
const budget = createAiBudgetService(prisma);
const actor = `ocr-tiles-${randomUUID()}@example.test`;
const teacherIds: string[] = [];
const policy = {
  model: 'deepseek-flash', teacherDailyTokens: 100_000, platformDailyTokens: 200_000,
  teacherDailyCostMicroCny: 100_000, platformDailyCostMicroCny: 200_000,
  maxInputTokens: 2048, maxOutputTokens: 200,
  inputMicroCnyPerMillion: 1_000_000, outputMicroCnyPerMillion: 1_000_000,
};
let content: Buffer;

beforeAll(async () => {
  content = await sharp({ create: { width: 5000, height: 16, channels: 3, background: '#123456' } }).png().toBuffer();
});
beforeEach(async () => {
  await prisma.aiBudgetReservation.deleteMany();
  await prisma.aiBudgetSettings.deleteMany();
});
afterAll(async () => {
  await prisma.aiBudgetReservation.deleteMany();
  await prisma.aiBudgetSettings.deleteMany();
  await prisma.adminAuditLog.deleteMany({ where: { actorEmail: actor } });
  await prisma.teacherRegistry.deleteMany({ where: { id: { in: teacherIds } } });
  await prisma.$disconnect();
});

async function scenario(reply: (call: number) => Record<string, unknown>, teacherDailyTokens = policy.teacherDailyTokens) {
  const teacherId = randomUUID(); teacherIds.push(teacherId);
  await prisma.teacherRegistry.create({ data: {
    id: teacherId, email: `${teacherId}@example.test`, passwordHash: 'synthetic', displayName: '分片核验', status: 'active',
  } });
  await budget.configure({ ...policy, teacherDailyTokens }, 0, actor);
  const reservationIds: string[] = [];
  const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
    const current = await prisma.aiBudgetReservation.findMany({ where: { teacherId, state: 'reserved' } });
    expect(current).toHaveLength(1);
    expect(current[0]).toMatchObject({ heldTokens: 2248, taskId: 'tiles-task', executionId: 'tiles-execution',
      channel: 'wechat', functionCategory: 'material_ocr' });
    expect(reservationIds).not.toContain(current[0].id);
    reservationIds.push(current[0].id);
    const body = JSON.parse(String(init?.body));
    expect(body.max_tokens).toBe(200);
    const imageUrl: string = body.messages[0].content[1].image_url.url;
    expect(imageUrl).toMatch(/^data:image\/png;base64,/);
    const tile = await sharp(Buffer.from(imageUrl.split(',')[1], 'base64')).metadata();
    expect(tile).toMatchObject({ width: 2048, height: 16 });
    return new Response(JSON.stringify(reply(reservationIds.length)), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  const adapter = createDeepSeekOcrAdapter({ apiKey: 'synthetic-local-only', runBudgeted: createOcrBudgetRunner(budget), fetchImpl });
  return {
    fetchImpl, reservationIds,
    run: () => adapter.ocr({ assetId: 'synthetic-tiles', sha256: createHash('sha256').update(content).digest('hex'),
      content, mimeType: 'image/png', budgetContext: { teacherId, taskId: 'tiles-task', executionId: 'tiles-execution', channel: 'wechat' } }),
    rows: async () => Promise.all(reservationIds.map(id => prisma.aiBudgetReservation.findUniqueOrThrow({ where: { id } }))),
    count: () => prisma.aiBudgetReservation.count({ where: { teacherId } }),
  };
}
function providerReply(call: number, finishReason = 'stop', usage = true) {
  return { choices: [{ finish_reason: finishReason, message: { content: `segment-${call}` } }],
    ...(usage ? { usage: { prompt_tokens: 1000, completion_tokens: 30 } } : {}) };
}

describe('图片分片与持久额度联合边界', () => {
  it('三个实际分片各自预占和结算，同一业务上下文汇总一次且覆盖完整原图', async () => {
    const test = await scenario(providerReply);
    const result = await test.run();
    expect(test.fetchImpl).toHaveBeenCalledTimes(3);
    expect(result).toMatchObject({ text: 'segment-1\nsegment-2\nsegment-3', usage: { promptTokens: 3000, completionTokens: 90 } });
    expect(result.blocks?.map(block => block.bbox)).toEqual([
      { x: 0, y: 0, w: 2048, h: 16 }, { x: 1476, y: 0, w: 2048, h: 16 }, { x: 2952, y: 0, w: 2048, h: 16 },
    ]);
    const rows = await test.rows();
    expect(await test.count()).toBe(3);
    expect(rows.every(row => row.state === 'reported' && row.heldTokens === 1030 && row.heldCostMicroCny === 1030)).toBe(true);
    expect(rows.reduce((sum, row) => sum + row.heldTokens, 0)).toBe(3090);
  });

  it('后续分片额度不足时停止出网，已用额度保留且不交付部分文字', async () => {
    const test = await scenario(providerReply, 3000);
    await expect(test.run()).rejects.toMatchObject({ reason: 'teacher_limit' });
    expect(test.fetchImpl).toHaveBeenCalledTimes(1);
    expect(await test.count()).toBe(1);
    expect(await test.rows()).toMatchObject([{ state: 'reported', heldTokens: 1030 }]);
  });

  it.each(['length', 'insufficient_system_resource', 'aborted', 'content_filter', 'tool_calls', 'unrecognized'])
  ('第二片异常结束%s仍按真实用量结算，整次失败且不调用第三片', async finishReason => {
    const test = await scenario(call => providerReply(call, call === 2 ? finishReason : 'stop'));
    await expect(test.run()).rejects.toThrow('未保存部分识别内容');
    expect(test.fetchImpl).toHaveBeenCalledTimes(2);
    expect(await test.rows()).toMatchObject([{ state: 'reported', heldTokens: 1030 }, { state: 'reported', heldTokens: 1030 }]);
    expect(await test.count()).toBe(2);
  });

  it('第二片缺失结束标记时即使有文字与用量也不交付成功', async () => {
    const test = await scenario(call => {
      const result = providerReply(call);
      if (call === 2) return { ...result, choices: [{ message: { content: 'incomplete-segment' } }] };
      return result;
    });
    await expect(test.run()).rejects.toThrow('未保存部分识别内容');
    expect(test.fetchImpl).toHaveBeenCalledTimes(2);
    expect(await test.rows()).toMatchObject([{ state: 'reported', heldTokens: 1030 }, { state: 'reported', heldTokens: 1030 }]);
  });

  it('第二片缺用量回执时持久保留未知预占，不当作零费用或完整结果', async () => {
    const test = await scenario(call => providerReply(call, 'stop', call !== 2));
    await expect(test.run()).rejects.toMatchObject({ reason: 'unknown' });
    expect(test.fetchImpl).toHaveBeenCalledTimes(2);
    expect(await test.rows()).toMatchObject([
      { state: 'reported', heldTokens: 1030 }, { state: 'unknown', heldTokens: 2248, promptTokens: null, completionTokens: null },
    ]);
    expect(await test.count()).toBe(2);
  });
});
