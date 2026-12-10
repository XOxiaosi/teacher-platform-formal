import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { ok } from '@teacher-platform/contracts';
import { createTeachingTaskRuntimeRunner } from '../../../src/app/teaching-runtime/task-runtime-runner.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createFieldCipher, decryptFieldValue, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
let database: IsolatedPostgres;
const cipher = createFieldCipher(loadEncryptionKey().key);
beforeAll(async () => { database = await createIsolatedPostgres(); });
afterAll(async () => { await database?.cleanup(); });
describe('逐项保存回执', () => {
  it.each([
    { message: '新增学生合成小吴', reply: '学生已保存，全部办好了', expected: 'waiting_input' },
    { message: '查看学生名单', reply: '当前没有学生。', expected: 'succeeded' },
  ])('没有业务回执时如实报告：$message', async ({ message, reply, expected }) => {
    const prisma = database.prisma, teacherId = `no-receipt-${randomUUID()}`;
    const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
    const conversation = await tasks.createConversation({ teacherId });
    if (!conversation.ok) throw new Error('conversation');
    const accepted = await tasks.receiveMessage({ teacherId, conversationId: conversation.value.id, clientRequestId: randomUUID(), message });
    if (!accepted.ok) throw new Error('receive');
    const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks, actionTokenSigner: createActionTokenSigner({ secret: randomBytes(32) }),
      driver: { availability: 'test', runtimeVersion: 'dsh-v1', async run(input) {
        return ok({ reply, status: 'succeeded', sessionRef: `synthetic:${input.taskId}`, checkpoint: null,
          cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 0, synthetic: true } });
      } } });
    expect(await runner.run({ teacherId, taskId: accepted.value.task.id })).toMatchObject({ ok: true, value: { status: expected } });
    const execution = await prisma.agentExecution.findUniqueOrThrow({ where: { id: accepted.value.receipt.executionId } });
    const savedReply = decryptFieldValue(cipher, execution.reply!);
    if (expected === 'waiting_input') {
      expect(savedReply).toContain('未取得保存回执'); expect(savedReply).not.toContain('全部办好了');
    } else expect(savedReply).toBe(reply);
    expect(await prisma.student.count({ where: { teacherId } })).toBe(0);
    expect(await prisma.aiWriteReceipt.count({ where: { teacherId } })).toBe(0);
  });
  it('两次同工具写入均报告，失败和待补不被模型成功话术覆盖', async () => {
    const prisma = database.prisma;
    const teacherId = `results-${randomUUID()}`;
    const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
    const conversation = await tasks.createConversation({ teacherId });
    if (!conversation.ok) throw new Error('conversation');
    const accepted = await tasks.receiveMessage({ teacherId, conversationId: conversation.value.id, clientRequestId: randomUUID(), message: '登记欠费100元和200元，再登记第三笔欠费，另补录学生缺信息的小班课' });
    if (!accepted.ok) throw new Error('receive');
    const student = await prisma.student.create({ data: { teacherId, name: '合成小林' } });
    const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks, actionTokenSigner: createActionTokenSigner({ secret: randomBytes(32) }),
      driver: { availability: 'test', runtimeVersion: 'dsh-v1', async run(input) {
        for (const amountCents of [10000, 20000]) {
          const args = { studentId: student.id, amountCents };
          expect(await input.tools.execute('payments.recordDebt', args)).toMatchObject({ ok: true, value: { saved: true } });
          expect(await input.tools.execute('payments.recordDebt', args)).toMatchObject({ ok: true, value: { saved: true } });
        }
        expect(await input.tools.execute('payments.recordDebt', { studentId: student.id, amountCents: 30000 })).toMatchObject({ ok: false });
        expect(await input.tools.execute('lessons.backfillGroupComplete.prepare', { intentResolution: 'needs_clarification', clarificationQuestion: '请告诉我这批课是哪几位学生。' }))
          .toMatchObject({ ok: true, value: { saved: false } });
        return ok({ reply: '全部办好了', status: 'succeeded', sessionRef: `synthetic:${input.taskId}`, checkpoint: null,
          cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 6, synthetic: true } });
      } } });
    expect(await runner.run({ teacherId, taskId: accepted.value.task.id })).toMatchObject({ ok: true, value: { status: 'partial' } });
    const execution = await prisma.agentExecution.findUniqueOrThrow({ where: { id: accepted.value.receipt.executionId } });
    const reply = decryptFieldValue(cipher, execution.reply!);
    expect(reply).toContain('100'); expect(reply).toContain('200');
    expect(reply).toContain('失败'); expect(reply).toContain('待补'); expect(reply).toContain('哪几位学生');
    expect(reply).not.toContain('全部办好了');
    expect(await prisma.aiWriteReceipt.count({ where: { teacherId } })).toBe(2);
  });
});
