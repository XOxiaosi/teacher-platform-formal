import type { TeachingTaskLease, TeachingTaskService } from '../../features/teaching-tasks/types.js';
export interface RuntimeLeaseScheduler {
  setTimeout(callback: () => void, delayMs: number): ReturnType<typeof setTimeout>;
  clearTimeout(handle: ReturnType<typeof setTimeout>): void;
}

export function createLeaseMonitor(
  tasks: TeachingTaskService,
  lease: TeachingTaskLease,
  heartbeatMs: number,
  scheduler: RuntimeLeaseScheduler,
) {
  const controller = new AbortController();
  let stopped = false;
  let lost = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | undefined;
  const schedule = () => {
    if (stopped || lost) return;
    timer = scheduler.setTimeout(() => {
      inFlight = heartbeat().finally(() => { inFlight = undefined; });
    }, heartbeatMs);
  };
  const heartbeat = async () => {
    if (stopped || lost) return;
    try {
      const result = await tasks.heartbeat(lease);
      if (!result.ok) {
        lost = true;
        controller.abort();
        return;
      }
    } catch {
      lost = true;
      controller.abort();
      return;
    }
    schedule();
  };
  schedule();
  return {
    signal: controller.signal,
    get lost() { return lost; },
    async stop() {
      stopped = true;
      if (timer !== undefined) scheduler.clearTimeout(timer);
      await inFlight;
    },
  };
}
