import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { ProviderError, type AsrAdapter, type OcrAdapter, type OcrBudgetContext, type ScanAdapter } from '../../shared/platform-services/index.js';
import type { BackgroundJobStore } from '../../shared/background-jobs/index.js';
import type { StorageService } from '../../shared/storage/types.js';
import type { MediaFileCipher } from './media-file-crypto.js';
import type { MediaPrismaClient, MediaTenantClientRunner } from './media-asset-service-options.js';
import { normalizeConfidence } from './media-asset-service-support.js';

type JobKind = 'transcription' | 'ocr' | 'scan';
type JobAsset = { id: string; sha256: string; mimeType: string };

interface MediaJobOptions {
  jobId: string;
  assetId: string;
  teacherId: string;
  getClient: () => Promise<MediaPrismaClient>;
  withTenantClient?: MediaTenantClientRunner;
  jobs: BackgroundJobStore;
  storage: StorageService;
  mediaCipher?: MediaFileCipher;
  delayMs: number;
  maxAttempts: number;
  backoffBaseMs: number;
}

type JobLoad =
  | { ok: true; row: JobAsset; content: Buffer }
  | { ok: false; stale: boolean; message: string };

type AttemptOutcome<T> =
  | { kind: 'success'; result: T }
  | { kind: 'provider_error'; error: unknown }
  | { kind: 'failed'; message: string }
  | { kind: 'stale'; message: string };

type AttemptMutation<T> = { result: T; data: Prisma.MediaAssetUpdateManyMutationInput };

function jobWhere(options: MediaJobOptions, kind: JobKind): Prisma.MediaAssetWhereInput {
  const base = {
    id: options.assetId,
    teacherId: options.teacherId,
    orphanStatus: { not: 'redacted' },
    originalRetentionStatus: 'available',
  } as const;
  if (kind === 'transcription') return { ...base, transcriptionStatus: 'pending', transcriptionJobId: options.jobId };
  if (kind === 'ocr') return { ...base, ocrStatus: 'pending', ocrJobId: options.jobId };
  return { ...base, scanStatus: 'pending', scanJobId: options.jobId };
}

function withJobTenantClient<T>(options: MediaJobOptions, operation: (client: MediaPrismaClient) => Promise<T>): Promise<T> {
  if (options.withTenantClient) return options.withTenantClient(options.teacherId, operation);
  return options.getClient().then(operation);
}

async function isCurrentJob(prisma: MediaPrismaClient, options: MediaJobOptions, kind: JobKind): Promise<boolean> {
  return (await prisma.mediaAsset.count({ where: jobWhere(options, kind) })) === 1;
}

async function readJobContent(prisma: MediaPrismaClient, options: MediaJobOptions, kind: JobKind): Promise<JobLoad> {
  const where = jobWhere(options, kind);
  const row = await prisma.mediaAsset.findFirst({ where });
  if (!row) return { ok: false, stale: true, message: '媒体原件已不可读取，或识别作业已被更新' };
  const fileRefs = row.chunkPaths.length > 0 ? row.chunkPaths : row.originalPath ? [row.originalPath] : [];
  if (fileRefs.length === 0) return { ok: false, stale: false, message: '媒体原件路径不存在' };

  const chunks: Buffer[] = [];
  const hash = createHash('sha256');
  let size = 0;
  for (const fileRef of fileRefs) {
    if (!await isCurrentJob(prisma, options, kind)) return { ok: false, stale: true, message: '媒体原件已不可读取，或识别作业已被更新' };
    const file = await options.storage.read({ fileRef });
    if (!file.ok) return { ok: false, stale: false, message: `读取媒体文件失败：${file.error.message}` };
    let plain: Buffer;
    if (row.encryptionVersion) {
      if (!options.mediaCipher || !options.mediaCipher.isEncrypted(file.value)) return { ok: false, stale: false, message: '媒体原件加密校验失败' };
      try {
        plain = options.mediaCipher.decrypt(file.value);
      } catch (error) {
        return { ok: false, stale: false, message: `媒体文件解密失败：${error instanceof Error ? error.message : String(error)}` };
      }
    } else {
      plain = file.value;
    }
    chunks.push(plain);
    hash.update(plain);
    size += plain.length;
    if (!await isCurrentJob(prisma, options, kind)) return { ok: false, stale: true, message: '媒体原件已不可读取，或识别作业已被更新' };
  }

  if (size !== row.sizeBytes || hash.digest('hex') !== row.sha256) {
    return { ok: false, stale: false, message: '媒体原件校验失败' };
  }
  return { ok: true, row: { id: row.id, sha256: row.sha256, mimeType: row.mimeType }, content: Buffer.concat(chunks, size) };
}

async function executeAttempt<T>(
  options: MediaJobOptions,
  kind: JobKind,
  invoke: (row: JobAsset, content: Buffer) => Promise<AttemptMutation<T>>,
): Promise<AttemptOutcome<T>> {
  try {
    return await withJobTenantClient(options, async prisma => {
      const loaded = await readJobContent(prisma, options, kind);
      if (!loaded.ok) return loaded.stale
        ? { kind: 'stale', message: loaded.message }
        : { kind: 'failed', message: loaded.message };

      let mutation: AttemptMutation<T>;
      try {
        mutation = await invoke(loaded.row, loaded.content);
      } catch (error) {
        return { kind: 'provider_error', error };
      }
      try {
        const persisted = await prisma.mediaAsset.updateMany({ where: jobWhere(options, kind), data: mutation.data });
        if (persisted.count !== 1) return { kind: 'stale', message: '识别作业已失效或原件已过期，结果未保存' };
        return { kind: 'success', result: mutation.result };
      } catch {
        return { kind: 'failed', message: '识别结果已返回但无法核对落库状态，结果未保存' };
      }
    });
  } catch (error) {
    return { kind: 'failed', message: error instanceof Error ? error.message : '租户数据库暂时不可用' };
  }
}

