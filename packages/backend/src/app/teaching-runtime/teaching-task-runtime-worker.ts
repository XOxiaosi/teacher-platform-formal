import { err, internalError, ok, validationError, type CommonError, type Result } from '@teacher-platform/contracts';
import {
  createTeachingTaskRuntimeRunner,
  type TeachingTaskRuntimeRunner,
  type TeachingTaskRuntimeRunnerOptions,
} from './task-runtime-runner.js';
import { toTaskRuntimeAvailability, type TeachingRuntimeDriver } from './runtime-driver.js';
import type { TeachingTaskRecovery } from './teaching-task-runtime-recovery.js';

export interface TeachingTaskRuntimeWake {
  teacherId: string;
  taskId: string;
}

export interface TeachingTaskRuntimeWorkerOptions {
  /** The availability gate is checked before the worker calls runner.run. */
  driver: TeachingRuntimeDriver;
  /** Injected by production composition or a focused worker test. */
  runner?: TeachingTaskRuntimeRunner;
  /** Used only when runner is not injected. No timer or network starts here. */
  runnerOptions?: Omit<TeachingTaskRuntimeRunnerOptions, 'driver'>;
  recovery?: TeachingTaskRecovery;
  recoveryIntervalMs?: number;
  recoveryBatchSize?: number;
  onError?: () => void;
}

export interface TeachingTaskRuntimeWorker {
  readonly availability: TeachingRuntimeDriver['availability'];
  wake(input: TeachingTaskRuntimeWake): Result<{ queued: boolean }, CommonError>;
  /** Explicit host lifecycle; construction never starts timers or model work. */
  start?(): void;
  stop?(): Promise<void>;
  runOnce(): Promise<Result<{
    ran: boolean;
    pending: boolean;
    status?: string;
    executionId?: string | null;
  }, CommonError>>;
}

function key(input: TeachingTaskRuntimeWake): string {
  return `${input.teacherId}:${input.taskId}`;
}

/**
 * Foreground wakes are hints; bounded recovery discovers durable TaskRuntime
 * rows after process loss. The runner owns atomic claims and lease fencing.
 */
export function createTeachingTaskRuntimeWorker(
  options: TeachingTaskRuntimeWorkerOptions,
): TeachingTaskRuntimeWorker {
  const shutdown = new AbortController();
  const driver: TeachingRuntimeDriver = {
    ...options.driver,
    run: input => options.driver.run({ ...input, signal: AbortSignal.any([input.signal, shutdown.signal]) }),
  };
  const runner = options.runner ?? (options.runnerOptions
    ? createTeachingTaskRuntimeRunner({ ...options.runnerOptions, driver })
    : undefined);
  if (!runner) throw new Error('TeachingTaskRuntimeWorker 需要 runner 或 runnerOptions');
  const taskRunner = runner;
  const pending = new Map<string, TeachingTaskRuntimeWake>();
  const recovered = new Map<string, TeachingTaskRuntimeWake>();
  const intervalMs = options.recoveryIntervalMs ?? 5_000;
  const batchSize = options.recoveryBatchSize ?? 10;
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1) throw new Error('恢复间隔必须为正整数');
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 100) throw new Error('恢复批量必须在 1–100 之间');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let started = false;
  let stopped = false;
  let backgroundRun: Promise<void> | undefined;
  type RunResult = Result<{
    ran: boolean; pending: boolean; status?: string; executionId?: string | null;
  }, CommonError>;
  let activeRun: Promise<RunResult> | null = null;
  const hasPending = () => pending.size > 0 || recovered.size > 0;

  async function runNext(): Promise<RunResult> {
    if (stopped) return ok({ ran: false, pending: false, status: 'stopped' });
    const next = (pending.values().next().value ?? recovered.values().next().value) as TeachingTaskRuntimeWake | undefined;
    if (!next) return ok({ ran: false, pending: false });
    // Do not dequeue or claim an unavailable task. A later availability
    // transition can safely process the same durable task after another wake.
    if (toTaskRuntimeAvailability(options.driver.availability) === 'unavailable') {
      return ok({ ran: false, pending: true, status: 'unavailable' });
    }
    const recovery = !pending.has(key(next));
    pending.delete(key(next));
    recovered.delete(key(next));
    const runInput = recovery ? { ...next, recovery: true } : next;
    let result;
    try {
      result = options.recovery
        ? await options.recovery.runInTeacherContext(next.teacherId, () => taskRunner.run(runInput))
        : await taskRunner.run(runInput);
    } catch {
      return err(internalError('教学任务运行暂不可用，已保留数据库状态'));
    }
    if (!result.ok) return err(result.error);
    return ok({
      ran: true,
      pending: hasPending(),
      status: result.value.status,
      executionId: result.value.executionId,
    });
  }

  async function recoverAndRun() {
    try {
      if (toTaskRuntimeAvailability(options.driver.availability) === 'unavailable') return;
      if (options.recovery && recovered.size === 0) {
        for (const task of await options.recovery.scan(batchSize)) {
          if (stopped) return;
          if (!pending.has(key(task))) recovered.set(key(task), task);
        }
      }
      for (let index = 0; index < batchSize && !stopped && hasPending(); index += 1) {
        const result = await worker.runOnce();
        if (!result.ok) options.onError?.();
      }
    } catch {
      options.onError?.();
    }
  }

  function schedule(delay: number) {
    timer = setTimeout(() => {
      backgroundRun = recoverAndRun().finally(() => {
        backgroundRun = undefined;
        if (!stopped) schedule(intervalMs);
      });
    }, delay);
    timer.unref?.();
  }

  const worker: TeachingTaskRuntimeWorker = {
    availability: options.driver.availability,
    wake(input) {
      if (stopped) return err(internalError('教学任务运行器正在关闭'));
      if (!input.teacherId.trim()) return err(validationError('teacherId 不能为空', 'teacherId'));
      if (!input.taskId.trim()) return err(validationError('taskId 不能为空', 'taskId'));
      const requestKey = key(input);
      const queued = !pending.has(requestKey) && !recovered.has(requestKey);
      recovered.delete(requestKey);
      pending.set(requestKey, { teacherId: input.teacherId, taskId: input.taskId });
      return ok({ queued });
    },
    start() {
      if (started || stopped) return;
      started = true;
      schedule(0);
    },
    async stop() {
      stopped = true;
      shutdown.abort();
      if (timer !== undefined) clearTimeout(timer);
      pending.clear();
      recovered.clear();
      await backgroundRun;
      await activeRun;
    },

    async runOnce() {
      const previous = activeRun;
      const current = (async () => {
        if (previous) await previous;
        return runNext();
      })();
      activeRun = current;
      try {
        return await current;
      } finally {
        if (activeRun === current) activeRun = null;
      }
    },
  };
  return worker;
}
