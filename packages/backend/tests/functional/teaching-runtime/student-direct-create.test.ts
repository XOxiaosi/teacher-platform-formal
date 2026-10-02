import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createTeachingTaskRuntimeRunner } from '../../../src/app/teaching-runtime/task-runtime-runner.js';
import type { TeachingRuntimeDriver } from '../../../src/app/teaching-runtime/runtime-driver.js';
import { createStudentDirectCreateUseCase } from '../../../src/app/teaching-runtime/student-direct-create.js';
import { safeToolDefinitions } from '../../../src/app/teaching-runtime/real-dsh-runtime.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';
import { createFieldCipherFromEnv, type FieldCipher } from '../../../src/shared/field-encryption/index.js';

let database: IsolatedPostgres;
let prisma: PrismaClient;
const cipher = createFieldCipherFromEnv();
const signer = createActionTokenSigner({ secret: 'synthetic-student-direct-create-secret-32' });
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });

async function setupCurrentExecution(message: string, markRunning = true) {
  const teacherId = `direct-${randomUUID()}`;
  const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
  const conversation = await tasks.createConversation({ teacherId });
  if (!conversation.ok) throw new Error('conversation setup failed');
  const received = await tasks.receiveMessage({ teacherId, conversationId: conversation.value.id,
    clientRequestId: randomUUID(), message });
  if (!received.ok) throw new Error('task setup failed');
  if (markRunning) await prisma.taskRuntime.update({ where: { id: received.value.task.id }, data: {
    status: 'running', currentExecutionId: received.value.receipt.executionId,
    leaseExpiresAtTs: new Date('2099-01-01T00:00:00.000Z'),
  } });
  return { teacherId, conversationId: conversation.value.id, taskId: received.value.task.id,
    executionId: received.value.receipt.executionId, tasks };
}

function grant(s: Awaited<ReturnType<typeof setupCurrentExecution>>, name: string, grade: string) {
  return { teacherId: s.teacherId, conversationId: s.conversationId, taskId: s.taskId,
    executionId: s.executionId, authorization: { name, grade }, name, grade };
}

