import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import { vi } from 'vitest';
import { createStudentRecordsService } from '../../../src/features/student-records/student-record-service.js';
import { createFeedbackDraftTaskService } from '../../../src/features/feedback/feedback-draft-task-service.js';
import { createCommunicationService } from '../../../src/features/student-communications/communication-service.js';
import { createFieldCipherFromEnv, decryptFieldValue, decryptJsonFieldValue, encryptFieldValue, encryptJsonFieldValue } from '../../../src/shared/field-encryption/index.js';
import {
  cleanupStudentRecordTests,
  createStudent,
  deletionCallbacks,
  failingChangelogFactory,
  prisma,
  service,
} from './student-record-test-fixtures.js';

const DELETE_TEACHER_ID = 'test-teacher-rec-delete';
const DELETE_OTHER_TEACHER_ID = 'other-teacher-rec-delete';
const cipher = createFieldCipherFromEnv();

function serializationFailure() {
  return new Prisma.PrismaClientKnownRequestError('serialization failure', {
    code: 'P2034',
    clientVersion: '6.19.3',
  });
}

function prismaWithSerializationFailures(
  failedAttempts: number,
  afterFailedAttempt?: (attempt: number) => Promise<void>,
  failBeforeTransaction = false,
) {
  let attempts = 0;
  const isolationLevels: unknown[] = [];
  const client = new Proxy(prisma, {
    get(target, property) {
      if (property !== '$transaction') return Reflect.get(target, property, target);
      return async (
        work: (tx: Prisma.TransactionClient) => Promise<unknown>,
        options?: { isolationLevel?: Prisma.TransactionIsolationLevel; maxWait?: number; timeout?: number },
      ) => {
        attempts += 1;
        isolationLevels.push(options?.isolationLevel);
        try {
          if (failBeforeTransaction && attempts <= failedAttempts) throw serializationFailure();
          return await target.$transaction(async (tx) => {
            const result = await work(tx);
            if (!failBeforeTransaction && attempts <= failedAttempts) throw serializationFailure();
            return result;
          }, options);
        } catch (cause) {
          if (cause instanceof Prisma.PrismaClientKnownRequestError && cause.code === 'P2034') {
            await afterFailedAttempt?.(attempts);
          }
          throw cause;
        }
      };
    },
  }) as typeof prisma;
  return { client, attempts: () => attempts, isolationLevels };
}

async function cleanupDeleteTests() {
  const tenantIds = [DELETE_TEACHER_ID, DELETE_OTHER_TEACHER_ID];
  const teacherId = { in: tenantIds };
  await prisma.webMutationReceipt.deleteMany({ where: { teacherId } });
  await prisma.feedbackDraftAttempt.deleteMany({ where: { teacherId } });
  await prisma.feedbackDraftTask.deleteMany({ where: { teacherId } });
  const feedbacks = await prisma.parentFeedback.findMany({ where: { teacherId }, select: { id: true } });
  const feedbackIds = feedbacks.map((feedback) => feedback.id);
  const snapshots = await prisma.feedbackContextSnapshot.findMany({ where: { feedbackId: { in: feedbackIds } }, select: { id: true } });
  const snapshotIds = snapshots.map((snapshot) => snapshot.id);
  await prisma.feedbackEvidence.deleteMany({ where: { snapshotId: { in: snapshotIds } } });
  await prisma.feedbackContextSnapshot.deleteMany({ where: { id: { in: snapshotIds } } });
  await prisma.parentFeedback.deleteMany({ where: { teacherId } });
  await cleanupStudentRecordTests(tenantIds);
}

beforeEach(cleanupDeleteTests);
afterEach(cleanupDeleteTests);

