import { PrismaClient } from '@prisma/client';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createCaptureService } from '../../../src/features/capture/index.js';
import { redactCaptureSources } from '../../../src/features/capture/capture-record-redaction.js';
import { redactCommunicationCreateReceipts } from '../../../src/features/student-communications/communication-receipts.js';
import { createStudentRecordsService } from '../../../src/features/student-records/index.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';

const prisma = new PrismaClient();
const cipher = createFieldCipher(loadEncryptionKey().key);
const REDACTION_TEACHER_ID = 'capture-record-redaction-teacher';

beforeEach(cleanup);
afterAll(async () => {
  await cleanup();
  await prisma.$disconnect();
});

describe('capture record redaction', () => {
  it('删除单候选正式记录时擦除原文与候选，并拒绝旧确认编号重放', async () => {
    const student = await prisma.student.create({ data: { teacherId: REDACTION_TEACHER_ID, name: '墓碑候选学生', grade: '初一' } });
    const captures = createCaptureService({ prisma, cipher });
    const created = await captures.createText({
      teacherId: REDACTION_TEACHER_ID, clientRequestId: 'capture-tombstone-0001', text: '正式记录删除后候选原件不可见',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const candidate = created.value.capture.candidate;
    const confirmation = {
      teacherId: REDACTION_TEACHER_ID, eventId: created.value.capture.id, clientRequestId: 'confirm-tombstone-0001',
      studentId: student.id, candidateId: candidate.id, version: candidate.version,
    };
    const confirmed = await captures.confirmRecord(confirmation);
    expect(confirmed.ok).toBe(true);
    if (!confirmed.ok) return;
    const stored = await prisma.studentRecord.findUniqueOrThrow({ where: { id: confirmed.value.recordId } });

    const deleted = await createStudentRecordsService({ getClient: async () => prisma, cipher,
      deletionCallbacks: { redactCaptureSources, redactCommunicationCreateReceipts } }).deleteRecord({
      teacherId: REDACTION_TEACHER_ID, studentId: student.id, recordId: stored.id,
      expectedUpdatedAt: stored.updatedAtTs.toISOString(), idempotencyKey: 'delete-capture-record-0001',
    });
    expect(deleted.ok, deleted.ok ? '' : deleted.error.message).toBe(true);
    expect(await captures.confirmRecord(confirmation)).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await captures.get({ teacherId: REDACTION_TEACHER_ID, eventId: created.value.capture.id })).toMatchObject({
      ok: false, error: { code: 'NOT_FOUND' },
    });
    expect(await captures.list({ teacherId: REDACTION_TEACHER_ID })).toMatchObject({ ok: true, value: { items: [] } });
    expect(await prisma.captureEvent.findUniqueOrThrow({ where: { id: created.value.capture.id } })).toMatchObject({
      rawText: null, redactedAtTs: expect.any(Date),
    });
    expect(await prisma.captureCandidate.findUniqueOrThrow({ where: { id: candidate.id } })).toMatchObject({
      payload: null, originalPayload: null, redactedAtTs: expect.any(Date), confirmedRecordId: null,
    });
    expect(await prisma.studentSourceRecord.findUniqueOrThrow({ where: { id: stored.sourceRecordId! } })).toMatchObject({
      rawText: null, contentHash: null, captureStatus: 'deleted',
    });
  });

  it('多候选材料删除一条正式记录时隐藏对应候选并擦除原始材料文本', async () => {
    const student = await prisma.student.create({ data: { teacherId: REDACTION_TEACHER_ID, name: '多候选学生', grade: '初一' } });
    const captures = createCaptureService({ prisma, cipher });
    const created = await captures.createText({
      teacherId: REDACTION_TEACHER_ID, clientRequestId: 'capture-multi-tombstone-01', text: '原始材料含两项学生事实',
      candidates: [{ text: '将删除的候选原话' }, { text: '应继续保留的独立候选' }],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const [deletedCandidate, retainedCandidate] = created.value.capture.candidates;
    const confirmed = await captures.confirmRecord({ teacherId: REDACTION_TEACHER_ID, eventId: created.value.capture.id,
      clientRequestId: 'confirm-multi-delete-01', studentId: student.id, candidateId: deletedCandidate.id, version: deletedCandidate.version });
    expect(confirmed.ok).toBe(true);
    if (!confirmed.ok) return;
    const record = await prisma.studentRecord.findUniqueOrThrow({ where: { id: confirmed.value.recordId } });

    const deleted = await createStudentRecordsService({ getClient: async () => prisma, cipher,
      deletionCallbacks: { redactCaptureSources, redactCommunicationCreateReceipts } }).deleteRecord({ teacherId: REDACTION_TEACHER_ID,
      studentId: student.id, recordId: record.id, expectedUpdatedAt: record.updatedAtTs.toISOString(), idempotencyKey: 'delete-capture-multi-01' });
    expect(deleted.ok, deleted.ok ? '' : deleted.error.message).toBe(true);

    const current = await captures.get({ teacherId: REDACTION_TEACHER_ID, eventId: created.value.capture.id });
    expect(current).toMatchObject({ ok: true, value: { rawText: '', candidates: [{ id: retainedCandidate.id, payload: { text: '应继续保留的独立候选' } }] } });
    expect(JSON.stringify(current)).not.toContain('将删除的候选原话');
    expect(JSON.stringify(current)).not.toContain('原始材料含两项学生事实');
    expect(await prisma.captureCandidate.findUniqueOrThrow({ where: { id: deletedCandidate.id } })).toMatchObject({
      payload: null, originalPayload: null, redactedAtTs: expect.any(Date), confirmedRecordId: null,
    });
    expect(await prisma.captureCandidate.findUniqueOrThrow({ where: { id: retainedCandidate.id } })).toMatchObject({
      redactedAtTs: null,
    });
    expect(await prisma.captureEvent.findUniqueOrThrow({ where: { id: created.value.capture.id } })).toMatchObject({
      rawText: null, redactedAtTs: null,
    });
  });
});

async function cleanup() {
  const teacherId = REDACTION_TEACHER_ID;
  await prisma.changeLog.deleteMany({ where: { teacherId } });
  await prisma.studentRecordDeletionReceipt.deleteMany({ where: { teacherId } });
  await prisma.assessmentDetail.deleteMany({ where: { teacherId } });
  await prisma.communicationDetail.deleteMany({ where: { teacherId } });
  await prisma.studentRecord.deleteMany({ where: { teacherId } });
  await prisma.studentSourceRecord.deleteMany({ where: { teacherId } });
  await prisma.student.deleteMany({ where: { teacherId } });
  await prisma.captureDeletionReceipt.deleteMany({ where: { teacherId } });
  await prisma.captureCandidate.deleteMany({ where: { teacherId } });
  await prisma.captureTask.deleteMany({ where: { teacherId } });
  await prisma.captureEvent.deleteMany({ where: { teacherId } });
}
