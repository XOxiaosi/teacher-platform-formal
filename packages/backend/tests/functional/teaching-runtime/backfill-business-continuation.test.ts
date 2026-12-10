import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { ok } from '@teacher-platform/contracts';
import { createTeachingTaskRuntimeRunner } from '../../../src/app/teaching-runtime/task-runtime-runner.js';
import type { TeachingRuntimeInput } from '../../../src/app/teaching-runtime/runtime-driver.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createLessonLedgerService } from '../../../src/features/payments/index.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
let database: IsolatedPostgres;
const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: randomBytes(32) });
const tool = 'lessons.backfillGroupComplete.prepare';
const clear = { intentResolution: 'clear' };
const original = '帮我补录合成甲和合成乙2020年9月5日、10月31日、11月7日的小班历史课，晚上七点到九点';
beforeAll(async () => { database = await createIsolatedPostgres(); });
afterAll(async () => { await database?.cleanup(); });
async function setup() {
  const prisma = database.prisma, teacherId = `continuation-${randomUUID()}`;
  const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
  const conversation = await tasks.createConversation({ teacherId });
  if (!conversation.ok) throw new Error('conversation');
  const students = await Promise.all(['合成甲', '合成乙', '合成丙'].map(name => prisma.student.create({ data: { teacherId, name } })));
  const sessions = (corrected = false) => ['2020-09-05', '2020-10-31', '2020-11-07'].map(day => ({ day, start: '19:00', end: '21:00',
    attendances: [students[0]!, students[corrected ? 2 : 1]!].map(student => ({ studentId: student.id, status: 'attended', deductionUnits: 1 })) }));
  async function send(message: string, run: (input: TeachingRuntimeInput) => Promise<void>) {
    const accepted = await tasks.receiveMessage({ teacherId, conversationId: conversation.value.id, clientRequestId: randomUUID(), message });
    if (!accepted.ok) throw new Error('receive');
    let assertion: unknown;
    const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks, actionTokenSigner: signer, driver: {
      availability: 'test', runtimeVersion: 'dsh-v1', async run(input) {
        try { await run(input); } catch (error) { assertion = error; throw error; }
        return ok({ reply: '合成模型答复', status: 'succeeded', sessionRef: `synthetic:${input.taskId}`, checkpoint: null,
          cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 1, synthetic: true } });
      },
    } });
    const result = await runner.run({ teacherId, taskId: accepted.value.task.id });
    if (assertion) throw assertion;
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    return accepted.value;
  }
  return { prisma, teacherId, students, sessions, send };
}
describe('原事项接续的真实保存与边界', () => {
  it('再次纠正回原名时，以最新明确名字为准', async () => {
    const s = await setup();
    await s.send(original, async input => { await input.tools.execute(tool, { ...clear, sessions: s.sessions() }); });
    await s.send('名字写错了，合成乙改成合成丙', async input => { await input.tools.execute(tool, { ...clear, sessions: s.sessions(true) }); });
    await s.send('名字写错了，合成丙改成合成乙', async input => {
      expect(await input.tools.execute(tool, { ...clear, sessions: s.sessions() })).toMatchObject({ ok: true, value: { saved: false, question: expect.stringContaining('每堂都到齐') } });
      expect(await input.tools.execute(tool, { ...clear, sessions: s.sessions(true) })).toMatchObject({ ok: true, value: { saved: false, question: expect.stringContaining('哪几位学生') } });
    });
    expect(await s.prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });
  it('跨日纠名字、缩到月底再补出勤，只保存最新范围并能回读', async () => {
    const s = await setup();
    const past = await s.send(original, async input => {
      expect(await input.tools.execute(tool, { ...clear, sessions: s.sessions() })).toMatchObject({ ok: true, value: { saved: false, status: 'needs_clarification' } });
    });
    await s.prisma.conversationTurn.update({ where: { id: past.receipt.userTurnId }, data: { createdAtTs: new Date(Date.now() - 48 * 3600000) } });
    await s.send('名字写错了，合成乙改成合成丙', async input => {
      expect(input.history).toHaveLength(3);
      expect(await input.tools.execute(tool, { ...clear, sessions: s.sessions() })).toMatchObject({ ok: true, value: { saved: false, question: expect.stringContaining('哪几位学生') } });
      expect(await input.tools.execute(tool, { ...clear, sessions: s.sessions(true) })).toMatchObject({ ok: true, value: { saved: false, question: expect.stringContaining('每堂都到齐') } });
    });
    await s.send('那就录到十月底', async input => {
      expect(input.history).toHaveLength(3);
      expect(await input.tools.execute(tool, { ...clear, sessions: s.sessions(true) })).toMatchObject({ ok: false, error: { message: expect.stringContaining('截止范围') } });
      expect(await input.tools.execute(tool, { ...clear, sessions: s.sessions(true).slice(0, 2) })).toMatchObject({ ok: true, value: { saved: false } });
    });
    expect(await s.prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId } })).toBe(0);
    await s.send('他俩一次没落，都按出勤记', async input => {
      const args = { ...clear, sessions: s.sessions(true).slice(0, 2) };
      expect(await input.tools.execute(tool, args)).toMatchObject({ ok: true, value: { saved: true } });
      expect(await input.tools.execute(tool, args)).toMatchObject({ ok: true, value: { saved: true } });
    });
    expect(await s.prisma.schedule.count({ where: { teacherId: s.teacherId, status: 'completed' } })).toBe(2);
    const ledger = createLessonLedgerService({ getClient: async () => s.prisma, cipher });
    for (const [index, attended] of [2, 0, 2].entries()) {
      expect(await ledger.calculateBalance({ teacherId: s.teacherId, studentId: s.students[index]!.id })).toMatchObject({ ok: true, value: { attended, remaining: attended ? -attended : 0 } });
    }
    expect(await s.prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_deduction' } })).toBe(4);
  });
  it.each(['cancelled', 'expired'] as const)('不恢复已%s的确认授权', async state => {
    const s = await setup();
    await s.send(`${original}，先给我核对卡`, async input => {
      expect(await input.tools.execute(tool, { ...clear, sessions: s.sessions() })).toMatchObject({ ok: true, value: { saved: false, status: 'pending_confirmation' } });
    });
    await s.prisma.pendingAction.updateMany({ where: { teacherId: s.teacherId, actionName: 'assistant.intent' }, data: { status: state } });
    await s.send('每次都来了', async input => {
      expect(input.history).toHaveLength(1);
      expect(await input.tools.execute(tool, { ...clear, sessions: s.sessions() })).toMatchObject({ ok: false });
    });
    expect(await s.prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await s.prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });
  it('不接续已取消的原任务', async () => {
    const s = await setup();
    const past = await s.send(original, async () => {});
    await s.prisma.taskRuntime.update({ where: { id: past.task.id }, data: { status: 'cancelled' } });
    await s.send('每次都来了', async input => { expect(input.history).toHaveLength(1); });
    expect(await s.prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });
});
