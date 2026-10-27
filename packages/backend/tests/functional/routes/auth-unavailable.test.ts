import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createRequireAuth } from '../../../src/shared/http-auth/index.js';

describe('session database failure recovery', () => {
  it('keeps typed internal authentication failures temporary instead of logging out or falling back', async () => {
    const auth = { validateToken: vi.fn().mockResolvedValue({ ok: false as const, error: { code: 'INTERNAL_ERROR' as const, message: 'private clock database failure' } }) };
    const app = express().use(createRequireAuth(auth)).get('/receipt', (_req, res) => res.json({ found: true }));
    const response = await request(app).get('/receipt').set('Cookie', 'sessionToken=original').set('x-teacher-id', 'spoofed-owner');
    expect(response.status).toBe(503); expect(JSON.stringify(response.body)).not.toContain('private'); expect(response.headers['set-cookie']).toBeUndefined();
  });
  it('returns a safe temporary error without expiring the session or using a teacher header fallback', async () => {
    const auth = { validateToken: vi.fn().mockRejectedValueOnce(new Error('Prisma private connection teacher_db_other')).mockResolvedValue({ ok: true, value: { teacherId: 'session-owner' } }) };
    const app = express().use(createRequireAuth(auth)).get('/receipt', (_req, res) => res.json({ found: true }));
    const failed = await request(app).get('/receipt').set('Cookie', 'sessionToken=original').set('x-teacher-id', 'spoofed-owner');
    expect(failed.status).toBe(503); expect(failed.type).toBe('application/json');
    expect(failed.body.error.message).toBe('登录状态暂时无法核验，请稍后重试。');
    expect(JSON.stringify(failed.body)).not.toMatch(/Prisma|teacher_db_other|private/); expect(failed.headers['set-cookie']).toBeUndefined();
    const recovered = await request(app).get('/receipt').set('Cookie', 'sessionToken=original');
    expect(recovered.status).toBe(200); expect(recovered.body).toEqual({ found: true }); expect(auth.validateToken).toHaveBeenNthCalledWith(2, 'original');
  });
});
