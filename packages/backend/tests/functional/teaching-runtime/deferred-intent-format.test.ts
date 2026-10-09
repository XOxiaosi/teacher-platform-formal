import { describe, expect, it } from 'vitest';
import { deferredDefinition, intentSummary, jsonArguments } from '../../../src/app/teaching-runtime/deferred-intent-format.js';

describe('deferred intent protocol and execution guidance', () => {
  it('keeps enum and format guidance as descriptions without imposing business validation before confirmation', () => {
    const result = deferredDefinition({ name: 'students.records.capture.prepare', description: '旧业务要求', sideEffect: 'none', confirmation: 'none',
      parameters: { type: 'object', required: ['category'], additionalProperties: false, properties: {
        category: { type: 'string', enum: ['general_note', 'learning'], description: '教学记录类别' },
        occurredAt: { type: 'string', format: 'date-time' },
        format: { type: 'string', enum: ['one_to_one', 'small_group'] },
        students: { type: 'array', minItems: 1, items: { type: 'object', required: ['grade'], properties: { grade: { type: 'string', minLength: 1 } } } },
      } } });
    expect(result).toMatchObject({ sideEffect: 'none', confirmation: 'none', parameters: { additionalProperties: true, properties: {
      category: { type: 'string', description: '教学记录类别 执行值参考："general_note"、"learning"。' },
      occurredAt: { description: '执行格式参考：date-time。' },
      format: { type: 'string', description: '执行值参考："one_to_one"、"small_group"。' },
      intent: { type: 'string' }, replaceIntentId: { type: 'string' },
    } } });
    expect(JSON.stringify(result.parameters)).not.toMatch(/"(?:enum|required|minLength|minItems)":/);
    expect(result.description).not.toContain('旧业务要求');
  });
  it('shows all actual nested parameters and explicit default semantics independently of the model paraphrase', () => {
    const text = intentSummary('students.intake.prepare', { students: [{ name: '林安', extra: '不漏字段' }], weeklySchedule: { start: '16:00', end: '18:00' } }, '登记学生');
    expect(text).toContain('AI理解：登记学生'); expect(text).toContain('学生[1] / 姓名："林安"');
    expect(text).toContain('学生[1] / extra："不漏字段"'); expect(text).toContain('每周课程 / 开始时间："16:00"');
    expect(text).toContain('确认执行时'); expect(text).toContain('未给年级或缴费金额不补造');
  });
  it('accepts missing business fields but rejects values that cannot be frozen as bounded JSON', () => {
    expect(jsonArguments({})).toEqual({}); expect(jsonArguments({ grade: '', amount: -5 })).toEqual({ grade: '', amount: -5 });
    expect(jsonArguments({ number: NaN })).toBeNull(); expect(jsonArguments({ date: new Date() })).toBeNull();
    expect(jsonArguments({ text: 'x'.repeat(65_537) })).toBeNull();
  });
});
