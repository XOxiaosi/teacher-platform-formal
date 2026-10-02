import { describe, expect, it } from 'vitest';
import { assessTeachingRequest, extractExplicitStudentCreateDetails, scopedTeachingTools } from '../../../src/app/teaching-runtime/teaching-request-policy.js';

describe('review reproducer: permission question does not authorize direct creation', () => {
  it.each([
    '可以新增学生小明，年级高一吗？',
    '新增学生',
    '新增学生小明',
    '新增学生某某，年级高一',
    '新增学生小明，并加入历史小班，年级高一',
  ])('fails closed for incomplete or interrogative request: %s', message => {
    const policy = assessTeachingRequest(message);
    expect(extractExplicitStudentCreateDetails(message)).toBeNull();
    expect(policy.writes).not.toContain('students.create');
    expect(policy.studentCreateAuthorization).toBeUndefined();
    expect(scopedTeachingTools(['students.create', 'students.create.prepare'], policy))
      .not.toContain('students.create.prepare');
  });
});
