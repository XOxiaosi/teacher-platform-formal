import { Router } from 'express';
import { validationError } from '@teacher-platform/contracts';
import { COMMUNICATION_CHANNELS, COMMUNICATION_DIRECTIONS, type CommunicationService, type CreateCommunicationRecordInput } from '../../features/student-communications/types.js';
import { getTeacherId, sendResult, sendTeacherError } from './api-helpers.js';
import { parseRfc3339Instant } from '../../features/feedback/rfc3339-instant.js';

const arrays = ['parentConcerns', 'teacherResponses', 'agreements', 'followUps'] as const;
const fields = new Set(['clientRequestId', 'summary', 'occurredAt', 'direction', 'channel', 'visibility', 'relatedRecordId', 'nextContactAt', ...arrays]);
const validDate = (value: unknown): value is string => parseRfc3339Instant(value) !== undefined;

/** Manual communication records are actual events, separate from unsent feedback drafts. */
export function registerCommunicationRecordRoutes(router: Router, service: CommunicationService) {
  router.get('/students/:studentId/communications', async (req, res) => {
    const teacher = getTeacherId(req); if (!teacher.ok) return sendTeacherError(res, teacher.error);
    const page = req.query.page === undefined ? 1 : Number(req.query.page);
    sendResult(res, await service.listRecords({ teacherId: teacher.value, studentId: req.params.studentId, page }));
  });
  router.post('/students/:studentId/communications', async (req, res) => {
    const teacher = getTeacherId(req); if (!teacher.ok) return sendTeacherError(res, teacher.error);
    const body = req.body as Record<string, unknown>;
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !fields.has(key))
      || typeof body.clientRequestId !== 'string' || !body.clientRequestId.trim() || body.clientRequestId.length > 128
      || typeof body.summary !== 'string' || !body.summary.trim() || body.summary.length > 16000
      || !validDate(body.occurredAt) || !COMMUNICATION_DIRECTIONS.includes(body.direction as never)
      || !COMMUNICATION_CHANNELS.includes(body.channel as never)
      || !['internal_only', 'parent_shareable', 'needs_review'].includes(body.visibility as string)
      || (body.relatedRecordId !== undefined && (typeof body.relatedRecordId !== 'string' || !body.relatedRecordId.trim()))
      || (body.nextContactAt !== undefined && !validDate(body.nextContactAt))
      || arrays.some(key => body[key] !== undefined && (!Array.isArray(body[key]) || body[key].length > 100 || body[key].some(item => typeof item !== 'string' || !item.trim() || item.length > 4000)))) {
      return sendTeacherError(res, validationError('请核对沟通时间、渠道、方向、分享范围和内容'));
    }
    const input: CreateCommunicationRecordInput = {
      teacherId: teacher.value, studentId: req.params.studentId, clientRequestId: body.clientRequestId,
      summary: body.summary, occurredAt: new Date(body.occurredAt), direction: body.direction as CreateCommunicationRecordInput['direction'],
      channel: body.channel as CreateCommunicationRecordInput['channel'], visibility: body.visibility as string, reviewStatus: 'confirmed',
      ...(body.relatedRecordId !== undefined && { relatedRecordId: body.relatedRecordId as string }),
      ...(body.nextContactAt !== undefined && { nextContactAtTs: new Date(body.nextContactAt as string) }),
    };
    for (const key of arrays) if (body[key] !== undefined) input[key] = body[key] as string[];
    sendResult(res, await service.createCommunicationRecord(input), 201);
  });
  router.patch('/students/:studentId/communications/:recordId/follow-up', async (req, res) => {
    const teacher = getTeacherId(req); if (!teacher.ok) return sendTeacherError(res, teacher.error);
    const body = req.body as Record<string, unknown>;
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['expectedUpdatedAt', 'followUps', 'nextContactAt'].includes(key))
      || !validDate(body.expectedUpdatedAt) || !Array.isArray(body.followUps) || body.followUps.length > 100
      || body.followUps.some(item => typeof item !== 'string' || !item.trim() || item.length > 4000)
      || (body.nextContactAt !== null && !validDate(body.nextContactAt))) {
      return sendTeacherError(res, validationError('请核对待跟进事项和下次联系时间'));
    }
    sendResult(res, await service.updateDetail({ teacherId: teacher.value, studentId: req.params.studentId,
      recordId: req.params.recordId, expectedUpdatedAt: new Date(body.expectedUpdatedAt),
      patch: { followUps: body.followUps as string[], nextContactAtTs: body.nextContactAt === null ? null : new Date(body.nextContactAt) } }));
  });
}
