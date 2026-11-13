import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPrivacyImportRouter } from '../../../src/app/routes/privacy-import.routes.js';
import type { PrivacyRouterOptions } from '../../../src/app/routes/privacy.routes.js';

describe('privacy import confirmation boundaries', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('requires exact server approval before stored decryption and checks it again at confirmation', async () => {
    const digest = 'a'.repeat(64); let persisted = false;
    const summary = { exportedAt: '2026-10-27', students: 0, schedules: 0, payments: 0, lessons: 0, records: 0, feedback: 0, media: 0, totalRows: 0 };
    const module = {
      inspectImport: vi.fn(async (_bytes: Buffer, options: { authorizeStored: (input: { sourceTeacherId: string; bundleDigest: string }) => Promise<boolean> }) => {
        await options.authorizeStored({ sourceTeacherId: 'source-a', bundleDigest: digest }); return { digest, summary, entries: new Map() };
      }),
      targetImportState: vi.fn().mockResolvedValue('empty'),
      restoreImport: vi.fn(async (...args: unknown[]) => {
        const options = args[4] as { authorizeRestore: (input: { sourceTeacherId: string; targetTeacherId: string; bundleDigest: string; representation: string }) => Promise<boolean> };
        await options.authorizeRestore({ sourceTeacherId: 'source-a', targetTeacherId: 'owner-b', bundleDigest: digest, representation: 'stored_encoding' });
        persisted = true; return { ...summary, alreadyImported: false };
      }),
    };
    const authService = { validateToken: async () => ({ ok: true, value: { teacherId: 'owner-b' } }) };
    const registryPrisma = { teacherRegistry: { findUnique: vi.fn().mockResolvedValue({ status: 'active' }) } };
    const app = express().use(express.json()).use(createPrivacyImportRouter({ authService, registryPrisma } as unknown as PrivacyRouterOptions, module));
    const preview = () => request(app).post('/privacy/import/preview').set('Cookie', 'sessionToken=owner-b').set('Content-Type', 'application/octet-stream').send(Buffer.from('synthetic encrypted zip'));
    vi.stubEnv('TEACHER_RESTORE_BINDINGS_JSON', ''); expect((await preview()).status).toBe(403); expect(persisted).toBe(false);
    vi.stubEnv('TEACHER_RESTORE_BINDINGS_JSON', JSON.stringify({ version: 'teacher-restore/1', bindings: [{ sourceTeacherId: 'source-a', targetTeacherId: 'owner-b', bundleDigest: digest, active: true }] }));
    const allowed = await preview(); expect(allowed.status).toBe(200);
    vi.stubEnv('TEACHER_RESTORE_BINDINGS_JSON', '');
    const confirm = await request(app).post('/privacy/import/confirm').set('Cookie', 'sessionToken=owner-b').send({ token: allowed.body.data.token, confirm: 'IMPORT' });
    expect(confirm.status).toBe(403); expect(persisted).toBe(false);
  });
  it('requires authentication, owner token and explicit confirmation; invokes persistence only after confirm', async () => {
    const summary = { exportedAt: '2026-10-07', students: 1, schedules: 0, payments: 0, lessons: 0, records: 0, feedback: 0, media: 0, totalRows: 1 };
    const restoreImport = vi.fn().mockResolvedValue({ ...summary, alreadyImported: false });
    const module = { inspectImport: vi.fn().mockResolvedValue({ digest: 'synthetic', summary, entries: new Map() }), targetImportState: vi.fn().mockResolvedValue('empty'), restoreImport };
    const authService = { validateToken: async (token: string) => ({ ok: true, value: { teacherId: token } }) };
    const app = express(); app.use(express.json()); app.use(createPrivacyImportRouter({ authService, registryPrisma: {} } as PrivacyRouterOptions, module));
    expect((await request(app).post('/privacy/import/preview').send(Buffer.from('zip'))).status).toBe(401);
    const response = await request(app).post('/privacy/import/preview').set('Cookie', 'sessionToken=owner-a').set('Content-Type', 'application/octet-stream').send(Buffer.from('zip'));
    expect(response.status).toBe(200); expect(restoreImport).not.toHaveBeenCalled();
    const token = response.body.data.token;
    expect((await request(app).post('/privacy/import/confirm').set('Cookie', 'sessionToken=owner-b').send({ token, confirm: 'IMPORT' })).status).toBe(404);
    expect((await request(app).post('/privacy/import/confirm').set('Cookie', 'sessionToken=owner-a').send({ token })).status).toBe(409);
    expect(restoreImport).not.toHaveBeenCalled();
    expect((await request(app).post('/privacy/import/confirm').set('Cookie', 'sessionToken=owner-a').send({ token, confirm: 'IMPORT' })).status).toBe(200);
    expect(restoreImport).toHaveBeenCalledWith({}, 'owner-a', expect.objectContaining({ digest: 'synthetic' }), expect.any(Object), { registryClient: {}, authorizeRestore: expect.any(Function) });
  });

  it('does not expose tenant database or module paths when preview infrastructure fails', async () => {
    const authService = { validateToken: async () => ({ ok: true, value: { teacherId: 'owner' } }) };
    const module = { inspectImport: vi.fn().mockResolvedValue({ digest: 'valid', summary: {}, entries: new Map() }), targetImportState: vi.fn().mockRejectedValue(new Error('private tenant teacher_db_other at C:/private/data')), restoreImport: vi.fn() };
    const app = express().use(createPrivacyImportRouter({ authService, registryPrisma: {} } as PrivacyRouterOptions, module as never));
    const response = await request(app).post('/privacy/import/preview').set('Cookie', 'sessionToken=owner').set('Content-Type', 'application/octet-stream').send(Buffer.from('zip'));
    expect(response.status).toBe(503); expect(JSON.stringify(response.body)).not.toMatch(/teacher_db_other|private\/data/);
    expect(response.body.error.message).toBe('数据包检查暂时不可用，请稍后重试。');
  });
  it('loads the real ZIP reader through the production module path', async () => {
    const authService = { validateToken: async () => ({ ok: true, value: { teacherId: 'synthetic-owner' } }) };
    const app = express(); app.use(express.json()); app.use(createPrivacyImportRouter({ authService, registryPrisma: {} } as PrivacyRouterOptions));
    const response = await request(app).post('/privacy/import/preview').set('Cookie', 'sessionToken=synthetic').set('Content-Type', 'application/octet-stream').send(Buffer.from('invalid zip'));
    expect(response.status).toBe(400);
    expect(['无法读取 ZIP 数据包', '数据包检查未通过，请确认格式、完整性及原加密密钥。']).toContain(response.body.error.message);
  });

  it.each(['unknown_encoding', 'stored-encoding', ''])('rejects unknown restore representation %s before persistence', async representation => {
    let persisted = false;
    const module = { inspectImport: vi.fn().mockResolvedValue({ digest: 'a'.repeat(64), summary: {}, entries: new Map() }), targetImportState: vi.fn().mockResolvedValue('empty'),
      restoreImport: vi.fn(async (...args: unknown[]) => {
        const options = args[4] as { authorizeRestore: (input: { sourceTeacherId: string; targetTeacherId: string; bundleDigest: string; representation: string }) => Promise<boolean> };
        await options.authorizeRestore({ sourceTeacherId: 'source', targetTeacherId: 'owner', bundleDigest: 'a'.repeat(64), representation });
        persisted = true; return {};
      }) };
    const authService = { validateToken: async () => ({ ok: true, value: { teacherId: 'owner' } }) };
    const app = express().use(express.json()).use(createPrivacyImportRouter({ authService, registryPrisma: {} } as PrivacyRouterOptions, module as never));
    const preview = await request(app).post('/privacy/import/preview').set('Cookie', 'sessionToken=owner').set('Content-Type', 'application/octet-stream').send(Buffer.from('zip'));
    const result = await request(app).post('/privacy/import/confirm').set('Cookie', 'sessionToken=owner').send({ token: preview.body.data.token, confirm: 'IMPORT' });
    expect(result.status).toBe(403); expect(persisted).toBe(false);
  });
  it('returns safe temporary failure when confirmation source authority is unavailable', async () => {
    const digest = 'b'.repeat(64);
    vi.stubEnv('TEACHER_RESTORE_BINDINGS_JSON', JSON.stringify({ version: 'teacher-restore/1', bindings: [{ sourceTeacherId: 'source', targetTeacherId: 'owner', bundleDigest: digest, active: true }] }));
    const registryPrisma = { teacherRegistry: { findUnique: vi.fn().mockRejectedValue(new Error('teacher_db_private C:/private/key')) } };
    const module = { inspectImport: vi.fn().mockResolvedValue({ digest, summary: {}, entries: new Map() }), targetImportState: vi.fn().mockResolvedValue('empty'),
      restoreImport: vi.fn(async (...args: unknown[]) => {
        const options = args[4] as { authorizeRestore: (input: { sourceTeacherId: string; targetTeacherId: string; bundleDigest: string; representation: string }) => Promise<boolean> };
        await options.authorizeRestore({ sourceTeacherId: 'source', targetTeacherId: 'owner', bundleDigest: digest, representation: 'stored_encoding' }); return {};
      }) };
    const authService = { validateToken: async () => ({ ok: true, value: { teacherId: 'owner' } }) };
    const app = express().use(express.json()).use(createPrivacyImportRouter({ authService, registryPrisma } as unknown as PrivacyRouterOptions, module as never));
    const preview = await request(app).post('/privacy/import/preview').set('Cookie', 'sessionToken=owner').set('Content-Type', 'application/octet-stream').send(Buffer.from('zip'));
    const result = await request(app).post('/privacy/import/confirm').set('Cookie', 'sessionToken=owner').send({ token: preview.body.data.token, confirm: 'IMPORT' });
    expect(result.status).toBe(503); expect(JSON.stringify(result.body)).not.toMatch(/teacher_db_private|private\/key|未写入/);
  });

});
