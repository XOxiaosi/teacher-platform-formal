import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { cleanupStudentRecordTests, READ_OTHER_TEACHER_ID as OTHER_TEACHER_ID, READ_TEACHER_ID as TEACHER_ID, createStudent, service } from './student-record-test-fixtures.js';

const cleanupReadTests = () => cleanupStudentRecordTests([TEACHER_ID, OTHER_TEACHER_ID]);
beforeEach(async () => cleanupReadTests());
afterEach(async () => cleanupReadTests());
describe('studentRecordsService.getOwnedRecord', () => {
  it('owner 隔离：跨 teacher 查询返回 NOT_FOUND', async () => {
    const studentId = await createStudent(TEACHER_ID, '张三');
    const created = await service.createRecord({
      teacherId: TEACHER_ID,
      studentId,
      category: 'general_note',
      summary: '我的记录',
    });
    if (!created.ok) return;

    const result = await service.getOwnedRecord({
      teacherId: OTHER_TEACHER_ID,
      recordId: created.value.id,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('NOT_FOUND');
  });
});

describe('studentRecordsService.listRecordsByStudent', () => {
  it('按学生返回记录，occurredAt 倒序', async () => {
    const studentId = await createStudent(TEACHER_ID, '张三');
    const older = await service.createRecord({
      teacherId: TEACHER_ID,
      studentId,
      category: 'general_note',
      summary: '较早记录',
      occurredAt: new Date('2024-01-01T00:00:00Z'),
    });
    const newer = await service.createRecord({
      teacherId: TEACHER_ID,
      studentId,
      category: 'general_note',
      summary: '较新记录',
      occurredAt: new Date('2024-03-01T00:00:00Z'),
    });
    if (!older.ok || !newer.ok) return;

    const result = await service.listRecordsByStudent({ teacherId: TEACHER_ID, studentId });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.total).toBe(2);
    expect(result.value.items.map((item) => item.id)).toEqual([newer.value.id, older.value.id]);
  });
});