describe('studentRecordsService.deleteRecord', () => {
  it('首次 P2034 后重开完整 Serializable 事务并再次执行原子擦除回调', async () => {
    const studentId = await createStudent(DELETE_TEACHER_ID, '合成学生');
    const communication = createCommunicationService({ getClient: async () => prisma, cipher });
    const created = await communication.createCommunicationRecord({
      teacherId: DELETE_TEACHER_ID, studentId, clientRequestId: 'delete-retry-success-01',
      summary: '重试后仍应擦除的沟通内容', direction: 'inbound', parentConcerns: ['重试证据'],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const retryClient = prismaWithSerializationFailures(1, undefined, true);
    const redactCapture = vi.fn(deletionCallbacks.redactCaptureSources);
    const redactReceipts = vi.fn(deletionCallbacks.redactCommunicationCreateReceipts);
    const retryingService = createStudentRecordsService({ getClient: async () => retryClient.client, cipher,
      deletionCallbacks: { redactCaptureSources: redactCapture, redactCommunicationCreateReceipts: redactReceipts } });
    const deleted = await retryingService.deleteRecord({ teacherId: DELETE_TEACHER_ID, studentId,
      recordId: created.value.record.id, expectedUpdatedAt: created.value.record.updatedAt.toISOString(),
      idempotencyKey: 'delete-retry-success-01' });

    expect(deleted).toMatchObject({ ok: true, value: { replayed: false } });
    expect(retryClient.attempts()).toBeGreaterThanOrEqual(2);
    expect(retryClient.attempts()).toBeLessThanOrEqual(4);
    expect(retryClient.isolationLevels).toEqual(Array(retryClient.attempts()).fill(Prisma.TransactionIsolationLevel.Serializable));
    expect(redactCapture).toHaveBeenCalled();
    expect(redactReceipts).toHaveBeenCalled();
    const receipt = await prisma.webMutationReceipt.findUniqueOrThrow({
      where: { teacherId_clientRequestId: { teacherId: DELETE_TEACHER_ID, clientRequestId: 'delete-retry-success-01' } },
    });
    expect(decryptJsonFieldValue(cipher, receipt.ciphertext)).toEqual({
      __receipt: { operation: 'communication-create', targetRecordId: created.value.record.id, redacted: true },
    });
  });

  it('Serializable P2034 重试耗尽时回滚正式记录、详情、审计与擦除回执', async () => {
    const studentId = await createStudent(DELETE_TEACHER_ID, '合成学生');
    const communication = createCommunicationService({ getClient: async () => prisma, cipher });
    const created = await communication.createCommunicationRecord({
      teacherId: DELETE_TEACHER_ID, studentId, clientRequestId: 'delete-retry-exhaust-01',
      summary: '冲突耗尽后必须保留的沟通内容', direction: 'inbound', parentConcerns: ['回滚证据'],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const receiptBefore = await prisma.webMutationReceipt.findUniqueOrThrow({
      where: { teacherId_clientRequestId: { teacherId: DELETE_TEACHER_ID, clientRequestId: 'delete-retry-exhaust-01' } },
    });
    const auditCountBefore = await prisma.changeLog.count({ where: { teacherId: DELETE_TEACHER_ID } });

    const retryClient = prismaWithSerializationFailures(4);
    const redactCapture = vi.fn(deletionCallbacks.redactCaptureSources);
    const redactReceipts = vi.fn(deletionCallbacks.redactCommunicationCreateReceipts);
    const retryingService = createStudentRecordsService({ getClient: async () => retryClient.client, cipher,
      deletionCallbacks: { redactCaptureSources: redactCapture, redactCommunicationCreateReceipts: redactReceipts } });
    const deleted = await retryingService.deleteRecord({ teacherId: DELETE_TEACHER_ID, studentId,
      recordId: created.value.record.id, expectedUpdatedAt: created.value.record.updatedAt.toISOString(),
      idempotencyKey: 'delete-retry-exhaust-01' });

    expect(deleted).toMatchObject({ ok: false, error: { code: 'INTERNAL_ERROR' } });
    expect(retryClient.attempts()).toBe(4);
    expect(retryClient.isolationLevels).toEqual(Array(4).fill(Prisma.TransactionIsolationLevel.Serializable));
    expect(redactCapture).toHaveBeenCalledTimes(4);
    expect(redactReceipts).toHaveBeenCalledTimes(4);
    expect(await prisma.studentRecord.findUniqueOrThrow({ where: { id: created.value.record.id } })).toMatchObject({ redactedAtTs: null });
    expect(await prisma.communicationDetail.findUnique({ where: { studentRecordId: created.value.record.id } })).not.toBeNull();
    expect(await prisma.studentRecordDeletionReceipt.count({ where: { teacherId: DELETE_TEACHER_ID } })).toBe(0);
    expect(await prisma.changeLog.count({ where: { teacherId: DELETE_TEACHER_ID } })).toBe(auditCountBefore);
    const receiptAfter = await prisma.webMutationReceipt.findUniqueOrThrow({ where: { id: receiptBefore.id } });
    expect(receiptAfter.ciphertext).toBe(receiptBefore.ciphertext);
  });

  it('在重试间隔遇到正式记录版本变化时返回版本冲突', async () => {
    const studentId = await createStudent(DELETE_TEACHER_ID, '合成学生');
    const created = await service.createRecord({ teacherId: DELETE_TEACHER_ID, studentId,
      category: 'general_note', summary: '删除前版本' });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const updatedAtTs = new Date(created.value.updatedAt.getTime() + 1000);
    const retryClient = prismaWithSerializationFailures(1, async () => {
      await prisma.studentRecord.update({ where: { id: created.value.id },
        data: { summary: encryptFieldValue(cipher, '并发修订后的版本'), updatedAtTs } });
    });
    const redactCapture = vi.fn(deletionCallbacks.redactCaptureSources);
    const retryingService = createStudentRecordsService({ getClient: async () => retryClient.client, cipher,
      deletionCallbacks: { ...deletionCallbacks, redactCaptureSources: redactCapture } });
    const deleted = await retryingService.deleteRecord({ teacherId: DELETE_TEACHER_ID, studentId,
      recordId: created.value.id, expectedUpdatedAt: created.value.updatedAt.toISOString(),
      idempotencyKey: 'delete-retry-version-conflict-01' });

    expect(deleted).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
    expect(retryClient.attempts()).toBe(2);
    expect(redactCapture).toHaveBeenCalledTimes(1);
    expect(await prisma.studentRecord.findUniqueOrThrow({ where: { id: created.value.id } })).toMatchObject({
      redactedAtTs: null, updatedAtTs,
    });
    expect(await prisma.studentRecordDeletionReceipt.count({ where: { teacherId: DELETE_TEACHER_ID } })).toBe(0);
  });

  it('擦除回调普通错误不重试并使整笔删除回滚', async () => {
    const studentId = await createStudent(DELETE_TEACHER_ID, '合成学生');
    const created = await service.createRecord({ teacherId: DELETE_TEACHER_ID, studentId,
      category: 'general_note', summary: '回调失败时保留的记录' });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const retryClient = prismaWithSerializationFailures(0);
    const redactCapture = vi.fn(deletionCallbacks.redactCaptureSources);
    const redactReceipts = vi.fn(deletionCallbacks.redactCommunicationCreateReceipts);
    redactCapture.mockRejectedValue(new Error('synthetic redaction callback failure'));
    const failingService = createStudentRecordsService({ getClient: async () => retryClient.client, cipher,
      deletionCallbacks: { redactCaptureSources: redactCapture, redactCommunicationCreateReceipts: redactReceipts } });

    const deleted = await failingService.deleteRecord({ teacherId: DELETE_TEACHER_ID, studentId,
      recordId: created.value.id, expectedUpdatedAt: created.value.updatedAt.toISOString(),
      idempotencyKey: 'delete-callback-failure-01' });

    expect(deleted).toMatchObject({ ok: false, error: { code: 'INTERNAL_ERROR' } });
    expect(retryClient.attempts()).toBe(1);
    expect(redactCapture).toHaveBeenCalledTimes(1);
    expect(redactReceipts).not.toHaveBeenCalled();
    expect(await prisma.studentRecord.findUniqueOrThrow({ where: { id: created.value.id } })).toMatchObject({ redactedAtTs: null });
    expect(await prisma.studentRecordDeletionReceipt.count({ where: { teacherId: DELETE_TEACHER_ID } })).toBe(0);
  });

  it('redacts only matching communication-create receipts and keeps ordinary pre-delete replay idempotent', async () => {
    const studentId = await createStudent(DELETE_TEACHER_ID, '合成学生');
    const communication = createCommunicationService({ getClient: async () => prisma, cipher });
    const input = {
      teacherId: DELETE_TEACHER_ID, studentId, clientRequestId: 'communication-delete-replay-01',
      summary: '删除后不可重放的家长沟通摘要', direction: 'inbound' as const,
      parentConcerns: ['删除后不可重放的家长诉求'],
    };
    const first = await communication.createCommunicationRecord(input);
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const beforeDeleteReplay = await communication.createCommunicationRecord(input);
    expect(beforeDeleteReplay).toMatchObject({ ok: true, value: { record: { id: first.value.record.id } } });
    expect(await prisma.studentRecord.count({ where: { teacherId: DELETE_TEACHER_ID, category: 'parent_communication' } })).toBe(1);
    const legacyReceipt = await prisma.webMutationReceipt.create({ data: {
      teacherId: DELETE_TEACHER_ID, clientRequestId: 'communication-delete-legacy-01', fingerprint: 'legacy-fingerprint',
      ciphertext: encryptFieldValue(cipher, JSON.stringify({ record: first.value.record, detail: first.value.detail })),
    } });
    const otherOperationReceipt = await prisma.webMutationReceipt.create({ data: {
      teacherId: DELETE_TEACHER_ID, clientRequestId: 'feedback-status-history-01', fingerprint: 'status-fingerprint',
      ciphertext: encryptFieldValue(cipher, JSON.stringify({ operation: 'feedback-status', feedbackId: 'historical-feedback', status: 'sent' })),
    } });

    const unrelatedInput = { ...input, clientRequestId: 'communication-delete-unrelated-01', summary: '保留的另一条沟通' };
    const unrelated = await communication.createCommunicationRecord(unrelatedInput);
    expect(unrelated.ok).toBe(true);
    if (!unrelated.ok) return;

    const deleted = await service.deleteRecord({ teacherId: DELETE_TEACHER_ID, studentId,
      recordId: first.value.record.id, expectedUpdatedAt: first.value.record.updatedAt.toISOString(),
      idempotencyKey: 'delete-communication-receipt-01' });
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) return;

    const receipt = await prisma.webMutationReceipt.findUniqueOrThrow({
      where: { teacherId_clientRequestId: { teacherId: DELETE_TEACHER_ID, clientRequestId: input.clientRequestId } },
    });
    const scrubbedReceipt = decryptJsonFieldValue(cipher, receipt.ciphertext);
    expect(scrubbedReceipt).toEqual({
      __receipt: { operation: 'communication-create', targetRecordId: first.value.record.id, redacted: true },
    });
    expect(JSON.stringify(scrubbedReceipt)).not.toContain('删除后不可重放');
    const scrubbedLegacy = await prisma.webMutationReceipt.findUniqueOrThrow({ where: { id: legacyReceipt.id } });
    expect(decryptJsonFieldValue(cipher, scrubbedLegacy.ciphertext)).toEqual({
      __receipt: { operation: 'communication-create', targetRecordId: first.value.record.id, redacted: true },
    });

    const afterDeleteReplay = await communication.createCommunicationRecord(input);
    expect(afterDeleteReplay).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
    expect(await prisma.communicationDetail.findUnique({ where: { studentRecordId: first.value.record.id } })).toBeNull();
    expect(await prisma.studentRecord.count({ where: { teacherId: DELETE_TEACHER_ID, category: 'parent_communication' } })).toBe(2);

    const untouchedReceipt = await prisma.webMutationReceipt.findUniqueOrThrow({
      where: { teacherId_clientRequestId: { teacherId: DELETE_TEACHER_ID, clientRequestId: unrelatedInput.clientRequestId } },
    });
    expect(JSON.parse(decryptFieldValue(cipher, untouchedReceipt.ciphertext))).toHaveProperty('record.id', unrelated.value.record.id);
    const retainedStatusReceipt = await prisma.webMutationReceipt.findUniqueOrThrow({ where: { id: otherOperationReceipt.id } });
    expect(JSON.parse(decryptFieldValue(cipher, retainedStatusReceipt.ciphertext))).toEqual({
      operation: 'feedback-status', feedbackId: 'historical-feedback', status: 'sent',
    });
    expect(await communication.createCommunicationRecord(unrelatedInput)).toMatchObject({
      ok: true, value: { record: { id: unrelated.value.record.id } },
    });
  });

  it('同事务红action修订链、原话、审计正文和依赖草稿，同时保留已保存报告依据', async () => {
    const studentId = await createStudent(DELETE_TEACHER_ID, '合成学生');
    const created = await service.createRecord({
      teacherId: DELETE_TEACHER_ID, studentId, category: 'general_note',
      summary: '原始事实摘要', originalText: '老师录入的原话',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const confirmed = await service.reviewRecord({ teacherId: DELETE_TEACHER_ID, studentId,
      recordId: created.value.id, reviewStatus: 'confirmed', visibility: 'parent_shareable' });
    expect(confirmed.ok).toBe(true);
    if (!confirmed.ok) return;
    const revised = await service.updateRecord({ teacherId: DELETE_TEACHER_ID, studentId,
      recordId: created.value.id, expectedUpdatedAt: confirmed.value.updatedAt.toISOString(), summary: '修订后的事实摘要' });
    expect(revised.ok).toBe(true);
    if (!revised.ok) return;

    const now = new Date();
    const feedback = await prisma.parentFeedback.create({ data: {
      teacherId: DELETE_TEACHER_ID, studentId, title: encryptFieldValue(cipher, '历史反馈'),
      content: encryptFieldValue(cipher, '发送时的报告正文'), status: 'sent', sentAtTs: now,
    } });
    const snapshot = await prisma.feedbackContextSnapshot.create({ data: {
      teacherId: DELETE_TEACHER_ID, feedbackId: feedback.id, assembledAtTs: now,
    } });
    await prisma.feedbackEvidence.create({ data: {
      teacherId: DELETE_TEACHER_ID, snapshotId: snapshot.id, recordId: created.value.id,
      type: 'record', occurredAtTs: now, category: 'general_note',
      summary: encryptFieldValue(cipher, '历史快照中保留的依据'), sortOrder: 0,
    } });

    const recordIds = [created.value.id, revised.value.id];
    const task = await prisma.feedbackDraftTask.create({ data: {
      teacherId: DELETE_TEACHER_ID, studentId, clientRequestId: 'draft-delete-test', requestFingerprint: 'fingerprint',
      status: 'succeeded', version: 3, attemptCount: 1, retryable: false,
      requestCiphertext: encryptJsonFieldValue(cipher, { recordIds }),
      draftCiphertext: encryptJsonFieldValue(cipher, { title: '待发送', content: '基于待删记录生成的草稿' }),
      generationCiphertext: encryptJsonFieldValue(cipher, { evidence: [{ id: revised.value.id, type: 'record' }] }),
      createdAtTs: now, updatedAtTs: now,
    } });
    const savedTask = await prisma.feedbackDraftTask.create({ data: {
      teacherId: DELETE_TEACHER_ID, studentId, clientRequestId: 'draft-delete-saved-test', requestFingerprint: 'saved-fingerprint',
      savedFeedbackId: feedback.id, status: 'saved', version: 4, attemptCount: 1, retryable: false,
      requestCiphertext: encryptJsonFieldValue(cipher, { recordIds }),
      draftCiphertext: encryptJsonFieldValue(cipher, { title: '已保存副本标题', content: '已保存副本正文' }),
      generationCiphertext: encryptJsonFieldValue(cipher, { evidence: [{ id: revised.value.id, type: 'record' }] }),
      createdAtTs: now, updatedAtTs: now,
    } });
    const attempt = await prisma.feedbackDraftAttempt.create({ data: {
      taskId: task.id, teacherId: DELETE_TEACHER_ID, clientRequestId: 'draft-delete-test', requestFingerprint: 'fingerprint',
      status: 'succeeded', resultCiphertext: encryptJsonFieldValue(cipher, {
        draft: { title: '待发送', content: '旧结果' }, generation: { evidence: [{ id: revised.value.id, type: 'record' }] },
      }), createdAtTs: now, updatedAtTs: now,
    } });
    const savedAttempt = await prisma.feedbackDraftAttempt.create({ data: {
      taskId: savedTask.id, teacherId: DELETE_TEACHER_ID, clientRequestId: 'draft-delete-saved-attempt', requestFingerprint: 'saved-fingerprint',
      status: 'succeeded', resultCiphertext: encryptJsonFieldValue(cipher, {
        draft: { title: '已保存副本标题', content: '已保存副本正文' }, generation: { evidence: [{ id: revised.value.id, type: 'record' }] },
      }), createdAtTs: now, updatedAtTs: now,
    } });

    const deleted = await service.deleteRecord({ teacherId: DELETE_TEACHER_ID, studentId, recordId: revised.value.id,
      expectedUpdatedAt: revised.value.updatedAt.toISOString(), idempotencyKey: 'delete-chain-0001' });
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) return;
    expect(new Set(deleted.value.redactedRecordIds)).toEqual(new Set(recordIds));
    expect(deleted.value.replayed).toBe(false);

    const stored = await prisma.studentRecord.findMany({ where: { id: { in: recordIds } } });
    expect(stored).toHaveLength(2);
    expect(stored.every((row) => row.redactedAtTs && row.reviewStatus === 'rejected' && row.visibility === 'internal_only')) .toBe(true);
    expect(stored.every((row) => decryptFieldValue(cipher, row.summary) === '[已移除]' && row.structuredData === null)).toBe(true);
    expect(await service.getOwnedRecord({ teacherId: DELETE_TEACHER_ID, recordId: created.value.id })).toMatchObject({
      ok: false, error: { code: 'NOT_FOUND' },
    });
    expect(await service.listRecordsByStudent({ teacherId: DELETE_TEACHER_ID, studentId })).toMatchObject({
      ok: true, value: { total: 0, items: [] },
    });

    const source = await prisma.studentSourceRecord.findUnique({ where: { id: created.value.sourceRecordId! } });
    expect(source).toMatchObject({ rawText: null, contentHash: null, captureStatus: 'deleted' });
    const recordLogs = await prisma.changeLog.findMany({ where: { teacherId: DELETE_TEACHER_ID, targetType: 'StudentRecord', targetId: { in: recordIds } } });
    expect(recordLogs.length).toBeGreaterThan(0);
    expect(recordLogs.every((log) => log.before === null && log.after === null && log.diff === null)).toBe(true);

    const invalidatedTask = await prisma.feedbackDraftTask.findUniqueOrThrow({ where: { id: task.id } });
    expect(invalidatedTask).toMatchObject({ status: 'evidence_changed', retryable: false, draftCiphertext: null, generationCiphertext: null });
    expect(decryptJsonFieldValue(cipher, invalidatedTask.requestCiphertext)).toEqual({ invalidated: true, reason: 'evidence_deleted' });
    expect(await prisma.feedbackDraftAttempt.findUniqueOrThrow({ where: { id: attempt.id } })).toMatchObject({
      status: 'evidence_changed', resultCiphertext: null, errorCiphertext: null,
    });
    const scrubbedSavedTask = await prisma.feedbackDraftTask.findUniqueOrThrow({ where: { id: savedTask.id } });
    expect(scrubbedSavedTask).toMatchObject({
      status: 'saved', savedFeedbackId: feedback.id, retryable: false, draftCiphertext: null, generationCiphertext: null,
    });
    expect(decryptJsonFieldValue(cipher, scrubbedSavedTask.requestCiphertext)).toEqual({ invalidated: true, reason: 'evidence_deleted' });
    expect(await prisma.feedbackDraftAttempt.findUniqueOrThrow({ where: { id: savedAttempt.id } })).toMatchObject({
      status: 'evidence_changed', resultCiphertext: null, errorCiphertext: null,
    });
    const taskReader = createFeedbackDraftTaskService({ prisma, cipher, context: null as never, generator: null as never });
    const invalidatedTaskDto = await taskReader.get({ teacherId: DELETE_TEACHER_ID, taskId: task.id });
    expect(invalidatedTaskDto).toMatchObject({
      ok: true,
      value: { status: 'evidence_changed', request: { invalidated: true, reason: 'evidence_deleted' }, draft: { title: '', content: '' }, generation: null },
    });
    expect(JSON.stringify(invalidatedTaskDto)).not.toContain('基于待删记录生成的草稿');
    expect(await taskReader.get({ teacherId: DELETE_TEACHER_ID, taskId: savedTask.id })).toMatchObject({
      ok: false, error: { code: 'NOT_FOUND' },
    });
    const retainedFeedback = await prisma.parentFeedback.findUniqueOrThrow({ where: { id: feedback.id } });
    expect(decryptFieldValue(cipher, retainedFeedback.content!)).toBe('发送时的报告正文');
    const historicalEvidence = await prisma.feedbackEvidence.findFirstOrThrow({ where: { snapshotId: snapshot.id } });
    expect(decryptFieldValue(cipher, historicalEvidence.summary!)).toBe('历史快照中保留的依据');
  });

  it('重复请求安全重放，拒绝串用请求编号，且只在原话无其他有效使用者时清除来源', async () => {
    const studentId = await createStudent(DELETE_TEACHER_ID, '合成学生');
    const source = await prisma.studentSourceRecord.create({ data: {
      teacherId: DELETE_TEACHER_ID, studentId, sourceType: 'manual', occurredAtTs: new Date(),
      rawText: encryptFieldValue(cipher, '共享原话'), contentHash: 'shared-hash', captureStatus: 'captured',
    } });
    const first = await service.createRecord({ teacherId: DELETE_TEACHER_ID, studentId, category: 'general_note', summary: '记录一', sourceRecordId: source.id });
    const second = await service.createRecord({ teacherId: DELETE_TEACHER_ID, studentId, category: 'general_note', summary: '记录二', sourceRecordId: source.id });
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;

    const deleted = await service.deleteRecord({ teacherId: DELETE_TEACHER_ID, studentId, recordId: first.value.id,
      expectedUpdatedAt: first.value.updatedAt.toISOString(), idempotencyKey: 'delete-shared-0001' });
    expect(deleted.ok).toBe(true);
    expect(await prisma.studentSourceRecord.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({
      captureStatus: 'captured', contentHash: 'shared-hash',
    });

    const replay = await service.deleteRecord({ teacherId: DELETE_TEACHER_ID, studentId, recordId: first.value.id,
      expectedUpdatedAt: first.value.updatedAt.toISOString(), idempotencyKey: 'delete-shared-0001' });
    expect(replay).toMatchObject({ ok: true, value: { replayed: true, recordId: first.value.id } });
    const keyConflict = await service.deleteRecord({ teacherId: DELETE_TEACHER_ID, studentId, recordId: second.value.id,
      expectedUpdatedAt: second.value.updatedAt.toISOString(), idempotencyKey: 'delete-shared-0001' });
    expect(keyConflict).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR', field: 'idempotencyKey' } });

    const final = await service.deleteRecord({ teacherId: DELETE_TEACHER_ID, studentId, recordId: second.value.id,
      expectedUpdatedAt: second.value.updatedAt.toISOString(), idempotencyKey: 'delete-shared-0002' });
    expect(final.ok).toBe(true);
    expect(await prisma.studentSourceRecord.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({
      rawText: null, contentHash: null, captureStatus: 'deleted',
    });
  });

  it('CAS 冲突不写墓碑；审计失败会回滚全部擦除和回执', async () => {
    const studentId = await createStudent(DELETE_TEACHER_ID, '合成学生');
    const created = await service.createRecord({ teacherId: DELETE_TEACHER_ID, studentId,
      category: 'assessment', summary: '成绩事实', originalText: '原始成绩记录' });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    await prisma.assessmentDetail.create({ data: { teacherId: DELETE_TEACHER_ID, studentRecordId: created.value.id, score: 88 } });

    const stale = await service.deleteRecord({ teacherId: DELETE_TEACHER_ID, studentId, recordId: created.value.id,
      expectedUpdatedAt: new Date(Date.parse(created.value.updatedAt.toISOString()) - 1).toISOString(), idempotencyKey: 'delete-stale-0001' });
    expect(stale).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
    expect(await prisma.studentRecord.findUniqueOrThrow({ where: { id: created.value.id } })).toMatchObject({ redactedAtTs: null });

    const failing = createStudentRecordsService({ getClient: async () => prisma, cipher, deletionCallbacks, changelogFactory: failingChangelogFactory });
    const failed = await failing.deleteRecord({ teacherId: DELETE_TEACHER_ID, studentId, recordId: created.value.id,
      expectedUpdatedAt: created.value.updatedAt.toISOString(), idempotencyKey: 'delete-audit-0001' });
    expect(failed).toMatchObject({ ok: false, error: { code: 'INTERNAL_ERROR', message: '审计日志写入失败' } });
    expect(await prisma.studentRecord.findUniqueOrThrow({ where: { id: created.value.id } })).toMatchObject({ redactedAtTs: null });
    expect(await prisma.assessmentDetail.findUnique({ where: { studentRecordId: created.value.id } })).not.toBeNull();
    expect(await prisma.studentRecordDeletionReceipt.count({ where: { teacherId: DELETE_TEACHER_ID } })).toBe(0);
  });

  it('删除最后一条正式记录时清除捕获来源副本', async () => {
    const studentId = await createStudent(DELETE_TEACHER_ID, '合成学生');
    const source = await prisma.studentSourceRecord.create({ data: {
      teacherId: DELETE_TEACHER_ID, studentId, sourceType: 'manual', sourceEntityType: 'CaptureCandidate',
      sourceEntityId: 'candidate-test-0001', occurredAtTs: new Date(), rawText: '捕获原件副本',
      contentHash: 'capture-hash', captureStatus: 'captured',
    } });
    const record = await service.createRecord({ teacherId: DELETE_TEACHER_ID, studentId, category: 'general_note',
      summary: '来自候选的事实', sourceRecordId: source.id });
    expect(record.ok).toBe(true);
    if (!record.ok) return;
    const deleted = await service.deleteRecord({ teacherId: DELETE_TEACHER_ID, studentId, recordId: record.value.id,
      expectedUpdatedAt: record.value.updatedAt.toISOString(), idempotencyKey: 'delete-capture-0001' });
    expect(deleted.ok).toBe(true);
    expect(await prisma.studentSourceRecord.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({
      rawText: null, contentHash: null, captureStatus: 'deleted',
    });
  });
});
