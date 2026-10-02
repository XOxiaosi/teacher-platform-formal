import { Router } from 'express';
import { internalError } from '@teacher-platform/contracts';
import type { FeedbackLifecycle } from '../use-cases/feedback-lifecycle.js';
import { getTeacherId, sendResult, sendTeacherError } from './api-helpers.js';

export function createFeedbackLifecycleRouter(service: FeedbackLifecycle): Router {
  const router = Router();
  router.post('/feedback/:feedbackId/status', async (req, res) => {
    const teacher = getTeacherId(req);
    if (!teacher.ok) return sendTeacherError(res, teacher.error);
    try { return sendResult(res, await service.changeStatus(teacher.value, req.params.feedbackId, req.body)); }
    catch { return sendTeacherError(res, internalError('反馈状态未更新')); }
  });
  router.get('/feedback/:feedbackId/history', async (req, res) => {
    const teacher = getTeacherId(req);
    if (!teacher.ok) return sendTeacherError(res, teacher.error);
    try { return sendResult(res, await service.history(teacher.value, req.params.feedbackId, req.query.page === undefined ? 1 : Number(req.query.page))); }
    catch { return sendTeacherError(res, internalError('反馈历史读取失败')); }
  });
  return router;
}