async function markJobFailed(options: MediaJobOptions, kind: JobKind): Promise<void> {
  try {
    await withJobTenantClient(options, async prisma => {
      const data = kind === 'transcription' ? { transcriptionStatus: 'failed' }
        : kind === 'ocr' ? { ocrStatus: 'failed' }
          : { scanStatus: 'error' };
      await prisma.mediaAsset.updateMany({ where: jobWhere(options, kind), data });
    });
  } catch {
    // The job record still reports failure; a lost tenant DB must not retain its client.
  }
}

async function wait(delayMs: number): Promise<void> {
  if (delayMs > 0) await new Promise((resolveDelay) => setTimeout(resolveDelay, delayMs));
}

function isRetryable(error: unknown): boolean {
  return error instanceof ProviderError && error.retryable;
}

async function runAttempts<T>(
  options: MediaJobOptions,
  kind: JobKind,
  invoke: (row: JobAsset, content: Buffer) => Promise<AttemptMutation<T>>,
  success: (result: T) => Record<string, unknown>,
): Promise<void> {
  const { jobId, jobs } = options;
  jobs.markRunning(jobId);
  await wait(options.delayMs);
  let lastError = '媒体处理失败';
  for (let attempt = 1; attempt <= options.maxAttempts; attempt += 1) {
    const outcome = await executeAttempt(options, kind, invoke);
    if (outcome.kind === 'success') {
      jobs.markSucceeded(jobId, success(outcome.result));
      return;
    }
    if (outcome.kind === 'stale') {
      jobs.markFailed(jobId, outcome.message);
      return;
    }
    if (outcome.kind === 'failed') {
      lastError = outcome.message;
      break;
    }
    lastError = outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
    if (!isRetryable(outcome.error) || attempt >= options.maxAttempts) break;
    await wait(options.backoffBaseMs * 2 ** (attempt - 1));
  }
  await markJobFailed(options, kind);
  jobs.markFailed(jobId, lastError);
}

export async function runTranscriptionJob(options: MediaJobOptions & { asr: AsrAdapter }): Promise<void> {
  try {
    await runAttempts(options, 'transcription', async (row, content) => {
      const result = await options.asr.transcribe({ assetId: row.id, sha256: row.sha256, content, mimeType: row.mimeType });
      return { result, data: { transcriptionStatus: 'completed', transcriptionText: result.text,
        transcriptionConfidence: normalizeConfidence(result.confidence) } };
    }, () => ({ assetId: options.assetId, transcriptionStatus: 'completed', provider: options.asr.provider }));
  } catch (error) {
    options.jobs.markFailed(options.jobId, error instanceof Error ? error.message : String(error));
  }
}

export interface RunOcrJobOptions extends MediaJobOptions {
  ocr: OcrAdapter;
  channel?: string;
}

export async function runOcrJob(options: RunOcrJobOptions): Promise<void> {
  try {
    const budgetContext: OcrBudgetContext = { teacherId: options.teacherId, taskId: options.jobId,
      ...(options.channel ? { channel: options.channel } : {}) };
    await runAttempts(options, 'ocr', async (row, content) => {
      const result = await options.ocr.ocr({ assetId: row.id, sha256: row.sha256, content, mimeType: row.mimeType, budgetContext });
      return { result, data: {
        ocrStatus: 'completed', ocrText: result.text, ocrConfidence: normalizeConfidence(result.confidence),
        ocrLayoutBlocks: result.blocks ? (result.blocks as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
      } };
    }, () => ({ assetId: options.assetId, ocrStatus: 'completed', provider: options.ocr.provider }));
  } catch (error) {
    options.jobs.markFailed(options.jobId, error instanceof Error ? error.message : String(error));
  }
}

export async function runScanJob(options: MediaJobOptions & { scan: ScanAdapter }): Promise<void> {
  try {
    await runAttempts(options, 'scan', async (row, content) => {
      const result = await options.scan.scan({ assetId: row.id, sha256: row.sha256, content, mimeType: row.mimeType });
      if (result.status === 'error') throw new Error(result.message ?? `扫描引擎返回 error（provider=${options.scan.provider}）`);
      if (result.status === 'clean') return { result, data: { scanStatus: 'clean', scanThreatName: null } };
      return { result, data: { scanStatus: 'infected', scanThreatName: result.threatName ?? null } };
    }, result => result.status === 'clean'
      ? ({ assetId: options.assetId, scanStatus: 'clean', provider: options.scan.provider })
      : ({ assetId: options.assetId, scanStatus: 'infected', threatName: result.threatName ?? null, provider: options.scan.provider }));
  } catch (error) {
    options.jobs.markFailed(options.jobId, error instanceof Error ? error.message : String(error));
  }
}
