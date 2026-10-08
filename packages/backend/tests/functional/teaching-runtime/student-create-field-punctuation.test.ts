import { describe, expect, it } from 'vitest';
import { assessTeachingRequest, scopedTeachingTools } from '../../../src/app/teaching-runtime/teaching-request-policy.js';

describe('explicit student creation with field labels', () => {
  it.each([
    '新增学生：赵清禾，年级：初二。',
    '请新增学生，姓名：赵清禾，年级: 初二。',
    '新增学生：赵清禾，年级是：初二。',
  ])('allows the teacher to save the named student: %s', message => {
    const policy = assessTeachingRequest(message);
    expect(policy.studentCreateAuthorization).toEqual({ name: '赵清禾', grade: '初二' });
    expect(scopedTeachingTools(['students.list', 'students.create', 'students.create.prepare'], policy))
      .toEqual(['students.list', 'students.create.prepare']);
  });

  it.each([
    '新增学生：赵清禾，年级：初二吗？',
    '新增学生：赵清禾，年级：初二，但不要保存。',
    '新增学生：赵清禾，年级：初二，随后登记缴费。',
    '家长说“新增学生：赵清禾，年级：初二”。',
    '新增学生：姓名待确认，年级：初二。',
  ])('keeps questions, denied writes and uncertain/source names outside the direct path: %s', message => {
    const policy = assessTeachingRequest(message);
    expect(policy.studentCreateAuthorization).toBeUndefined();
    expect(policy.writes).not.toContain('students.create');
  });
});
