import { describe, expect, it } from 'vitest';
import { studentIntakeSummary, type StudentIntakeSnapshot } from '../../../src/app/teaching-runtime/student-intake-snapshot.js';
import type { StudentIntakeRequest } from '../../../src/app/teaching-runtime/student-intake-parser.js';
const balance = (remaining = 0) => ({ purchased: remaining, attended: 0, adjustments: 0, remaining });
function sample(): { request: StudentIntakeRequest; snapshot: StudentIntakeSnapshot } {
  return {
    request: { students: [{ key: 's1', name: '测试小明', grade: '高二' }], historySessions: [], location: '待补充', note: '',
      weeklySchedule: { startDate: '2026-10-08', weekdays: [4], start: '08:00', end: '09:00', participants: ['s1'], format: '一对一', location: '待补充' } },
    snapshot: { students: [{ key: 's1', id: null, updatedAt: null, paymentId: null, before: balance(), after: balance() }], rule: null, once: null, sessions: [] },
  };
}
describe('concise student intake summary', () => {
  it('uses two lines for student and weekly scheduling without empty placeholders', () => {
    const { request, snapshot } = sample();
    const summary = studentIntakeSummary(request, snapshot);
    expect(summary.split('\n\n')).toEqual(['测试小明（高二）', '周课 · 每周四 08:00–09:00 · 2026-10-08起 · 测试小明 · 一对一']);
    expect(summary).not.toMatch(/0 → 0|待补充|无结束日期|排课不扣次|任一步失败/);
  });
  it('retains actual payment, date, balance change, explicit end date, location and verbatim notes', () => {
    const { request, snapshot } = sample();
    request.students[0]!.payment = { amount: 600, units: 3, paidAt: '2026-10-07T16:30:00+08:00' };
    snapshot.students[0]!.after = balance(3);
    request.weeklySchedule!.endDate = '2026-12-31';
    request.weeklySchedule!.location = '工作室A';
    request.note = '待补充是教师填写的原始备注';
    const summary = studentIntakeSummary(request, snapshot);
    expect(summary).toContain('缴费 600 元 / 3 次，2026-10-07');
    expect(summary).toContain('剩余 0 → 3 次');
    expect(summary).toContain('2026-10-08起至2026-12-31');
    expect(summary).toContain('工作室A');
    expect(summary).toContain('备注：待补充是教师填写的原始备注');
  });
  it('keeps historical attendance and deduction with a missing location', () => {
    const { request, snapshot } = sample();
    request.historySessions = [{ day: '2026-10-01', start: '08:00', end: '09:00', attendances: [{ studentId: 's1', status: 'attended', deductionUnits: 1 }] }];
    request.historyFormat = '小班';
    expect(studentIntakeSummary(request, snapshot)).toContain('补录 · 2026-10-01 08:00–09:00 · 小班 · 测试小明出勤扣1次');
  });
});