describe('A04 assistant student creation direct authorization boundary', () => {
  it('saves only the exact teacher-authorized details and reads the student back without another confirmation', async () => {
    const message = '新增学生合成确认甲，年级初二';
    const s = await setupCurrentExecution(message, false);
    let directResult: unknown;
    let offeredTools: string[] = [];
    const driver: TeachingRuntimeDriver = { availability: 'test', runtimeVersion: 'dsh-v1', async run(input) {
      offeredTools = safeToolDefinitions(input).map(tool => tool.name);
      const created = await input.tools.execute('students.create', { name: '合成确认甲', grade: '初二' });
      directResult = created;
      return { ok: true, value: { reply: '学生合成确认甲（初二）已建档并保存。',
        sessionRef: `synthetic:${input.taskId}`, status: 'succeeded', checkpoint: null,
        cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 1, synthetic: true } } };
    } };
    const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks: s.tasks, driver, actionTokenSigner: signer });
    const runResult = await runner.run({ teacherId: s.teacherId, taskId: s.taskId });
    if (!runResult.ok) throw new Error(`runtime failed before result: ${JSON.stringify(runResult)}; offered=${JSON.stringify(offeredTools)}`);
    expect(offeredTools).toContain('students.create');
    expect(offeredTools).not.toContain('students.create.prepare');
    expect(await prisma.student.count({ where: { teacherId: s.teacherId, name: '模型臆造乙' } })).toBe(0);
    if (!directResult || typeof directResult !== 'object' || !('ok' in directResult) || directResult.ok !== true) {
      throw new Error(`direct create result: ${JSON.stringify(directResult)}`);
    }

    const student = await prisma.student.findFirstOrThrow({ where: { teacherId: s.teacherId, name: '合成确认甲', grade: '初二' } });
    expect(await prisma.student.count({ where: { teacherId: s.teacherId, name: '合成确认甲', grade: '初二' } })).toBe(1);
    expect(directResult).toMatchObject({ ok: true, value: { id: student.id, name: '合成确认甲', grade: '初二', saved: true,
      references: [{ type: 'Student', id: student.id }] } });
    expect(await prisma.changeLog.count({ where: { teacherId: s.teacherId, targetId: student.id, source: 'agent' } })).toBe(1);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId, actionName: 'students.create' } })).toBe(0);
    expect(await prisma.conversationTurn.count({ where: { teacherId: s.teacherId, conversationId: s.conversationId,
      eventKind: 'student_direct_create_receipt' } })).toBe(1);
  });

  it('replays the same transaction receipt after an outer step receipt failure without creating twice', async () => {
    const s = await setupCurrentExecution('新增学生合成恢复甲，年级高一');
    const useCase = createStudentDirectCreateUseCase({ getClient: async () => prisma, cipher });
    const input = grant(s, '合成恢复甲', '高一');
    const first = await useCase.create(input);
    expect(first.ok).toBe(true);
    // Simulate the outer task-step result write failing after the business transaction committed.
    // Recovery re-enters the inner use case with the exact same execution grant and reads its receipt.
    const replay = await useCase.create(input);
    expect(replay).toEqual(first);
    expect(await prisma.student.count({ where: { teacherId: s.teacherId, name: input.name, grade: input.grade } })).toBe(1);
    expect(await prisma.changeLog.count({ where: { teacherId: s.teacherId, source: 'agent',
      targetType: 'Student', targetId: first.ok ? first.value.id : '' } })).toBe(1);
    expect(await prisma.conversationTurn.count({ where: { conversationId: s.conversationId,
      eventKind: 'student_direct_create_receipt' } })).toBe(1);
  });

  it('reuses one owner-scoped same-name same-grade record and rejects cross-owner replay', async () => {
    const s = await setupCurrentExecution('新增学生合成复用甲，年级初一');
    const existing = await prisma.student.create({ data: { teacherId: s.teacherId, name: '合成复用甲', grade: '初一' } });
    const input = grant(s, '合成复用甲', '初一');
    const result = await createStudentDirectCreateUseCase({ getClient: async () => prisma, cipher }).create(input);
    expect(result).toMatchObject({ ok: true, value: { id: existing.id, reused: true, saved: true } });
    expect(await prisma.student.count({ where: { teacherId: s.teacherId, name: input.name, grade: input.grade } })).toBe(1);
    expect(await prisma.changeLog.count({ where: { teacherId: s.teacherId, targetId: existing.id,
      source: 'agent' } })).toBe(0);
    const foreign = await setupCurrentExecution('新增学生合成复用甲，年级初一');
    const denied = await createStudentDirectCreateUseCase({ getClient: async () => prisma, cipher }).create({
      ...grant(foreign, input.name, input.grade), teacherId: s.teacherId,
    });
    expect(denied.ok).toBe(false);
    expect(await prisma.student.count({ where: { teacherId: foreign.teacherId, name: input.name, grade: input.grade } })).toBe(0);
  });

  it('rejects mismatched model arguments and rolls back creation when audit encryption fails', async () => {
    const s = await setupCurrentExecution('新增学生合成约束甲，年级初二');
    const useCase = createStudentDirectCreateUseCase({ getClient: async () => prisma, cipher });
    const input = grant(s, '合成约束甲', '初二');
    expect((await useCase.create({ ...input, name: '模型臆造乙' })).ok).toBe(false);
    expect(await prisma.student.count({ where: { teacherId: s.teacherId, name: '模型臆造乙' } })).toBe(0);

    const brokenCipher = Object.assign(Object.create(cipher) as FieldCipher, {
      encryptJson: () => { throw new Error('synthetic audit encryption failure'); },
    });
    const failed = await createStudentDirectCreateUseCase({ getClient: async () => prisma, cipher: brokenCipher }).create(input);
    expect(failed.ok).toBe(false);
    expect(await prisma.student.count({ where: { teacherId: s.teacherId, name: input.name, grade: input.grade } })).toBe(0);
    expect(await prisma.changeLog.count({ where: { teacherId: s.teacherId, module: 'students' } })).toBe(0);
    expect(await prisma.conversationTurn.count({ where: { conversationId: s.conversationId,
      eventKind: 'student_direct_create_receipt' } })).toBe(0);
  });

  it('serializes concurrent retries into one student, one audit and one receipt', async () => {
    const s = await setupCurrentExecution('新增学生合成并发甲，年级初三');
    const input = grant(s, '合成并发甲', '初三');
    const useCase = createStudentDirectCreateUseCase({ getClient: async () => prisma, cipher });
    const results = await Promise.all([useCase.create(input), useCase.create(input)]);
    expect(results[0]).toEqual(results[1]);
    expect(results[0].ok).toBe(true);
    expect(await prisma.student.count({ where: { teacherId: s.teacherId, name: input.name, grade: input.grade } })).toBe(1);
    expect(await prisma.changeLog.count({ where: { teacherId: s.teacherId, source: 'agent' } })).toBe(1);
    expect(await prisma.conversationTurn.count({ where: { conversationId: s.conversationId,
      eventKind: 'student_direct_create_receipt' } })).toBe(1);
  });
});
