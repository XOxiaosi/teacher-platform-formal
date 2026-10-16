import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { ok } from '@teacher-platform/contracts';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';
import { createFieldCipher, decryptJsonFieldValue, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createTeachingTaskRuntimeRunner } from '../../../src/app/teaching-runtime/task-runtime-runner.js';
import { safeToolDefinitions } from '../../../src/app/teaching-runtime/real-dsh-runtime.js';
import type { TeachingRuntimeDriver, TeachingRuntimeInput } from '../../../src/app/teaching-runtime/runtime-driver.js';
import { createHostToolBridge, parseHostRequest } from '../../../../../scripts/dsh-teaching-host.js';

const original = '添加一个学生名字叫陈知行，每周天早上8点到10点上课';
const deferred = '年级先不写';
const completed = '他是高三的，你帮我写入吧';
const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: 'synthetic-intake-continuation-at-least-32-characters' });
let database: IsolatedPostgres;
let prisma: PrismaClient;
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });

async function fixture() {
  const teacherId = `intake-continuation-${randomUUID()}`;
  const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
  const conversation = await tasks.createConversation({ teacherId });
  if (!conversation.ok) throw new Error(conversation.error.message);
  const seen: Array<{ message: string; names: string[]; history: TeachingRuntimeInput['history'] }> = [];
  let prepared: unknown;
  const run = vi.fn<TeachingRuntimeDriver['run']>(async input => {
    // Keep the production second tool filter and host protocol. Only model
    // decisions are synthetic; proposal registration and its database are real.
    const tools = safeToolDefinitions(input);
    seen.push({ message: input.message, names: tools.map(tool => tool.name), history: input.history });
    if (input.message === completed && tools.some(tool => tool.name === 'students.intake.prepare')) {
      // Synthetic model chooses to inspect memory for this pronoun; the runner
      // never decides based on a keyword and supplies no previous turns.
      expect(input.history).toEqual([{ role: 'user', content: completed }]);
      const memory = await input.tools.execute('conversation.memory.search', {});
      expect(memory).toMatchObject({ ok: true, value: { items: expect.arrayContaining([
        expect.objectContaining({ role: 'user', content: original, businessSaveVerified: false }),
        expect.objectContaining({ role: 'user', content: deferred, businessSaveVerified: false }),
      ]) } });
      const request = parseHostRequest({ sessionId: `synthetic:${input.taskId}`, executionId: input.executionId,
        sessionRoot: process.cwd(), resume: false, message: input.message, history: input.history, tools,
        model: 'synthetic-only', budget: { model: 'synthetic-only', version: 1, maxInputTokens: 50000, maxOutputTokens: 1000 } });
      const bridge = createHostToolBridge(request, frame => {
        void input.tools.execute(frame.name, frame.args).then(result => bridge.receive({
          type: 'tool_result', sessionId: request.sessionId, executionId: request.executionId, callId: frame.callId, result,
        }));
      });
      try {
        prepared = await bridge.execute('students.intake.prepare', {
          students: [{ key: 'first', name: '陈知行', grade: '高三' }],
          weeklySchedule: { weekdays: [7], start: '08:00', end: '10:00', participants: ['first'], format: '一对一' },
        });
      } finally { bridge.close(); }
    }
    return ok({ reply: prepared ? '已整理好，请核对完整安排后确认。' : '请补充陈知行的年级。',
      sessionRef: `synthetic:${input.taskId}`, checkpoint: null, status: 'waiting_input',
      cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: prepared ? 1 : 0, synthetic: true } });
  });
  const driver: TeachingRuntimeDriver = { availability: 'test', runtimeVersion: 'dsh-v1', run };
  const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks, driver, actionTokenSigner: signer });
  const send = async (message: string) => {
    // Match the WeChat adapter: each message is received without a taskId;
    // earlier turns stay persisted and are read only by an explicit memory call.
    const received = await tasks.receiveMessage({ teacherId, conversationId: conversation.value.id,
      clientRequestId: `synthetic:${randomUUID()}`, message });
    if (!received.ok) throw new Error(received.error.message);
    const result = await runner.run({ teacherId, taskId: received.value.task.id });
    expect(result).toMatchObject({ ok: true, value: { status: 'waiting_input' } });
    return received.value;
  };
  const counts = () => {
    const where = { teacherId };
    return Promise.all([prisma.student.count({ where }), prisma.recurrenceRule.count({ where }), prisma.schedule.count({ where }),
      prisma.payment.count({ where }), prisma.lesson.count({ where }), prisma.lessonLedgerEntry.count({ where }), prisma.changeLog.count({ where })]);
  };
  return { teacherId, run, seen, send, counts, get prepared() { return prepared; } };
}

describe('single student intake through the runner and real DSH tool admission', () => {
  it('keeps independent missing-grade and deferral messages without memory calls or business writes', async () => {
    const f = await fixture();
    await f.send(original);
    const second = await f.send(deferred);
    expect(f.run).toHaveBeenCalledTimes(2);
    expect(f.seen[1]?.history.filter(turn => turn.role === 'user').map(turn => turn.content)).toEqual([deferred]);
    expect(f.seen.every(call => call.names.includes('students.intake.prepare'))).toBe(true);
    expect(await prisma.taskRuntime.findUniqueOrThrow({ where: { id: second.task.id } })).toMatchObject({ status: 'waiting_input' });
    const execution = await prisma.agentExecution.findUniqueOrThrow({ where: { id: second.receipt.executionId } });
    expect(cipher.tryDecrypt(execution.reply!)).toMatch(/年级/);
    expect(await prisma.stepReceipt.count({ where: { executionId: second.receipt.executionId } })).toBe(0);
    expect(await prisma.pendingAction.count({ where: { teacherId: f.teacherId } })).toBe(0);
    expect(await f.counts()).toEqual(Array(7).fill(0));
  });

  it('lets the model retrieve earlier messages before proposing one unsaved complete intake card', async () => {
    const f = await fixture();
    const first = await f.send(original);
    const second = await f.send(deferred);
    expect(await prisma.pendingAction.count({ where: { teacherId: f.teacherId } })).toBe(0);
    expect(await f.counts()).toEqual(Array(7).fill(0));
    const third = await f.send(completed);
    expect(new Set([first.task.id, second.task.id, third.task.id]).size).toBe(3);
    const final = f.seen.find(call => call.message === completed)!;
    expect(final).toBeDefined();
    expect(final.names).toContain('conversation.memory.search');
    expect(final.names).toContain('students.intake.prepare');
    expect(final.names).toContain('students.create.prepare');
    expect(final.names).not.toContain('students.create');
    expect(final.history.filter(turn => turn.role === 'user').map(turn => turn.content)).toEqual([completed]);
    expect(f.prepared).toMatchObject({ status: 'pending_confirmation', saved: false });
    const pending = await prisma.pendingAction.findMany({ where: { teacherId: f.teacherId } });
    expect(pending).toHaveLength(1); expect(pending[0]).toMatchObject({ actionName: 'assistant.intent', status: 'pending' });
    expect(decryptJsonFieldValue(cipher, pending[0]!.parameters)).toMatchObject({
      version: 1, toolName: 'students.intake.prepare',
      args: { students: [{ key: 'first', name: '陈知行', grade: '高三' }],
        weeklySchedule: { weekdays: [7], start: '08:00', end: '10:00', participants: ['first'], format: '一对一' } },
    });
    expect(await f.counts()).toEqual(Array(7).fill(0));
    expect(f.run).toHaveBeenCalledTimes(3);
  });
});
