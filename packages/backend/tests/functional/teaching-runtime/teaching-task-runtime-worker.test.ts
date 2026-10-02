import { afterEach, describe, expect, it, vi } from 'vitest';
import { ok } from '@teacher-platform/contracts';
import { createTeachingTaskRuntimeWorker } from '../../../src/app/teaching-runtime/teaching-task-runtime-worker.js';
import type { TeachingRuntimeDriver } from '../../../src/app/teaching-runtime/runtime-driver.js';

afterEach(() => vi.useRealTimers());

const unavailable: TeachingRuntimeDriver = {
  availability: 'unavailable', runtimeVersion: 'dsh-v1',
  async run() {
    return { ok: false, error: { code: 'VALIDATION_ERROR', field: 'runtime', message: 'unavailable', retryable: true } };
  },
};

const available: TeachingRuntimeDriver = {
  availability: 'test', runtimeVersion: 'dsh-v1',
  async run() {
    return { ok: true, value: {
      reply: 'unused', sessionRef: 'unused', status: 'succeeded', checkpoint: null,
      cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 0, synthetic: true },
    } };
  },
};

describe('TeachingTaskRuntimeWorker', () => {
  it('keeps unavailable work pending without claiming through the runner', async () => {
    const run = vi.fn();
    const worker = createTeachingTaskRuntimeWorker({
      driver: unavailable,
      runner: { run },
    });
    expect(worker.wake({ teacherId: 'teacher-a', taskId: 'task-a' })).toMatchObject({ ok: true, value: { queued: true } });
    await expect(worker.runOnce()).resolves.toMatchObject({ ok: true, value: { ran: false, pending: true, status: 'unavailable' } });
    expect(run).not.toHaveBeenCalled();
  });

  it('deduplicates a wake and runs it once when the driver is available', async () => {
    const run = vi.fn(async () => ok({ status: 'succeeded', executionId: 'execution-a' }));
    const worker = createTeachingTaskRuntimeWorker({
      driver: available,
      runner: { run },
    });
    expect(worker.wake({ teacherId: 'teacher-a', taskId: 'task-a' })).toMatchObject({ ok: true, value: { queued: true } });
    expect(worker.wake({ teacherId: 'teacher-a', taskId: 'task-a' })).toMatchObject({ ok: true, value: { queued: false } });
    await expect(worker.runOnce()).resolves.toMatchObject({ ok: true, value: { ran: true, pending: false, status: 'succeeded', executionId: 'execution-a' } });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith({ teacherId: 'teacher-a', taskId: 'task-a' });
  });

  it('serializes concurrent runOnce calls without leaving the later wake stranded', async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const run = vi.fn(async (input: { taskId: string }) => {
      if (input.taskId === 'task-a') await blocked;
      return ok({ status: 'succeeded', executionId: `execution-${input.taskId}` });
    });
    const worker = createTeachingTaskRuntimeWorker({ driver: available, runner: { run } });
    worker.wake({ teacherId: 'teacher-a', taskId: 'task-a' });
    worker.wake({ teacherId: 'teacher-a', taskId: 'task-b' });
    const first = worker.runOnce();
    const second = worker.runOnce();
    expect(run).toHaveBeenCalledTimes(1);
    release();
    await expect(first).resolves.toMatchObject({ ok: true, value: { ran: true } });
    await expect(second).resolves.toMatchObject({ ok: true, value: { ran: true, pending: false } });
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls.map(([input]) => input.taskId)).toEqual(['task-a', 'task-b']);
  });

  it('recovers without a wake, prioritizes new user input, and stops all polling', async () => {
    vi.useFakeTimers();
    let release!: (rows: Array<{ teacherId: string; taskId: string }>) => void;
    const scan = vi.fn(() => new Promise<Array<{ teacherId: string; taskId: string }>>(resolve => { release = resolve; }));
    const run = vi.fn(async () => ok({ status: 'succeeded', executionId: 'execution' }));
    const context = vi.fn(async <T>(_teacherId: string, action: () => Promise<T>): Promise<T> => action());
    const worker = createTeachingTaskRuntimeWorker({
      driver: available, runner: { run }, recovery: { scan, runInTeacherContext: context }, recoveryBatchSize: 2,
    });
    worker.start?.();
    worker.start?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(scan).toHaveBeenCalledTimes(1);
    worker.wake({ teacherId: 'teacher-new', taskId: 'new-request' });
    release([{ teacherId: 'teacher-old', taskId: 'recovered' }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(run.mock.calls).toEqual([
      [{ teacherId: 'teacher-new', taskId: 'new-request' }],
      [{ teacherId: 'teacher-old', taskId: 'recovered', recovery: true }],
    ]);
    expect(context.mock.calls.map(([teacherId]) => teacherId)).toEqual(['teacher-new', 'teacher-old']);
    await worker.stop?.();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(scan).toHaveBeenCalledTimes(1);
    expect(worker.wake({ teacherId: 'teacher-a', taskId: 'after-stop' }).ok).toBe(false);
  });

  it('does not start recovered work after shutdown while discovery is in flight', async () => {
    vi.useFakeTimers();
    let release!: (rows: Array<{ teacherId: string; taskId: string }>) => void;
    const scan = vi.fn(() => new Promise<Array<{ teacherId: string; taskId: string }>>(resolve => { release = resolve; }));
    const run = vi.fn();
    const worker = createTeachingTaskRuntimeWorker({ driver: available, runner: { run },
      recovery: { scan, runInTeacherContext: async (_teacherId, action) => action() } });
    worker.start?.();
    await vi.advanceTimersByTimeAsync(0);
    const stop = worker.stop?.();
    release([{ teacherId: 'teacher-a', taskId: 'saved-task' }]);
    await stop;
    expect(run).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps a throwing runner from stranding later requests', async () => {
    const run = vi.fn().mockRejectedValueOnce(new Error('database unavailable'))
      .mockResolvedValueOnce(ok({ status: 'succeeded', executionId: 'execution-b' }));
    const worker = createTeachingTaskRuntimeWorker({ driver: available, runner: { run } });
    worker.wake({ teacherId: 'teacher-a', taskId: 'task-a' });
    worker.wake({ teacherId: 'teacher-a', taskId: 'task-b' });
    const first = worker.runOnce();
    const second = worker.runOnce();
    expect((await first).ok).toBe(false);
    expect(await second).toMatchObject({ ok: true, value: { executionId: 'execution-b' } });
  });

  it('does not scan or claim durable work while the runtime is unavailable', async () => {
    vi.useFakeTimers();
    const scan = vi.fn();
    const run = vi.fn();
    const worker = createTeachingTaskRuntimeWorker({ driver: unavailable, runner: { run },
      recovery: { scan, runInTeacherContext: async (_teacherId, action) => action() } });
    worker.start?.();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(scan).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    await worker.stop?.();
  });
});
