import type { PrismaClient } from '@prisma/client';
import type { MediaAssetRetentionSummary } from './media-asset-retention.js';

export const DEFAULT_MEDIA_RETENTION_SWEEP_INTERVAL_MS = 60_000;

export interface MediaAssetRetentionWorker {
  runOnce(): Promise<MediaAssetRetentionSummary>;
  start(): void;
  stop(): Promise<void>;
}

export interface CreateMediaAssetRetentionWorkerOptions {
  /** Runs sequentially over the real tenant clients supplied by the composition root. */
  forEachTenantClient: (operation: (client: PrismaClient) => Promise<void>) => Promise<void>;
  runForClient: (client: PrismaClient) => Promise<{ ok: true; value: MediaAssetRetentionSummary } | { ok: false; error: { message: string } }>;
  intervalMs?: number;
  onError?: (message: string) => void;
}

export function createMediaAssetRetentionWorker(options: CreateMediaAssetRetentionWorkerOptions): MediaAssetRetentionWorker {
  const intervalMs = options.intervalMs ?? DEFAULT_MEDIA_RETENTION_SWEEP_INTERVAL_MS;
  if (!Number.isInteger(intervalMs) || intervalMs < 1_000) throw new Error('媒体保留扫描周期必须至少为 1 秒');
  let timer: ReturnType<typeof setInterval> | undefined;
  let activeRun: Promise<MediaAssetRetentionSummary> | null = null;

  async function execute(): Promise<MediaAssetRetentionSummary> {
    const summary: MediaAssetRetentionSummary = { scanned: 0, tombstoned: 0, deleted: 0, lateWritesRemoved: 0, errors: 0 };
    try {
      await options.forEachTenantClient(async (client) => {
        const result = await options.runForClient(client);
        if (!result.ok) {
          summary.errors += 1;
          options.onError?.(result.error.message);
          return;
        }
        summary.scanned += result.value.scanned;
        summary.tombstoned += result.value.tombstoned;
        summary.deleted += result.value.deleted;
        summary.lateWritesRemoved += result.value.lateWritesRemoved;
        summary.errors += result.value.errors;
      });
    } catch {
      summary.errors += 1;
      options.onError?.('媒体原件保留扫描无法访问一个或多个租户数据库');
    }
    return summary;
  }

  function runOnce(): Promise<MediaAssetRetentionSummary> {
    if (activeRun) return activeRun;
    const current = execute();
    activeRun = current;
    void current.finally(() => {
      if (activeRun === current) activeRun = null;
    });
    return current;
  }

  return {
    runOnce,
    start() {
      if (timer) return;
      const sweep = () => {
        void runOnce().then((summary) => {
          if (summary.errors > 0) options.onError?.(`媒体原件保留扫描存在 ${summary.errors} 项待重试`);
        }).catch(() => options.onError?.('媒体原件保留扫描异常中断'));
      };
      sweep();
      timer = setInterval(sweep, intervalMs);
      timer.unref?.();
    },
    async stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
      await activeRun;
    },
  };
}
