import { raw, Router } from 'express';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { createRequireAuth, type AuthenticatedRequest } from '../middleware/require-auth.js';
import { getRequestDb } from '../../shared/database-pool/index.js';
import type { PrivacyRouterOptions } from './privacy.routes.js';

interface Summary { exportedAt: string; students: number; schedules: number; payments: number; lessons: number; records: number; feedback: number; media: number; totalRows: number }
interface Bundle { digest: string; summary: Summary; entries: Map<string, Buffer> }
interface ImportModule {
  inspectImport(bytes: Buffer): Promise<Bundle>;
  targetImportState(client: PrismaClient, teacherId: string, digest: string): Promise<'empty' | 'not_empty' | 'imported'>;
  restoreImport(client: PrismaClient, teacherId: string, bundle: Bundle): Promise<Summary & { alreadyImported: boolean }>;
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
  router.post('/privacy/import/preview', auth, (req: AuthenticatedRequest, res, next) => {
    sweep();
    const otherPreviews = [...pending.values()].filter(item => item.owner !== req.teacherId).length;
    if (inspecting || otherPreviews >= 2) { res.status(429).json({ ok: false, error: { code: 'RATE_LIMITED', message: '有数据包正在检查，请稍后重试' } }); return; }
    inspecting = true;
    res.once('finish', () => { if (!parsing) inspecting = false; }); res.once('close', () => { if (!parsing) inspecting = false; }); next();
  }, raw({ type: 'application/octet-stream', limit: '100mb' }), async (req: AuthenticatedRequest, res) => {
    const owner = req.teacherId!; sweep();
    if (options.limiter && !(await options.limiter.check(`privacy:import:${owner}`, 600000, 5)).allowed) {
      res.status(429).json({ ok: false, error: { code: 'RATE_LIMITED', message: '导入检查过于频繁，请稍后重试' } }); return;
    }
    if (!Buffer.isBuffer(req.body)) { res.status(400).json({ ok: false, error: { code: 'VALIDATION_ERROR', message: '请选择 ZIP 数据包' } }); return; }
    if ([...pending.values()].some(item => item.owner === owner && item.running)) { res.status(409).json({ ok: false, error: { code: 'VALIDATION_ERROR', message: '导入仍在进行，请等待完成' } }); return; }
    for (const [id, item] of pending) if (item.owner === owner) pending.delete(id);
    if ([...pending.values()].reduce((n, item) => n + item.bytes, req.body.length) > 200 * 1024 * 1024) { res.status(429).json({ ok: false, error: { code: 'RATE_LIMITED', message: '有其他导入检查正在进行，请稍后重试' } }); return; }
    parsing = true;
    try {
      const module = await load(); const bundle = await module.inspectImport(req.body);
      const state = await module.targetImportState(client(), owner, bundle.digest);
      const bytes = [...bundle.entries.values()].reduce((n, entry) => n + entry.length, 0);
      const token = randomUUID(); pending.set(token, { owner, bundle, bytes, expires: performance.now() + 600000 });
      const timer = setTimeout(sweep, 601000); timer.unref();
      res.json({ ok: true, data: { token, state, summary: bundle.summary } });
    } catch (error) { res.status(400).json({ ok: false, error: { code: 'VALIDATION_ERROR', message: error instanceof Error ? error.message : '数据包检查失败' } }); }
    finally { parsing = false; inspecting = false; }
  });
  router.post('/privacy/import/confirm', auth, async (req: AuthenticatedRequest, res) => {
    sweep(); const item = pending.get(req.body?.token as string);
    if (!item || item.owner !== req.teacherId) { res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: '导入预览已过期，请重新选择数据包' } }); return; }
    if (req.body?.confirm !== 'IMPORT' || item.running) { res.status(409).json({ ok: false, error: { code: 'VALIDATION_ERROR', message: '请确认导入，或等待正在执行的导入完成' } }); return; }
    item.running = true;
    try {
      const result = await (await load()).restoreImport(client(), req.teacherId!, item.bundle);
      options.logger?.info('privacy action', { actor: req.teacherId, action: 'privacy.import.completed', digest: item.bundle.digest });
      res.json({ ok: true, data: result });
    } catch {
      res.status(409).json({ ok: false, error: { code: 'VALIDATION_ERROR', message: '导入未完成：请确认工作台为空、数据包关系完整且本地加密存储可用。业务记录未写入，请保留数据包。' } });
    } finally { item.running = false; }
  });
  return router;
}
