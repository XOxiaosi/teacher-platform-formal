import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createToolRegistry } from '../../../src/shared/tool-registry/index.js';
import { createTeachingQueryTools } from '../../../src/app/teaching-runtime/teaching-query-tools.js';
import { registerConversationMemoryTool } from '../../../src/app/teaching-runtime/conversation-memory-tool.js';
let database: IsolatedPostgres;
let prisma: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });

async function setup(currentSeq = 20) {
  const teacherId = randomUUID();
  const conversation = await prisma.conversation.create({ data: { teacherId } });
  const currentCreatedAtTs = new Date('2026-10-16T10:00:00Z');
  const registry = createToolRegistry();
  registerConversationMemoryTool(registry, async () => prisma, { conversationId: conversation.id,
    currentTurnId: 'current', currentSeq, currentCreatedAtTs, cipher });
  const tools = createTeachingQueryTools(registry, teacherId);
  async function turn(content: string, overrides: Record<string, unknown> = {}) {
    return prisma.conversationTurn.create({ data: { teacherId, conversationId: conversation.id, role: 'user',
      content: cipher.encrypt(content), seq: 1, createdAtTs: new Date('2026-10-16T09:00:00Z'), ...overrides } });
  }
  async function search(args: Record<string, unknown> = {}) {
    const result = await tools.execute('conversation.memory.search', args);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    if (!result.ok) throw new Error('search failed');
    return result.value as { items: Array<{ id: string; content: string; businessSaveVerified: boolean; execution: { status: string } | null; pendingActions: Array<{ status: string }>; nextContentOffset: number | null }>; hasMore: boolean; nextCursor: Record<string, string> | null; scanned: number };
  }
  return { teacherId, conversation, turn, search, tools };
}

describe('agent-selected bounded conversation memory', () => {
  it('enforces both teacher ownership and snapshot boundaries, hides redacted and invalidated turns', async () => {
    const s = await setup();
    const visible = await s.turn('允许的历史');
    await s.turn('已删除', { seq: 2, redactedAtTs: new Date() });
    await s.turn('失效', { seq: 3, invalidatedAtTs: new Date() });
    await s.turn('并发后续', { seq: 21 });
    await s.turn('本条消息', { seq: 20 });
    await s.turn('将来', { seq: 4, createdAtTs: new Date('2026-10-17T09:00:00Z') });
    await s.turn('账号不一致', { seq: 5, teacherId: 'other' });
    const otherConversation = await prisma.conversation.create({ data: { teacherId: 'other' } });
    const secret = await s.turn('其他老师', { seq: 1, conversationId: otherConversation.id });
    expect((await s.search({ scope: 'all' })).items.map(item => item.id)).toEqual([visible.id]);
    expect((await s.search({ scope: 'all', turnId: secret.id })).items).toEqual([]);
    expect((await s.tools.execute('conversation.memory.search', { teacherId: 'other' })).ok).toBe(false);
  });
  it('searches beyond recent nonmatches and supports bounded continuation of long text', async () => {
    const s = await setup();
    const first = await s.turn('匹配原文' + '甲'.repeat(2100));
    await s.turn('最近无匹配', { seq: 2, createdAtTs: new Date('2026-10-16T09:30:00Z') });
    const page = await s.search({ query: '匹配原文', pageSize: 1 });
    expect(page.items[0]?.id).toBe(first.id);
    expect(page.hasMore).toBe(false);
    expect(page.scanned).toBe(2);
    expect(page.items[0]?.content.length).toBe(500);
    expect(page.items[0]?.nextContentOffset).toBe(500);
    const rest = await s.search({ turnId: first.id, contentOffset: 2000 });
    expect(rest.items[0]?.content).toHaveLength(104);
    expect(rest.items[0]?.nextContentOffset).toBe(null);
  });
  it('searches across owned conversations by default and returns a snippet around the match', async () => {
    const s = await setup();
    const other = await prisma.conversation.create({ data: { teacherId: s.teacherId } });
    const target = await s.turn('甲'.repeat(1500) + '目标学生的进度', { conversationId: other.id });
    expect((await s.search()).items).toEqual([]);
    expect((await s.search({ query: '目标学生', scope: 'conversation' })).items).toEqual([]);
    const found = (await s.search({ query: '目标学生' })).items[0];
    expect(found?.id).toBe(target.id);
    expect(found?.content).toContain('目标学生的进度');
  });
  it('bounds search scans and advances the cursor without skipping unexamined rows', async () => {
    const s = await setup(300);
    for (let index = 0; index < 203; index++) await s.turn(index < 3 ? '目标' : '其他', {
      seq: index + 1, createdAtTs: new Date(Date.parse('2026-10-16T08:00:00Z') + index * 1000),
    });
    const first = await s.search({ query: '目标', pageSize: 1 });
    expect(first.items).toEqual([]);
    expect(first.scanned).toBe(200);
    expect(first.hasMore).toBe(true);
    const second = await s.search({ query: '目标', pageSize: 1, ...first.nextCursor });
    const third = await s.search({ query: '目标', pageSize: 1, ...second.nextCursor });
    expect(second.items).toHaveLength(1);
    expect(third.items).toHaveLength(1);
    expect(second.items[0]?.id).not.toBe(third.items[0]?.id);
  });
  it('shows failed execution and pending confirmation without treating either prose or success as saved', async () => {
    const s = await setup();
    const execution = await prisma.agentExecution.create({ data: { teacherId: s.teacherId, conversationId: s.conversation.id,
      clientRequestId: randomUUID(), requestFingerprint: 'synthetic', status: 'failed', stage: 'model' } });
    await s.turn('本次操作未完成', { executionId: execution.id, role: 'error', taskId: 'synthetic-task' });
    await prisma.pendingAction.create({ data: { teacherId: s.teacherId, conversationId: s.conversation.id,
      toolCallId: randomUUID(), actionName: 'assistant.intent', batchTaskId: 'synthetic-task', batchExecutionId: execution.id, targetType: 'intent',
      targetId: 'synthetic', parameters: {}, afterSummary: '合成', expiresAtTs: new Date('2026-10-18T00:00:00Z') } });
    const item = (await s.search()).items[0];
    expect(item).toMatchObject({ businessSaveVerified: false, execution: { status: 'failed' }, pendingActions: [{ status: 'pending' }] });
  });
  it('bounds long Chinese transcripts below the 12KB model result budget', async () => {
    const s = await setup();
    for (let seq = 1; seq <= 5; seq++) await s.turn('甲'.repeat(5000), { seq });
    const result = await s.search({ pageSize: 5 });
    expect(result.items).toHaveLength(5);
    expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThanOrEqual(12_000);
    expect(result.items.every(item => item.nextContentOffset === 500)).toBe(true);
  });
  it('rejects malformed paging and excessive pages before reading', async () => {
    const s = await setup();
    for (const args of [{ pageSize: 1000 }, { beforeId: 'id' }, { beforeCreatedAt: 'invalid', beforeId: 'id' },
      { contentOffset: 1 }, { query: 'a'.repeat(201) }, { scope: 'other' }]) {
      expect((await s.tools.execute('conversation.memory.search', args)).ok).toBe(false);
    }
  });
});
