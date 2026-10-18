import { Router } from 'express';
import type { Request, Response } from 'express';
import { getTeacherId, sendResult, sendTeacherError } from './api-helpers.js';
import type { TeachingContentService } from '../../features/teaching-content/service.js';
import type { ContentKind, ContentPayload, GrantScope } from '../../features/teaching-content/types.js';
import { object } from '../../features/teaching-content/validation.js';

export function createTeachingContentRouter(service: TeachingContentService): Router {
  const router = Router();
  function withTeacher(operation: (teacherId: string, req: Request, res: Response) => Promise<unknown>) {
    return async (req: Request, res: Response) => {
      const teacher = getTeacherId(req); if (!teacher.ok) return sendTeacherError(res, teacher.error);
      return operation(teacher.value, req, res);
    };
  }
  const body = (req: Request): Record<string, unknown> => object(req.body) ? req.body : {};
  const text = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined;
  router.get('/teaching-content/documents', withTeacher(async (teacherId, req, res) => {
    sendResult(res, await service.list({ teacherId, kind: text(req.query.kind) as ContentKind | undefined,
      studentId: text(req.query.studentId), query: text(req.query.query), ownerTeacherId: text(req.query.ownerTeacherId),
      ...(req.query.parentId !== undefined ? { parentId: text(req.query.parentId) || null } : {}), deleted: req.query.deleted === 'true',
      page: req.query.page === undefined ? undefined : Number(req.query.page), pageSize: req.query.pageSize === undefined ? undefined : Number(req.query.pageSize) }));
  }));
  router.post('/teaching-content/documents', withTeacher(async (teacherId, req, res) => {
    const a = body(req);
    // Raw originals enter only through the upload route, never this JSON endpoint.
    const payload = object(a.payload) ? { ...a.payload, originalBase64: undefined } : a.payload;
    sendResult(res, await service.create({ teacherId, requestId: a.requestId as string, kind: a.kind as ContentKind,
      payload: payload as ContentPayload, studentId: text(a.studentId), parentId: a.parentId as string | null | undefined, visibility: a.visibility as 'private' | 'shared' | undefined }), 201);
  }));
  router.get('/teaching-content/documents/:id', withTeacher(async (teacherId, req, res) => {
    sendResult(res, await service.get({ teacherId, id: req.params.id as string, ownerTeacherId: text(req.query.ownerTeacherId), version: req.query.version === undefined ? undefined : Number(req.query.version) }));
  }));
  router.put('/teaching-content/documents/:id', withTeacher(async (teacherId, req, res) => {
    const a = body(req);
    sendResult(res, await service.update({ teacherId, id: req.params.id as string, requestId: a.requestId as string, expectedVersion: a.expectedVersion as number,
      payload: a.payload as ContentPayload, parentId: a.parentId as string | null | undefined, visibility: a.visibility as 'private' | 'shared' | undefined }));
  }));
  router.get('/teaching-content/documents/:id/versions', withTeacher(async (teacherId, req, res) => {
    sendResult(res, await service.versions({ teacherId, id: req.params.id as string }));
  }));
  for (const action of ['remove', 'restore'] as const) router.post(`/teaching-content/documents/:id/${action}`, withTeacher(async (teacherId, req, res) => {
    const a = body(req);
    sendResult(res, await service[action]({ teacherId, id: req.params.id as string, requestId: a.requestId as string, expectedVersion: a.expectedVersion as number }));
  }));
  router.get('/teaching-content/context', withTeacher(async (teacherId, req, res) => {
    sendResult(res, await service.context({ teacherId, studentId: text(req.query.studentId), query: text(req.query.query), ownerTeacherId: text(req.query.ownerTeacherId) }));
  }));
  router.get('/teaching-content/analytics', withTeacher(async (teacherId, req, res) => {
    sendResult(res, await service.analytics({ teacherId, studentId: text(req.query.studentId) ?? '' }));
  }));
  router.post('/teaching-content/assessments/import', withTeacher(async (teacherId, req, res) => {
    const a = body(req);
    sendResult(res, await service.importCsv({ teacherId, studentId: a.studentId as string, examId: a.examId as string, examVersion: a.examVersion as number,
      csv: a.csv as string, requestId: a.requestId as string, title: text(a.title) }), 201);
  }));
  router.get('/teaching-content/collaboration/grants', withTeacher(async (teacherId, _req, res) => { sendResult(res, await service.grants({ teacherId })); }));
  router.post('/teaching-content/collaboration/grants', withTeacher(async (teacherId, req, res) => {
    const a = body(req); sendResult(res, await service.grant({ teacherId, collaboratorTeacherId: text(a.collaboratorTeacherId), collaboratorEmail: text(a.collaboratorEmail),
      scopes: a.scopes as GrantScope[], studentIds: a.studentIds as string[], requestId: a.requestId as string }), 201);
  }));
  router.post('/teaching-content/collaboration/grants/:id/revoke', withTeacher(async (teacherId, req, res) => {
    sendResult(res, await service.revoke({ teacherId, id: req.params.id as string, requestId: body(req).requestId as string }));
  }));
  router.get('/teaching-content/documents/:id/annotations', withTeacher(async (teacherId, req, res) => {
    sendResult(res, await service.annotations({ teacherId, targetId: req.params.id as string }));
  }));
  router.post('/teaching-content/documents/:id/annotations', withTeacher(async (teacherId, req, res) => {
    const a = body(req); sendResult(res, await service.annotate({ teacherId, targetId: req.params.id as string, markdown: a.markdown as string, requestId: a.requestId as string }), 201);
  }));
  return router;
}
