import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { createTeachingTaskRuntimeRunner } from '../../../src/app/teaching-runtime/task-runtime-runner.js';
import { createSyntheticTeachingRuntime } from '../../../src/app/teaching-runtime/synthetic-runtime-driver.js';
import type { TeachingRuntimeInput } from '../../../src/app/teaching-runtime/runtime-driver.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createFieldCipher, decryptFieldValue, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';

const cipher = createFieldCipher(loadEncryptionKey().key);
const original = '阿甲和阿乙的课每周六晚上七到九，九月份四次课，国庆节二四六三次课，十月份十七二十四三十一，你帮我处理一下';
const checkIn = '要补录以下10堂小班课：9月5日、12日、19日、26日，10月2日、4日、6日、17日、24日、31日。两人都出勤、各扣1课时吗？';
const reviewReply = '已整理好，请核对意图后确认。尚未保存。';
const backfillTool = 'lessons.backfillGroupComplete.prepare';
let database: IsolatedPostgres;

beforeAll(async () => { database = await createIsolatedPostgres(); });
afterAll(async () => { await database?.cleanup(); });

describe('bounded history for historical class backfill follow-ups', () => {
  function fixture() {
    const prisma = database.prisma;
    const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
    const teacherId = `backfill-memory-${randomUUID()}`;
    const actionTokenSigner = createActionTokenSigner({ secret: randomBytes(32) });

    async function conversation(owner = teacherId) {
      const result = await tasks.createConversation({ teacherId: owner });
      if (!result.ok) throw new Error(result.error.message);
      return result.value.id;
    }

    // Use the same new-task entry the web composer uses, with no taskId supplied.
    async function send(conversationId: string, message: string, reply = '合成回复，未写入任何课时。', owner = teacherId,
      inspect?: (input: TeachingRuntimeInput) => Promise<void>) {
      const accepted = await tasks.receiveMessage({ teacherId: owner, conversationId, clientRequestId: randomUUID(), message });
      if (!accepted.ok) throw new Error(accepted.error.message);
      const driver = createSyntheticTeachingRuntime({ actions: [{ type: 'reply', content: reply }] });
      const runSynthetic = driver.run.bind(driver);
      const run = vi.spyOn(driver, 'run').mockImplementation(async input => {
        await inspect?.(input);
        return runSynthetic(input);
      });
      const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks, driver, actionTokenSigner });
      const result = await runner.run({ teacherId: owner, taskId: accepted.value.task.id });
      if (!result.ok) throw new Error(result.error.message);
      expect(run).toHaveBeenCalledTimes(1);
      return { ...accepted.value, input: run.mock.calls[0]![0] };
    }

    return { prisma, teacherId, conversation, send };
  }

  it.each(['录入前十次课', '先只补到10/31', '再次尝试', '对的，你写不进去吗'])('remembers the batch for %s while keeping the current authorization source', async (followUp) => {
    const { prisma, teacherId, conversation, send } = fixture();
    const current = await conversation();
    await send(current, '生成一段只供家长看的合成反馈，标记 secret-feedback。');
    const past = await send(current, original, checkIn);
    const clarified = '是我之前打错了，叫阿乙乙，是每次都到';
    await send(current, clarified, '这10堂小班课需要补录，9月5日到10月31日，19:00–21:00。');

    const active = await send(current, followUp);
    expect(active.task.id).not.toBe(past.task.id);
    expect(active.input).toMatchObject({ message: followUp, requestId: active.receipt.userTurnId, history: [
      { role: 'user', content: original },
      { role: 'assistant', content: expect.stringContaining('不是写入授权或保存回执') },
      { role: 'user', content: followUp },
    ] });
    expect(active.input.history[1]!.content).toContain(clarified);
    expect(active.input.history[1]!.content).toContain('19:00');
    expect(JSON.stringify(active.input.history)).not.toContain('secret-feedback');
    const reads = await prisma.stepReceipt.findMany({ where: { teacherId, executionId: active.receipt.executionId,
      status: 'succeeded', stepKey: { contains: ':conversation.memory.search:' } } });
    expect(reads.flatMap(step => step.sourceRefs as unknown[])).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'ConversationTurn', id: past.receipt.userTurnId }),
    ]));
    expect(await prisma.pendingAction.count({ where: { teacherId } })).toBe(0);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId } })).toBe(0);
  });

  it.each(['撤回刚才补录这笔课', '请写给家长的反馈', '评估一下学生成绩', '别处理这笔补录'])('does not cross the intervening instruction %s', async (intervening) => {
    const { conversation, send } = fixture();
    const current = await conversation();
    await send(current, original, checkIn);
    await send(current, intervening);
    const active = await send(current, '对的');
    expect(active.input.history).toEqual([{ role: 'user', content: '对的' }]);
  });

  it.each(['pending', 'cancelled', 'expired', 'missing'])('requires a linked review receipt when the generic reply has a %s card', async (status) => {
    const { prisma, teacherId, conversation, send } = fixture();
    const current = await conversation();
    const students = await Promise.all(['阿甲', '阿乙'].map(name => prisma.student.create({ data: { teacherId, name } })));
    const previous = await send(current, original, status === 'missing' ? reviewReply : undefined, teacherId, async input => {
      if (status === 'missing') return;
      const result = await input.tools.execute(backfillTool, { intentResolution: 'clear',
        sessions: ['09-05', '09-12', '09-19', '09-26', '10-02', '10-04', '10-06', '10-17', '10-24', '10-31']
          .map(date => ({ day: `2020-${date}`, start: '19:00', end: '21:00',
            attendances: students.map(student => ({ studentId: student.id, status: 'attended', deductionUnits: 1 })) })),
      });
      expect(result).toMatchObject({ ok: true, value: { saved: false, status: 'pending_confirmation' } });
    });
    const reply = await prisma.conversationTurn.findFirstOrThrow({ where: {
      teacherId, conversationId: current, executionId: previous.receipt.executionId, eventKind: 'assistant_message',
    } });
    expect(decryptFieldValue(cipher, reply.content)).toBe(reviewReply);
    if (status === 'cancelled') await prisma.pendingAction.updateMany({ where: { teacherId }, data: { status, cancelledAtTs: new Date() } });
    if (status === 'expired') await prisma.pendingAction.updateMany({ where: { teacherId }, data: { expiresAtTs: new Date('2000-01-01T00:00:00Z') } });
    const followUp = '先只补到10/31';
    const active = await send(current, followUp);
    expect(active.input.history).toEqual(status === 'pending' ? [
      { role: 'user', content: original },
      { role: 'assistant', content: expect.stringContaining('教师此前原话') },
      { role: 'user', content: followUp },
    ] : [{ role: 'user', content: followUp }]);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId } })).toBe(0);
    expect(await prisma.schedule.count({ where: { teacherId } })).toBe(0);
  });

  it('restricts the driver catalogue and actual execution to reads and the group backfill plan', async () => {
    const { prisma, teacherId, conversation, send } = fixture();
    const current = await conversation();
    await send(current, original, checkIn);
    await send(current, '再次尝试', undefined, teacherId, async input => {
      expect(input.message).toBe('再次尝试');
      expect(input.tools.definitions.some(tool => tool.name === 'lessons.backfillGroupComplete.prepare')).toBe(true);
      expect(input.tools.definitions.every(tool => tool.sideEffect === 'read' || tool.name === 'lessons.backfillGroupComplete.prepare')).toBe(true);
      expect(await input.tools.execute('students.list', {})).toMatchObject({ ok: true });
      expect(await input.tools.execute('students.updateProfile.prepare', {})).toMatchObject({ ok: false,
        error: { field: 'tool', message: '本次只接续小班历史补录，其他操作请另发指令' } });
    });
    expect(await prisma.pendingAction.count({ where: { teacherId } })).toBe(0);
  });

  it('keeps fresh questions independent and excludes another conversation or teacher', async () => {
    const { conversation, send } = fixture();
    const current = await conversation();
    await send(current, original, checkIn);
    const currentQuestion = '谢谢，给我生成一份家校反馈';
    expect((await send(current, currentQuestion)).input.history).toEqual([{ role: 'user', content: currentQuestion }]);
    const otherTeacher = `other-backfill-memory-${randomUUID()}`;
    const other = await conversation(otherTeacher);
    const sameTeacherOther = await conversation();
    await send(other, original, checkIn, otherTeacher);
    expect((await send(sameTeacherOther, '录入前十次课')).input.history).toEqual([{ role: 'user', content: '录入前十次课' }]);
  });

  it.each(['redactedAtTs', 'invalidatedAtTs', 'createdAtTs'] as const)('does not inherit an anchor with invalid %s', async (field) => {
    const { prisma, conversation, send } = fixture();
    const current = await conversation();
    const past = await send(current, original, checkIn);
    await prisma.conversationTurn.update({ where: { id: past.receipt.userTurnId },
      data: { [field]: new Date(Date.now() - 48 * 60 * 60_000) } });
    expect((await send(current, '再次尝试')).input.history).toEqual([{ role: 'user', content: '再次尝试' }]);
  });
});
