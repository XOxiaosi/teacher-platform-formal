import { Router } from 'express';
import { err, validationError } from '@teacher-platform/contracts';
import type { createTeacherPreferencesService } from '../../features/teacher-preferences/teacher-preferences-service.js';
import { getTeacherId, sendResult, sendTeacherError } from './api-helpers.js';

/** Mounted behind the same authenticated teacher/database boundary as the workspace. */
export function createTeacherPreferencesRouter(service: ReturnType<typeof createTeacherPreferencesService>): Router {
  const router = Router();
  router.get('/teaching-preferences', async (req, res) => {
    const teacher = getTeacherId(req); if (!teacher.ok) return sendTeacherError(res, teacher.error);
    sendResult(res, await service.get(teacher.value));
  });
  router.put('/teaching-preferences', async (req, res) => {
    const teacher = getTeacherId(req); if (!teacher.ok) return sendTeacherError(res, teacher.error);
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['background', 'expression', 'expectedRevision'].includes(key))) {
      sendResult(res, err(validationError('教学偏好字段不合法'))); return;
    }
    sendResult(res, await service.save(teacher.value, body));
  });
  return router;
}
