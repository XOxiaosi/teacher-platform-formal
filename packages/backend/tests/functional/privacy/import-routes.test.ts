import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createPrivacyImportRouter } from '../../../src/app/routes/privacy-import.routes.js';
import type { PrivacyRouterOptions } from '../../../src/app/routes/privacy.routes.js';

describe('privacy import confirmation boundaries', () => {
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
    expect(restoreImport).toHaveBeenCalledWith({}, 'owner-a', expect.objectContaining({ digest: 'synthetic' }));
  });
  it('loads the real ZIP reader through the production module path', async () => {
    const authService = { validateToken: async () => ({ ok: true, value: { teacherId: 'synthetic-owner' } }) };
    const app = express(); app.use(express.json()); app.use(createPrivacyImportRouter({ authService, registryPrisma: {} } as PrivacyRouterOptions));
    const response = await request(app).post('/privacy/import/preview').set('Cookie', 'sessionToken=synthetic').set('Content-Type', 'application/octet-stream').send(Buffer.from('invalid zip'));
    expect(response.status).toBe(400);
    expect(response.body.error.message).toBe('无法读取 ZIP 数据包');
  });

});
