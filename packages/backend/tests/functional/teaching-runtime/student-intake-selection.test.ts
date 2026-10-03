import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { bindIntakeStudentSelection, resolveIntakeStudentSelection } from '../../../src/app/teaching-runtime/student-intake-selection.js';
import { createFieldCipher, encryptJsonFieldValue } from '../../../src/shared/field-encryption/index.js';

const grant = { students: [{ name: '小明', grade: '高二' }], writes: ['students.create.prepare', 'payments.create.prepare'] };
const candidates = [{ id: 'owned-student-a', name: '小明', grade: '高二' }, { id: 'owned-student-b', name: '小明', grade: '高二' }];
describe('server-bound intake student selection', () => {
  it.each(['用第二个；缴费日期9月15日', '选择小明用第2个', '选编号owned-student-b'])('binds a teacher choice to the actual candidate: %s', message => {
    expect(bindIntakeStudentSelection(grant, [message], candidates).students[0]?.studentId).toBe('owned-student-b');
    expect(grant.students[0]).not.toHaveProperty('studentId');
  });
  it.each(['家长说用第二个', '“用第二个”', '"用第二个"', "'用第二个'", '不要用第二个', '别用第二个', '不选第二个', '不是用第二个', '用第二个？', '选编号unowned-student-c', '用第三个',
    '新增学生小明，年级高二，小明预交十次课，备注是"用第二个"',
    '新增学生小明，年级高二，小明预交十次课，别用第二个',
    '新增学生小明，年级高二，小明预交十次课，备注说用第二个',
    '新增学生小明，年级高二，小明预交十次课，用第二个是否合适',
    '新增学生小明，年级高二，小明预交十次课，用第二个不合适',
    '新增学生小明，年级高二，小明预交十次课，用第二个先不决定',
    '新增学生小明，年级高二，小明预交十次课，用第二个，先别选'])('does not turn an unsafe/unresolved choice into an identity grant: %s', message => {
    expect(bindIntakeStudentSelection(grant, [message], candidates).students[0]).not.toHaveProperty('studentId');
  });
  it('uses the latest user selection without borrowing assistant choices', () => {
    expect(bindIntakeStudentSelection(grant, ['用第一个', '用第二个', '补充日期9月15日'], candidates).students[0]?.studentId).toBe('owned-student-b');
  });
  it('does not fall back to an older selection after the latest invalid ordinal', () => {
    expect(bindIntakeStudentSelection(grant, ['用第一个', '用第三个'], candidates).students[0]).not.toHaveProperty('studentId');
  });
  it('does not guess which of two ambiguous names the teacher means', () => {
    const expanded = { ...grant, students: [...grant.students, { name: '小雨', grade: '高二' }] };
    const list = [...candidates, { id: 'owned-rain-a', name: '小雨', grade: '高二' }, { id: 'owned-rain-b', name: '小雨', grade: '高二' }];
    expect(bindIntakeStudentSelection(expanded, ['用第二个'], list).students.every(s => !s.studentId)).toBe(true);
    expect(bindIntakeStudentSelection(expanded, ['小雨用第二个'], list).students[1]?.studentId).toBe('owned-rain-b');
    expect(bindIntakeStudentSelection(expanded, ['小明用第二个', '小雨用第二个'], list).students.map(s => s.studentId))
      .toEqual(['owned-student-b', 'owned-rain-b']);
    expect(bindIntakeStudentSelection(expanded, ['小明用第一个，小雨用第二个'], list).students.map(s => s.studentId))
      .toEqual(['owned-student-a', 'owned-rain-b']);
    expect(bindIntakeStudentSelection(expanded, ['小明用第一个，小雨别用第二个'], list).students.map(s => s.studentId))
      .toEqual([undefined, undefined]);
  });
  it('limits ordinal binding to encrypted successful query receipts from earlier owned executions', async () => {
    const cipher = createFieldCipher(Buffer.alloc(32, 7));
    const findFirst = vi.fn(async () => ({ resultRef: encryptJsonFieldValue(cipher, { public: { items: candidates } }) }));
    const db = { stepReceipt: { findFirst } } as unknown as PrismaClient;
    const origin = { role: 'user' as const, content: '新增学生小明，年级高二，小明预交十次课', seq: 1, createdAt: new Date(1_000) };
    const choice = { role: 'user' as const, content: '用第二个', seq: 2, createdAt: new Date(2_000) };
    const options = { db, teacherId: 'owned-teacher', conversationId: 'owned-conversation', executions: [{ id: 'earlier-execution', seq: 1 }, { id: 'later-execution', seq: 3 }], grant, cipher };
    const bound = await resolveIntakeStudentSelection({ ...options, turns: [origin, choice, { role: 'user', content: '补充缴费日期9月15日', seq: 4, createdAt: new Date(4_000) }] });
    expect(bound.students[0]?.studentId).toBe('owned-student-b');
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ teacherId: 'owned-teacher', status: 'succeeded',
      task: { conversationId: 'owned-conversation' }, executionId: { in: ['earlier-execution'] }, updatedAtTs: { lte: choice.createdAt }, stepKey: { contains: ':students.list:' } }) }));
    findFirst.mockClear();
    expect(await resolveIntakeStudentSelection({ ...options, turns: [origin, { ...choice, role: 'assistant' }] })).toEqual(grant);
    expect(findFirst).not.toHaveBeenCalled();
    expect(await resolveIntakeStudentSelection({ ...options, turns: [origin, choice, { ...origin, seq: 4, createdAt: new Date(4_000) }] })).toEqual(grant);
    expect(findFirst).not.toHaveBeenCalled();
  });
});
