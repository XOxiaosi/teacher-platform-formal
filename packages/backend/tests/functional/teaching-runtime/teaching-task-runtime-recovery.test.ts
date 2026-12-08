import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { err } from '@teacher-platform/contracts';
import type { TeachingRuntimeDriver } from '../../../src/app/teaching-runtime/runtime-driver.js';
import { createTeachingTaskRuntimeRunner } from '../../../src/app/teaching-runtime/task-runtime-runner.js';
import { createTeachingTaskRuntimeRecovery } from '../../../src/app/teaching-runtime/teaching-task-runtime-recovery.js';
import { createTeachingTaskRuntimeWorker } from '../../../src/app/teaching-runtime/teaching-task-runtime-worker.js';
import { createSyntheticTeachingRuntime } from '../../../src/app/teaching-runtime/synthetic-runtime-driver.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createClientProvider, getRequestDb, runWithRequestDb } from '../../../src/shared/database-pool/index.js';
import { currentTeacherId } from '../../../src/shared/ai-client/index.js';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';

const TEACHER = 'recovery-teacher';
const cipher = createFieldCipher(loadEncryptionKey().key);
let database: IsolatedPostgres | undefined;
let prisma: PrismaClient;
let requestSequence = 0;
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });
beforeEach(async () => {
  const teacherId = TEACHER;
  await prisma.conversationTurn.deleteMany({ where: { teacherId } });
  await prisma.stepReceipt.deleteMany({ where: { teacherId } });
  await prisma.agentExecution.deleteMany({ where: { teacherId } });
  await prisma.taskRuntime.deleteMany({ where: { teacherId } });
  await prisma.conversation.deleteMany({ where: { teacherId } });
});

async function received(conversationId?: string, message = '查看今天学生的课表') {
  const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
  if (!conversationId) {
    const created = await tasks.createConversation({ teacherId: TEACHER });
    if (!created.ok) throw new Error(created.error.message);
    conversationId = created.value.id;
  }
  const receipt = await tasks.receiveMessage({ teacherId: TEACHER, conversationId,
    clientRequestId: `recovery-request-${++requestSequence}`, message });
  if (!receipt.ok) throw new Error(receipt.error.message);
  return { tasks, conversationId, taskId: receipt.value.task.id, executionId: receipt.value.receipt.executionId };
}

