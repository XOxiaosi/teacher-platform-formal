import { raw, Router } from 'express';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { createRequireAuth, type AuthenticatedRequest } from '../middleware/require-auth.js';
import { getRequestDb } from '../../shared/database-pool/index.js';
import type { PrivacyRouterOptions } from './privacy.routes.js';
import { assertStoredRestoreAuthorization, RestoreAuthorizationError } from './privacy-import-authorization.js';

interface Summary { exportedAt: string; students: number; schedules: number; payments: number; lessons: number; records: number; feedback: number; media: number; totalRows: number }
interface Bundle { digest: string; summary: Summary; entries: Map<string, Buffer> }
class RestoreAuthorizationUnavailable extends Error {}
interface ImportModule {
  inspectImport(bytes: Buffer, options: { authorizeStored: (input: { sourceTeacherId: string; bundleDigest: string }) => Promise<boolean> }): Promise<Bundle>;
  targetImportState(client: PrismaClient, teacherId: string, digest: string, options: { registryClient: PrismaClient }): Promise<'empty' | 'not_empty' | 'imported'>;
  restoreImport(client: PrismaClient, teacherId: string, bundle: Bundle, env: NodeJS.ProcessEnv, options: { registryClient: PrismaClient; authorizeRestore: (input: { sourceTeacherId: string; targetTeacherId: string; bundleDigest: string; representation: string }) => Promise<boolean> }): Promise<Summary & { alreadyImported: boolean }>;
}
export function createPrivacyImportRouter(options: PrivacyRouterOptions, moduleOverride?: ImportModule): Router {
  const router = Router();
  const auth = createRequireAuth(options.authService);
  const pending = new Map<string, { owner: string; expires: number; bundle: Bundle; bytes: number; running?: boolean }>();
  const sweep = () => { for (const [id, item] of pending) if (!item.running && item.expires < performance.now()) pending.delete(id); };
  let inspecting = false;
  let parsing = false;
  const modulePath = pathToFileURL(resolve(__dirname, '../../../../../packages/ops/lib/teacher-import.mjs')).href;
  const load = (): Promise<ImportModule> => moduleOverride ? Promise.resolve(moduleOverride) : import(modulePath) as Promise<ImportModule>;
  const client = () => getRequestDb()?.client ?? options.registryPrisma as PrismaClient;
  const authorizeStored = async (sourceTeacherId: string, targetTeacherId: string, bundleDigest: string) => {
    assertStoredRestoreAuthorization(sourceTeacherId, targetTeacherId, bundleDigest);
    let source: { status: string } | null;
    try { source = await options.registryPrisma.teacherRegistry.findUnique({ where: { id: sourceTeacherId }, select: { status: true } }); }
    catch { throw new RestoreAuthorizationUnavailable(); }
    if (!source || !['active', 'disabled'].includes(source.status)) throw new RestoreAuthorizationError();
    return true;
  };
  router.post('/privacy/import/preview', auth, (req: AuthenticatedRequest, res, next) => {
    sweep();
    const otherPreviews = [...pending.values()].filter(item => item.owner !== req.teacherId).length;
    if (inspecting || otherPreviews >= 2) { res.status(429).json({ ok: false, error: { code: 'RATE_LIMITED', message: '有数据包正在检查，请稍后重试' } }); return; }
    inspecting = true;
    res.once('finish', () => { if (!parsing) inspecting = false; }); res.once('close', () => { if (!parsing) inspecting = false; }); next();
  }, raw({ type: 'application/octet-stream', limit: '1gb' }), async (req: AuthenticatedRequest, res) => {
    const owner = req.teacherId!; sweep();
    if (options.limiter && !(await options.limiter.check(`privacy:import:${owner}`, 600000, 5)).allowed) {
      res.status(429).json({ ok: false, error: { code: 'RATE_LIMITED', message: '导入检查过于频繁，请稍后重试' } }); return;
    }
    if (!Buffer.isBuffer(req.body)) { res.status(400).json({ ok: false, error: { code: 'VALIDATION_ERROR', message: '请选择 ZIP 数据包' } }); return; }
    if ([...pending.values()].some(item => item.owner === owner && item.running)) { res.status(409).json({ ok: false, error: { code: 'VALIDATION_ERROR', message: '导入仍在进行，请等待完成' } }); return; }
    for (const [id, item] of pending) if (item.owner === owner) pending.delete(id);
    if ([...pending.values()].reduce((n, item) => n + item.bytes, req.body.length) > 1024 * 1024 * 1024) { res.status(429).json({ ok: false, error: { code: 'RATE_LIMITED', message: '有其他导入检查正在进行，请稍后重试' } }); return; }
    parsing = true;
    let stage: 'module' | 'package' | 'database' = 'module';
    try {
      const module = await load(); stage = 'package'; const bundle = await module.inspectImport(req.body, { authorizeStored: async input => {
        return authorizeStored(input.sourceTeacherId, owner, input.bundleDigest);
      } });
      stage = 'database';
      const state = await module.targetImportState(client(), owner, bundle.digest, { registryClient: options.registryPrisma as PrismaClient });
      const bytes = [...bundle.entries.values()].reduce((n, entry) => n + entry.length, 0);
      const token = randomUUID(); pending.set(token, { owner, bundle, bytes, expires: performance.now() + 600000 });
      const timer = setTimeout(sweep, 601000); timer.unref();
      res.json({ ok: true, data: { token, state, summary: bundle.summary } });
    } catch (error) {
      options.logger?.warn('privacy import preview failed', { actor: owner, stage, errorType: error instanceof Error ? error.name : 'unknown' });
      const denied = error instanceof RestoreAuthorizationError;
      const temporary = stage !== 'package' || error instanceof RestoreAuthorizationUnavailable;
      const message = denied ? error.message : !temporary
        ? error instanceof Error && error.message === '无法读取 ZIP 数据包' ? error.message : '数据包检查未通过，请确认格式、完整性及原加密密钥。'
        : '数据包检查暂时不可用，请稍后重试。';
      res.status(denied ? 403 : temporary ? 503 : 400).json({ ok: false, error: { code: denied ? 'PERMISSION_DENIED' : temporary ? 'INTERNAL_ERROR' : 'VALIDATION_ERROR', message } });
    }
    finally { parsing = false; inspecting = false; }
  });
  router.post('/privacy/import/confirm', auth, async (req: AuthenticatedRequest, res) => {
    sweep(); const item = pending.get(req.body?.token as string);
    if (!item || item.owner !== req.teacherId) { res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: '导入预览已过期，请重新选择数据包' } }); return; }
    if (req.body?.confirm !== 'IMPORT' || item.running) { res.status(409).json({ ok: false, error: { code: 'VALIDATION_ERROR', message: '请确认导入，或等待正在执行的导入完成' } }); return; }
    item.running = true;
    let stage: 'module' | 'restore' = 'module';
    try {
      const module = await load(); stage = 'restore';
      const result = await module.restoreImport(client(), req.teacherId!, item.bundle, process.env, { registryClient: options.registryPrisma as PrismaClient,
        authorizeRestore: async input => {
          if (input.representation === 'stored_encoding') return authorizeStored(input.sourceTeacherId, req.teacherId!, input.bundleDigest);
          if (input.representation === 'readable') return true;
          throw new RestoreAuthorizationError();
        } });
      options.logger?.info('privacy action', { actor: req.teacherId, action: 'privacy.import.completed', digest: item.bundle.digest });
      res.json({ ok: true, data: result });
    } catch (error) {
      const denied = error instanceof RestoreAuthorizationError;
      const temporary = stage === 'module' || error instanceof RestoreAuthorizationUnavailable;
      options.logger?.warn('privacy import confirm failed', { actor: req.teacherId, stage, errorType: error instanceof Error ? error.name : 'unknown' });
      res.status(denied ? 403 : temporary ? 503 : 409).json({ ok: false, error: { code: denied ? 'PERMISSION_DENIED' : temporary ? 'INTERNAL_ERROR' : 'VALIDATION_ERROR', message: denied ? error.message : temporary ? '数据包恢复暂时不可用，请稍后重试。' : '导入未完成：请保留数据包，核对工作台、数据包完整性和本地加密存储后重新检查原结果。' } });
    } finally { item.running = false; }
  });
  return router;
}
