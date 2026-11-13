import { describe, expect, it, vi } from 'vitest';
import { deferredDefinition, intentSummary, jsonArguments } from '../../../src/app/teaching-runtime/deferred-intent-format.js';
import { intentStudentNames } from '../../../src/app/teaching-runtime/deferred-intent-student-names.js';
import { createFieldCipher } from '../../../src/shared/field-encryption/index.js';

describe('deferred intent protocol and execution guidance', () => {
  it('keeps all ten student details without exposing internal references in the reusable card text', () => {
    const args = { students: Array.from({ length: 10 }, (_, index) => ({ key: `s${index + 1}`, name: `学生甲${index + 1}`, grade: '初三' })), note: '学校信息写在备注' };
    const original = structuredClone(args);
    const text = intentSummary('students.intake.prepare', args, '为名单中的10位学生建档，本次不排课、不登记缴费');
    args.students.forEach((student, index) => {
      expect(text).toContain(`学生 ${index + 1} · 姓名：${student.name}`);
      expect(text).toContain(`学生 ${index + 1} · 年级：初三`);
    });
    expect(text).toContain('备注：学校信息写在备注');
    expect(text).toContain('本次不排课、不登记缴费');
    expect(text).toContain('尚未保存。请核对后确认；修改内容后需重新确认。');
    expect(text).not.toMatch(/核对附注|系统定位信息|本卡引用|\bs\d+\b/u);
    expect(args).toEqual(original);
  });
  it('looks up owned student identities for display and makes unresolved references visible', async () => {
    const cipher = createFieldCipher(Buffer.alloc(32, 3));
    const findMany = vi.fn(async () => [{ id: 'student-known', name: cipher.encrypt('合成甲'), grade: cipher.encrypt('高二') }]);
    const args = { students: [{ key: 's1', name: '新学生' }], studentId: 'student-known',
      weeklySchedule: { participants: ['s1', 'student-known', 'student-missing'] } };
    const names = await intentStudentNames({ student: { findMany } } as never, cipher, 'teacher-owned', args);
    expect(findMany).toHaveBeenCalledWith({ where: { teacherId: 'teacher-owned', id: { in: ['student-known', 'student-missing'] } }, select: { id: true, name: true, grade: true } });
    const text = intentSummary('scheduling.prepare', args, '排课', names);
    expect(text).toContain('学生：合成甲（高二）');
    expect(text).toContain('上课学生：新学生、合成甲（高二）、未找到对应学生，请修改后确认');
    expect(text).not.toContain('student-missing');
  });
  it('keeps enum and format guidance as descriptions without imposing business validation before confirmation', () => {
    const result = deferredDefinition({ name: 'students.records.capture.prepare', description: '保存学生档案内的自由文字记录，不创建课程或扣课流水。', sideEffect: 'none', confirmation: 'none',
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
    const protocol = result.parameters as { required: string[]; properties: Record<string, unknown> };
    expect(protocol.required).toEqual(['intentResolution']);
    expect(protocol.properties.intentResolution).toMatchObject({ enum: ['clear', 'needs_clarification'] });
    const business = Object.fromEntries(Object.entries(protocol.properties).filter(([key]) => key !== 'intentResolution'));
    expect(JSON.stringify(business)).not.toMatch(/"(?:enum|required|minLength|minItems)":/);
    expect(result.description).toContain('保存学生档案内的自由文字记录，不创建课程或扣课流水。');
    expect(result.description).toBe('保存学生档案内的自由文字记录，不创建课程或扣课流水。');
    expect(result.description).not.toContain('不因缺业务字段阻塞出卡');
  });
  it('shows all actual nested parameters and explicit default semantics independently of the model paraphrase', () => {
    const text = intentSummary('students.intake.prepare', { students: [{ name: '林安', extra: '不漏字段' }], weeklySchedule: { start: '16:00', end: '18:00' } }, '登记学生');
    expect(text).toContain('事项：登记学生'); expect(text).toContain('学生 1 · 姓名：林安');
    expect(text).toContain('学生 1 · extra：不漏字段'); expect(text).toContain('每周课程 · 开始时间：16:00');
    expect(text).toContain('确认执行时'); expect(text).not.toContain('历史未注明');
  });
  it('renders money, weekdays, participants and enums in business language without changing source data', () => {
    const args = { students: [{ key: 's1', name: '合成学生', grade: '高三', unitPriceCents: 55000 }],
      weeklySchedule: { weekdays: [5], start: '19:00', end: '21:00', participants: ['s1'], format: 'one_to_one' },
      content: 'one_to_one 是原文，不应被翻译', visibility: 'internal_only' };
    const frozen = structuredClone(args);
    const text = intentSummary('students.intake.prepare', args, '新增学生并安排课程');
    expect(text).toContain('每节单价：550 元／节'); expect(text).not.toContain('55000');
    expect(text).toContain('上课日：周五'); expect(text).toContain('上课学生：合成学生');
    expect(text).toContain('上课形式：一对一'); expect(text).toContain('可见范围：仅教师可见');
    expect(text).toContain('内容：one_to_one 是原文，不应被翻译');
    expect(text).not.toContain('s1'); expect(args).toEqual(frozen);
    expect(text).toContain('尚未保存');
  });
  it('does not hide unknown values, empty fields or zero prices', () => {
    const text = intentSummary('students.create.prepare', { name: '', unitPriceCents: 0, extra: null, status: 'custom', enabled: false, values: [] }, '建档');
    for (const value of ['（空白）', '0 元／节', 'extra：未设置', '状态：custom', 'enabled：否', 'values：无']) expect(text).toContain(value);
  });
  it('accepts missing business fields but rejects values that cannot be frozen as bounded JSON', () => {
    expect(jsonArguments({})).toEqual({}); expect(jsonArguments({ grade: '', amount: -5 })).toEqual({ grade: '', amount: -5 });
    expect(jsonArguments({ number: NaN })).toBeNull(); expect(jsonArguments({ date: new Date() })).toBeNull();
    expect(jsonArguments({ text: 'x'.repeat(65_537) })).toBeNull();
  });
  it('still prepares incomplete student intent while exposing fields required to save', () => {
    const text = intentSummary('students.create.prepare', { name: '合成甲' }, '新增合成甲');
    expect(text).toContain('年级：尚未提供（保存前需补充）');
    expect(text).not.toContain('权限');
  });
  it('shows only applicable execution defaults for top-level scheduling', () => {
    const text = intentSummary('scheduling.prepare', { recurrence: 'weekly', weekdays: [5], participants: ['existing'], start: '19:00', end: '21:00' }, '排课', { existing: '合成甲' });
    expect(text).toContain('地点：待补充'); expect(text).toContain('形式：一人一对一，多人小班');
    expect(text).toContain('起始日期：确认执行时按北京时间最近未开始的一次');
    expect(text).not.toContain('历史');
  });
});
