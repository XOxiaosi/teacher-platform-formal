import type { Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createStudentRecordsService,
  createStudentSourceRecordService,
} from '../../../src/features/student-records/index.js';
import { createAssessmentService } from '../../../src/features/assessments/index.js';
import { createStudentTimelineService } from '../../../src/features/student-timeline/index.js';
import { createCommunicationService } from '../../../src/features/student-communications/index.js';
import { redactCommunicationCreateReceipts } from '../../../src/features/student-communications/communication-receipts.js';
import { redactCaptureSources } from '../../../src/features/capture/capture-record-redaction.js';
import { createStudentRecordsRouter } from '../../../src/app/routes/student-records.routes.js';

const TEACHER_ID = 'route-record-deletion-teacher';
const prisma = new PrismaClient();
const dependencies = {
  records: createStudentRecordsService({ getClient: async () => prisma,
    deletionCallbacks: { redactCommunicationCreateReceipts, redactCaptureSources } }),
  sources: createStudentSourceRecordService(prisma),
  assessments: createAssessmentService(prisma),
  timeline: createStudentTimelineService(prisma),
  communications: createCommunicationService(prisma),
};
const router = createStudentRecordsRouter(dependencies);

async function createStudent(): Promise<string> {
  const student = await prisma.student.create({
    data: { teacherId: TEACHER_ID, name: '合成删除路由学生', grade: '高三' },
  });
  return student.id;
}

async function cleanup() {
  const teacherId = { in: [TEACHER_ID] };
  await prisma.changeLog.deleteMany({ where: { teacherId } });
  await prisma.studentRecordDeletionReceipt.deleteMany({ where: { teacherId } });
  await prisma.assessmentDetail.deleteMany({ where: { teacherId } });
  await prisma.communicationDetail.deleteMany({ where: { teacherId } });
  await prisma.studentRecord.deleteMany({ where: { teacherId } });
  await prisma.studentSourceRecord.deleteMany({ where: { teacherId } });
  await prisma.student.deleteMany({ where: { teacherId } });
}

beforeEach(cleanup);
afterAll(async () => {
  await cleanup();
  await prisma.$disconnect();
});

interface RouteLayer {
  route?: {
    path: string;
    methods: Record<string, boolean>;
    stack: Array<{ handle: (req: Request, res: Response) => Promise<void> }>;
  };
}

async function invoke(options: {
  method: 'delete';
  path: string;
  params: Record<string, string>;
  body: unknown;
  teacherId: string;
}) {
  const layer = (router.stack as RouteLayer[]).find(
    (candidate) => candidate.route?.path === options.path && candidate.route.methods[options.method],
  );
  if (!layer?.route) throw new Error(`route not registered: DELETE ${options.path}`);

  let statusCode = 200;
  let responseBody: unknown;
  const req = {
    params: options.params,
    query: {},
    body: options.body,
    teacherId: options.teacherId,
  } as unknown as Request;
  const res = {
    status(code: number) { statusCode = code; return this; },
    json(value: unknown) { responseBody = value; return this; },
  } as Response;
  await layer.route.stack[0].handle(req, res);
  return { statusCode, responseBody };
}

describe('student-record deletion route', () => {
  it('要求当前版本和幂等编号并回读墓碑回执', async () => {
    const studentId = await createStudent();
    const created = await dependencies.records.createRecord({
      teacherId: TEACHER_ID, studentId, category: 'general_note', summary: '待删除记录',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const deleted = await invoke({
      method: 'delete',
      path: '/students/:studentId/records/:recordId',
      params: { studentId, recordId: created.value.id },
      teacherId: TEACHER_ID,
      body: { expectedUpdatedAt: created.value.updatedAt.toISOString(), idempotencyKey: 'route-delete-0001' },
    });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.responseBody).toMatchObject({ ok: true, data: {
      recordId: created.value.id, studentId, redactedRecordIds: [created.value.id], replayed: false,
    } });

    const list = await dependencies.records.listRecordsByStudent({ teacherId: TEACHER_ID, studentId });
    expect(list.ok && list.value.total).toBe(0);
  });
});
