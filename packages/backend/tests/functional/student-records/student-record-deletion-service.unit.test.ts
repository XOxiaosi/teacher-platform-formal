import { describe, expect, it, vi } from 'vitest';
import { createStudentRecordsService } from '../../../src/features/student-records/student-record-service.js';
import type { StudentRecordDeletionCallbacks } from '../../../src/features/student-records/student-record-service.shared.js';

describe('student record deletion dependency boundary', () => {
  const redactCaptureSources = vi.fn<StudentRecordDeletionCallbacks['redactCaptureSources']>(async () => ({ eventIds: [], candidateIds: [] }));
  const redactCommunicationCreateReceipts = vi.fn<StudentRecordDeletionCallbacks['redactCommunicationCreateReceipts']>(async () => {});

  it.each([
    ['both callbacks missing', undefined],
    ['capture callback missing', { redactCommunicationCreateReceipts }],
    ['communication callback missing', { redactCaptureSources }],
  ] as const)('fails closed before database access when %s', async (_description, incompleteCallbacks) => {
    const getClient = vi.fn(async () => {
      throw new Error('database access must not be attempted');
    });
    const service = createStudentRecordsService({
      getClient,
      deletionCallbacks: incompleteCallbacks as StudentRecordDeletionCallbacks | undefined,
    });

    const result = await service.deleteRecord({
      teacherId: 'synthetic-teacher',
      studentId: 'synthetic-student',
      recordId: 'synthetic-record',
      expectedUpdatedAt: '2026-10-01T00:00:00.000Z',
      idempotencyKey: 'missing-redaction-callbacks',
    });

    expect(result).toMatchObject({ ok: false, error: { code: 'INTERNAL_ERROR' } });
    expect(getClient).not.toHaveBeenCalled();
    expect(redactCaptureSources).not.toHaveBeenCalled();
    expect(redactCommunicationCreateReceipts).not.toHaveBeenCalled();
  });
});
