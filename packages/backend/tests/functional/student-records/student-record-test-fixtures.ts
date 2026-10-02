import { PrismaClient } from '@prisma/client';
import { err, internalError } from '@teacher-platform/contracts';
import { createStudentRecordsService } from '../../../src/features/student-records/student-record-service.js';
import { redactCaptureSources } from '../../../src/features/capture/capture-record-redaction.js';
import { redactCommunicationCreateReceipts } from '../../../src/features/student-communications/communication-receipts.js';
import type { ChangelogFactory } from '../../../src/shared/changelog/index.js';

export const prisma = new PrismaClient();
export const deletionCallbacks = { redactCaptureSources, redactCommunicationCreateReceipts };
export const service = createStudentRecordsService({ getClient: async () => prisma, deletionCallbacks });
export const TEACHER_ID = 'test-teacher-rec-records';
export const OTHER_TEACHER_ID = 'other-teacher-rec-records';
export const REVISION_TEACHER_ID = 'test-teacher-rec-revisions';
export const READ_TEACHER_ID = 'test-teacher-rec-reads';
export const READ_OTHER_TEACHER_ID = 'other-teacher-rec-reads';
export const AUDIT_FAILURE_PUBLIC_MESSAGE = '审计日志写入失败';

export const failingChangelogFactory: ChangelogFactory = () => ({
  async recordChange() {
    return err(internalError('sensitive database failure'));
  },
});

export async function createStudent(teacherId: string, name: string): Promise<string> {
  const student = await prisma.student.create({
    data: { teacherId, name, grade: '高三' },
  });
  return student.id;
}

export async function createSource(
  teacherId: string,
  studentId?: string,
  sourceEntityType?: string,
  sourceEntityId?: string,
) {
  const now = new Date();
  return prisma.studentSourceRecord.create({
    data: {
      teacherId,
      studentId: studentId ?? null,
      sourceType: 'manual',
      sourceEntityType: sourceEntityType ?? null,
      sourceEntityId: sourceEntityId ?? null,
      occurredAtTs: now,
      rawText: '证据文本',
      contentHash: 'hash',
      captureStatus: studentId ? 'captured' : 'unresolved',
      createdAtTs: now,
      updatedAtTs: now,
    },
  });
}

export async function cleanupStudentRecordTests(teacherIds: readonly string[] = [TEACHER_ID, OTHER_TEACHER_ID]) {
  const ownedByTests = { teacherId: { in: [...teacherIds] } };
  await prisma.studentRecordDeletionReceipt.deleteMany({ where: ownedByTests });
  await prisma.communicationDetail.deleteMany({ where: ownedByTests });
  await prisma.assessmentDetail.deleteMany({ where: ownedByTests });
  await prisma.studentRecord.deleteMany({ where: ownedByTests });
  await prisma.studentSourceRecord.deleteMany({ where: ownedByTests });
  await prisma.student.deleteMany({ where: ownedByTests });
  await prisma.changeLog.deleteMany({ where: ownedByTests });
}