function recoverySource() {
  return createTeachingTaskRuntimeRecovery({ prisma, allowUnregisteredTeachers: true,
    tasks: createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' }) });
}

describe('durable teaching task recovery', () => {
  it.each([true, false])('keeps the prior result if a resumed execution hits its attempt limit (saved=%s)', async saved => {
    const value = await received(undefined, saved ? '保存合成学情报告草稿' : '查询学生名单');
    const first: TeachingRuntimeDriver = { availability: 'test', runtimeVersion: 'dsh-v1', async run(input) {
      const result = saved ? await input.tools.execute('content.save', { requestId: 'before-cap', kind: 'learning_report',
        payload: { title: '合成学情报告', markdown: '教学建议' } }) : await input.tools.execute('students.list', {});
      expect(result).toMatchObject({ ok: true });
      return err({ code: 'VALIDATION_ERROR', field: 'DSH_HOST_UNAVAILABLE', message: '合成中断', retryable: true });
    } };
    const makeRunner = (driver: TeachingRuntimeDriver) => createTeachingTaskRuntimeRunner({ prisma, cipher, tasks: value.tasks, driver });
    await makeRunner(first).run({ teacherId: TEACHER, taskId: value.taskId });
    const detail = await value.tasks.getTask({ teacherId: TEACHER, taskId: value.taskId });
    if (!detail.ok) throw new Error(detail.error.message);
    expect(await value.tasks.resume({ teacherId: TEACHER, taskId: value.taskId, executionId: value.executionId,
      expectedVersion: detail.value.task.version })).toMatchObject({ ok: true });
    const stopped: TeachingRuntimeDriver = { availability: 'test', runtimeVersion: 'dsh-v1', run: async () => err({
      code: 'VALIDATION_ERROR', field: 'DSH_EXECUTION_LIMIT', message: '本次执行已达到模型调用上限', retryable: false,
    }) };
    await makeRunner(stopped).run({ teacherId: TEACHER, taskId: value.taskId });
    expect(await value.tasks.getTask({ teacherId: TEACHER, taskId: value.taskId })).toMatchObject({ ok: true, value: {
      task: { status: saved ? 'partial' : 'failed', canResume: false, lastError: { code: 'DSH_EXECUTION_LIMIT' } },
    } });
    const execution = await prisma.agentExecution.findUniqueOrThrow({ where: { id: value.executionId } });
    if (saved) {
      expect(cipher.tryDecrypt(execution.reply!)).toContain('教学内容已保存');
      expect(await prisma.teachingContentDocument.count({ where: { teacherId: TEACHER, kind: 'learning_report' } })).toBe(1);
    } else expect(execution.reply).toBeNull();
  });
  it('runs a database queued task after reconstructing the worker with no process-local wake', async () => {
    const value = await received();
    const recovery = recoverySource();
    const driver = createSyntheticTeachingRuntime({ actions: [{ type: 'reply', content: '恢复后的合成结果' }] });
    const worker = createTeachingTaskRuntimeWorker({ driver, recovery, recoveryIntervalMs: 60_000,
      runnerOptions: { prisma, tasks: value.tasks, cipher } });
    worker.start?.();
    try {
      await vi.waitFor(async () => {
        expect(await prisma.taskRuntime.findUnique({ where: { id: value.taskId } })).toMatchObject({ status: 'succeeded', attemptCount: 1 });
      });
    } finally { await worker.stop?.(); }
    expect(await prisma.conversationTurn.count({ where: { taskId: value.taskId, role: 'assistant' } })).toBe(1);
  });

  it('recovers an expired lease but never claims live work twice across competing workers', async () => {
    const value = await received();
    expect((await value.tasks.claim({ teacherId: TEACHER, taskId: value.taskId })).ok).toBe(true);
    const recovery = recoverySource();
    expect(await recovery.scan(10)).toEqual([]);
    await prisma.taskRuntime.update({ where: { id: value.taskId }, data: { leaseExpiresAtTs: new Date(0) } });
    const [candidate] = await recovery.scan(10);
    expect(candidate).toEqual({ teacherId: TEACHER, taskId: value.taskId });
    const driver = createSyntheticTeachingRuntime({ actions: [{ type: 'reply', content: '仅完成一次' }] });
    const run = vi.spyOn(driver, 'run');
    const workers = [1, 2].map(() => createTeachingTaskRuntimeWorker({ driver, recovery,
      runnerOptions: { prisma, tasks: value.tasks, cipher } }));
    workers.forEach(worker => worker.wake(candidate!));
    const results = await Promise.all(workers.map(worker => worker.runOnce()));
    expect(results.filter(result => result.ok)).toHaveLength(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(await prisma.taskRuntime.findUnique({ where: { id: value.taskId } })).toMatchObject({ status: 'succeeded', leaseEpoch: 2 });
  });

  it.each(['running', 'uncertain', 'waiting_confirmation', 'invalidated'])(
    'does not replay a task with an unsettled %s step after process loss', async status => {
      const value = await received();
      const claim = await value.tasks.claim({ teacherId: TEACHER, taskId: value.taskId });
      if (!claim.ok || 'unavailable' in claim.value) throw new Error('claim failed');
      await value.tasks.prepareStep({ ...claim.value.lease, executionId: value.executionId,
        stepKey: 'query:settled', inputFingerprint: 'settled', kind: 'query' });
      await value.tasks.completeStep({ ...claim.value.lease, executionId: value.executionId,
        stepKey: 'query:settled', result: { preserved: true } });
      await value.tasks.prepareStep({ ...claim.value.lease, executionId: value.executionId,
        stepKey: 'query:possible-write', inputFingerprint: 'test', kind: 'query' });
      await prisma.stepReceipt.updateMany({ where: { taskId: value.taskId, stepKey: 'query:possible-write' }, data: { status } });
      await prisma.taskRuntime.update({ where: { id: value.taskId }, data: { leaseExpiresAtTs: new Date(0) } });
      expect(await recoverySource().scan(10)).toEqual([]);
      expect(await prisma.stepReceipt.findFirst({ where: { taskId: value.taskId, stepKey: 'query:possible-write' } }))
        .toMatchObject({ status: status === 'running' ? 'uncertain' : status });
      expect(await prisma.stepReceipt.findFirst({ where: { taskId: value.taskId, stepKey: 'query:settled' } }))
        .toMatchObject({ status: 'succeeded', attemptCount: 1 });
      expect(await value.tasks.getTask({ teacherId: TEACHER, taskId: value.taskId }))
        .toMatchObject({ ok: true, value: { task: { status: 'partial', canResume: false, lastError: { code: 'TASK_INTERRUPTED' } } } });
      expect(await recoverySource().scan(10)).toEqual([]);
      expect(await prisma.conversationTurn.count({ where: { taskId: value.taskId, eventKind: 'task_error' } })).toBe(1);
    },
  );

  it('leaves unavailable, failed, waiting-input and archived conversations untouched', async () => {
    const values = await Promise.all(['failed', 'unavailable', 'waiting_input', 'partial'].map(async status => {
      const value = await received();
      await prisma.taskRuntime.update({ where: { id: value.taskId }, data: { status } });
      return value;
    }));
    const archived = await received();
    await prisma.conversation.update({ where: { id: archived.conversationId }, data: { status: 'archived' } });
    expect(await recoverySource().scan(10)).toEqual([]);
    expect(await prisma.taskRuntime.count({ where: { id: { in: values.map(value => value.taskId) }, attemptCount: 0 } })).toBe(4);
  });

  it('recovers only the latest user request in a conversation', async () => {
    const old = await received();
    const latest = await received(old.conversationId);
    expect(await recoverySource().scan(10))
      .toEqual([{ teacherId: TEACHER, taskId: latest.taskId }]);
    expect(await old.tasks.getTask({ teacherId: TEACHER, taskId: old.taskId }))
      .toMatchObject({ ok: true, value: { task: { status: 'failed', canResume: false, lastError: { code: 'TASK_SUPERSEDED' } } } });
  });

  it('rechecks the latest request at lease acquisition after discovery has returned', async () => {
    const old = await received();
    const [candidate] = await recoverySource().scan(10);
    await received(old.conversationId);
    expect(await old.tasks.claim({ ...candidate!, recovery: true }))
      .toMatchObject({ ok: false, error: { field: 'currentRequest' } });
    expect(await prisma.taskRuntime.findUnique({ where: { id: old.taskId } })).toMatchObject({ status: 'queued', attemptCount: 0 });
  });

  it('keeps an accepted retry visible and resumable if the process restarts before it runs', async () => {
    const value = await received();
    const claim = await value.tasks.claim({ teacherId: TEACHER, taskId: value.taskId });
    if (!claim.ok || 'unavailable' in claim.value) throw new Error('claim failed');
    await value.tasks.prepareStep({ ...claim.value.lease, executionId: value.executionId,
      stepKey: 'query:known-failure', kind: 'query', inputFingerprint: 'test' });
    await value.tasks.failStep({ ...claim.value.lease, executionId: value.executionId, stepKey: 'query:known-failure',
      error: { code: 'KNOWN_FAILURE', message: '未执行', retryable: true } });
    const partial = await value.tasks.finish({ ...claim.value.lease, executionId: value.executionId, status: 'partial' });
    if (!partial.ok) throw new Error('finish failed');
    expect((await value.tasks.resume({ teacherId: TEACHER, taskId: value.taskId,
      executionId: value.executionId, expectedVersion: partial.value.version })).ok).toBe(true);
    expect(await recoverySource().scan(10)).toEqual([]);
    const recovered = await value.tasks.getTask({ teacherId: TEACHER, taskId: value.taskId });
    expect(recovered).toMatchObject({ ok: true, value: { task: {
      status: 'partial', canResume: true, currentExecutionId: value.executionId,
      lastError: { code: 'TASK_RETRY_INTERRUPTED', retryable: true },
    } } });
    if (!recovered.ok) throw new Error('read failed');
    expect((await value.tasks.resume({ teacherId: TEACHER, taskId: value.taskId,
      executionId: value.executionId, expectedVersion: recovered.value.task.version })).ok).toBe(true);
    expect((await value.tasks.claim({ teacherId: TEACHER, taskId: value.taskId })).ok).toBe(true);
    expect(await prisma.conversationTurn.count({ where: { taskId: value.taskId, role: 'user' } })).toBe(1);
  });

  it('rejects a newly interrupted tool at the recovery claim instead of trusting an earlier scan', async () => {
    const value = await received();
    const [candidate] = await recoverySource().scan(10);
    const claim = await value.tasks.claim(candidate!);
    if (!claim.ok || 'unavailable' in claim.value) throw new Error('claim failed');
    await value.tasks.prepareStep({ ...claim.value.lease, executionId: value.executionId,
      stepKey: 'query:interrupted', kind: 'query', inputFingerprint: 'test' });
    await prisma.taskRuntime.update({ where: { id: value.taskId }, data: { leaseExpiresAtTs: new Date(0) } });
    expect(await value.tasks.claim({ ...candidate!, recovery: true }))
      .toMatchObject({ ok: false, error: { field: 'stepStatus' } });
    expect(await prisma.taskRuntime.findUnique({ where: { id: value.taskId } })).toMatchObject({ leaseEpoch: 1 });
  });

  it('aborts and settles an active recovered run before shutdown returns', async () => {
    const value = await received();
    let entered = false;
    const driver: TeachingRuntimeDriver = {
      availability: 'test', runtimeVersion: 'dsh-v1',
      async run(input) {
        entered = true;
        await new Promise<void>(resolve => input.signal.addEventListener('abort', () => resolve(), { once: true }));
        return err({ code: 'INTERNAL_ERROR', message: '合成运行已停止', retryable: true });
      },
    };
    const worker = createTeachingTaskRuntimeWorker({ driver, recovery: recoverySource(),
      runnerOptions: { prisma, tasks: value.tasks, cipher } });
    worker.start?.();
    try {
      await vi.waitFor(() => expect(entered).toBe(true));
    } finally { await worker.stop?.(); }
    expect(await prisma.taskRuntime.findUnique({ where: { id: value.taskId } }))
      .toMatchObject({ status: 'failed', leaseToken: null, leaseExpiresAtTs: null });
  });

  it('binds the recovered teacher database and identity for the entire run and releases on failure', async () => {
    const registry = { teacherRegistry: { findFirst: vi.fn(async () => ({ databaseName: 'teacher-recovery-db' })) } } as unknown as PrismaClient;
    const pool = { acquire: vi.fn(async () => prisma), release: vi.fn(), closeAll: vi.fn(), size: () => 1 };
    const recovery = createTeachingTaskRuntimeRecovery({ prisma: registry, pool,
      tasks: createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' }) });
    const provider = createClientProvider(registry);
    const unrelated = {} as PrismaClient;
    await runWithRequestDb({ client: unrelated, dbName: 'unrelated-request' }, async () => {
      await expect(recovery.runInTeacherContext(TEACHER, async () => {
        expect(await provider.getClient()).toBe(prisma);
        expect(currentTeacherId()).toBe(TEACHER);
        expect(pool.release).not.toHaveBeenCalled();
        throw new Error('synthetic failure');
      })).rejects.toThrow('synthetic failure');
      expect(getRequestDb()?.client).toBe(unrelated);
    });
    expect(pool.release).toHaveBeenCalledExactlyOnceWith('teacher-recovery-db');
    expect(registry.teacherRegistry.findFirst).toHaveBeenCalledWith({ where: { id: TEACHER, status: 'active' }, select: { databaseName: true } });
  });

  it('does not run a queued hint for a teacher who has been disabled', async () => {
    const registry = { teacherRegistry: { findFirst: vi.fn(async () => null) } } as unknown as PrismaClient;
    const pool = { acquire: vi.fn(), release: vi.fn(), closeAll: vi.fn(), size: () => 0 };
    const recovery = createTeachingTaskRuntimeRecovery({ prisma: registry, pool,
      tasks: createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' }) });
    const action = vi.fn();
    await expect(recovery.runInTeacherContext('disabled-teacher', action)).rejects.toThrow('教师当前不可用');
    expect(action).not.toHaveBeenCalled();
    expect(pool.acquire).not.toHaveBeenCalled();
  });

  it('requires an active registry identity in the production single-database shape too', async () => {
    const registry = { teacherRegistry: { findFirst: vi.fn(async () => null) } } as unknown as PrismaClient;
    const recovery = createTeachingTaskRuntimeRecovery({ prisma: registry,
      tasks: createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' }) });
    const action = vi.fn();
    await expect(recovery.runInTeacherContext('disabled-single-db', action)).rejects.toThrow('教师当前不可用');
    expect(action).not.toHaveBeenCalled();
  });
});
