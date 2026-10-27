import { timingSafeEqual } from 'node:crypto';
import express, { Router, type Request, type Response } from 'express';
import type { createI2AssessmentService } from '../../features/teaching-content/i2-assessments/service.js';
import { I2Fault, MAX_BYTES } from '../../features/teaching-content/i2-assessments/types.js';
import { getTeacherId, sendTeacherError } from './api-helpers.js';

type Service = ReturnType<typeof createI2AssessmentService>;
export function sendI2Error(res: Response, failure: unknown, teacher = false) {
  const known = failure instanceof I2Fault;
  const error = known ? { code: failure.code, field: failure.field, message: failure.message }
    : { code: 'i2_unavailable', field: 'service', message: '试卷交接暂时不可用，请查询原结果。' };
  res.status(known ? failure.status : 503).json(teacher ? { ok: false, error } : { error });
}
/** Separate service credentials; mounted before general JSON/session routing. */
export function createI2TransportRouter(service: Service, serviceToken: string, python: string) {
  const router = Router();
  router.use((req, res, next) => {
    const expected = Buffer.from(`Bearer ${serviceToken}`); const actual = Buffer.from(req.get('authorization') ?? '');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      res.status(401).json({ error: { code: 'i2_unauthorized', field: 'authentication', message: '交接服务认证失败。' } }); return;
    }
    next();
  });
  router.use(express.raw({ type: 'application/json', limit: MAX_BYTES, inflate: false }));
  router.post('/receive', async (req, res) => {
    try {
      if (!Buffer.isBuffer(req.body)) throw new I2Fault('i2_invalid', 'package', '需要UTF-8 JSON交接包。', 400);
      res.json(await service.receive(req.body));
    } catch (failure) { sendI2Error(res, failure); }
  });
  router.post('/receipts/query', async (req, res) => {
    try {
      if (!Buffer.isBuffer(req.body)) throw new I2Fault('i2_invalid', 'envelope', '需要原交接身份。', 400);
      // Parsing must reject duplicate keys before looking up a receipt.
      const { strictParse } = await import('../../features/teaching-content/i2-assessments/contract.js');
      res.json(await service.query(await strictParse(req.body, python)));
    } catch (failure) { sendI2Error(res, failure); }
  });
  router.use((failure: unknown, _req: Request, res: Response, _next: express.NextFunction) => {
    const size = !!failure && typeof failure === 'object' && 'type' in failure && failure.type === 'entity.too.large';
    sendI2Error(res, new I2Fault(size ? 'i2_size' : 'i2_invalid', 'package', size ? '交接包超过256MiB。' : '交接请求正文无效。', size ? 413 : 400));
  });
  return router;
}
export function createI2TeacherRouter(service: Service | null) {
  const router = Router();
  const route = (operation: (teacherId: string, req: Request) => Promise<unknown>) => async (req: Request, res: Response) => {
    const teacher = getTeacherId(req); if (!teacher.ok) return sendTeacherError(res, teacher.error);
    if (!service) return res.status(503).json({ ok: false, error: { code: 'i2_not_configured', message: '题库交接尚未连接。' } });
    try { res.json({ ok: true, data: await operation(teacher.value, req) }); }
    catch (failure) { sendI2Error(res, failure, true); }
  };
  const base = '/teaching-content/i2/packages';
  const input = (teacherId: string, req: Request) => ({ teacherId, id: String(req.params.id), requestId: req.body?.requestId as string });
  router.get(base, route(teacherId => service!.list({ teacherId })));
  router.get(`${base}/:id`, route((teacherId, req) => service!.get({ teacherId, id: String(req.params.id) })));
  router.get(`${base}/:id/registration`, route((teacherId, req) => service!.registration({ teacherId, id: String(req.params.id) })));
  router.post(`${base}/:id/register`, route((teacherId, req) => service!.register({ ...input(teacherId, req), payloadDigest: req.body?.payloadDigest as string })));
  router.post(`${base}/:id/deactivate`, route((teacherId, req) => service!.deactivate(input(teacherId, req))));
  return router;
}
