import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createI2TeacherRouter, createI2TransportRouter } from '../../../src/app/routes/i2-assessments.routes.js';
import type { createI2AssessmentService } from '../../../src/features/teaching-content/i2-assessments/service.js';
import type { AuthenticatedRequest } from '../../../src/app/middleware/require-auth.js';
import { ContentFault } from '../../../src/features/teaching-content/runtime.js';
import { internalError } from '@teacher-platform/contracts';

function fixture() {
  const methods = { receive: vi.fn().mockResolvedValue({ found: true, registrationState: 'pending' }), list: vi.fn().mockResolvedValue({ items: [] }),
    get: vi.fn(), registration: vi.fn(), register: vi.fn().mockResolvedValue({ receipt: {} }), deactivate: vi.fn() };
  return { methods, service: methods as unknown as ReturnType<typeof createI2AssessmentService> };
}
describe('I2 HTTP authentication and lossless parser boundary', () => {
  it('keeps an audit-clock ContentFault as infrastructure unknown rather than a 500 or persistent receipt', async () => {
    const { methods, service } = fixture(); methods.receive.mockRejectedValue(new ContentFault(internalError('private database clock failure')));
    const app = express().use('/i2', createI2TransportRouter(service, 'a'.repeat(32), 'unused'));
    const result = await request(app).post('/i2/receive').set('authorization', `Bearer ${'a'.repeat(32)}`).set('content-type', 'application/json').send('{}');
    expect(result.status).toBe(503); expect(result.body).toEqual({ error: { code: 'i2_unavailable', field: 'service', message: '试卷交接暂时不可用，请查询原结果。' } });
    expect(result.body.receipt).toBeUndefined(); expect(JSON.stringify(result.body)).not.toContain('private');
  });
  it('rejects service credentials before accepting or interpreting the request body', async () => {
    const { methods, service } = fixture(); const app = express().use('/i2', createI2TransportRouter(service, 'a'.repeat(32), 'unused'));
    await request(app).post('/i2/receive').set('authorization', 'Bearer wrong').set('content-type', 'application/json').send('{malformed').expect(401);
    expect(methods.receive).not.toHaveBeenCalled();
  });
  it('passes original duplicate-key bytes to the strict contract validator', async () => {
    const { methods, service } = fixture(); const app = express().use('/i2', createI2TransportRouter(service, 'a'.repeat(32), 'unused'));
    const raw = '{"payload":1,"payload":2}';
    await request(app).post('/i2/receive').set('authorization', `Bearer ${'a'.repeat(32)}`).set('content-type', 'application/json').send(raw).expect(200);
    expect(methods.receive.mock.calls[0][0]).toEqual(Buffer.from(raw));
  });
  it('uses authenticated session teacher and ignores owner spoofing in request body and headers', async () => {
    const { methods, service } = fixture(); const app = express().use(express.json()).use((req, _res, next) => { (req as AuthenticatedRequest).teacherId = 'session-teacher'; next(); }).use(createI2TeacherRouter(service));
    await request(app).post('/teaching-content/i2/packages/package-id/register').set('x-teacher-id', 'other-teacher')
      .send({ requestId: 'op', payloadDigest: 'a'.repeat(64), teacherId: 'other-teacher' }).expect(200);
    expect(methods.register).toHaveBeenCalledWith({ teacherId: 'session-teacher', id: 'package-id', requestId: 'op', payloadDigest: 'a'.repeat(64) });
  });
  it('does not expose teacher content without session identity, even with a service token', async () => {
    const { methods, service } = fixture(); const app = express().use(createI2TeacherRouter(service));
    await request(app).get('/teaching-content/i2/packages').set('authorization', `Bearer ${'a'.repeat(32)}`).expect(400);
    expect(methods.list).not.toHaveBeenCalled();
  });
});
