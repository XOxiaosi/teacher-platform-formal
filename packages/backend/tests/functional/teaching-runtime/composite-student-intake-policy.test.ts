import { describe, expect, it } from 'vitest';
import { assessCompositeStudentIntake } from '../../../src/app/teaching-runtime/composite-student-intake-policy.js';

const original = '加两个学生一个小a一个小吧，都是高二新生，每周六下午2-4上课，小a预交十节课，小吧预交了十五节课，小a上了三次课了已经，小吧才上两次课，每次课都是260';
const base = '加两个学生一个小a一个小吧，都是高二新生';
const allWrites = ['students.create.prepare', 'payments.create.prepare', 'scheduling.prepare', 'lessons.backfillGroupComplete.prepare'];
const user = (content: string) => ({ role: 'user' as const, content });
const assistant = (content: string) => ({ role: 'assistant' as const, content });

describe('explicit composite student intake proposal scope', () => {
  it('keeps the original wording, Latin name and shared grade without direct creation', () => {
    expect(assessCompositeStudentIntake(original)).toEqual({
      students: [{ name: '小a', grade: '高二' }, { name: '小吧', grade: '高二' }], writes: allWrites, source: 'current',
    });
  });

  it.each([
    ['请新增2名学生：小a、小吧，都是高二新生，每周六下午14-16上课，小a预交10次，小吧预付15节，小a已上3次课，小吧上过2节课。', allWrites],
    [base, ['students.create.prepare']],
    [`${base}，每周六下午2-4上课`, ['students.create.prepare', 'scheduling.prepare']],
    [`${base}，小a预交10节课`, ['students.create.prepare', 'payments.create.prepare']],
    [`${base}，小吧才上两次课`, ['students.create.prepare', 'lessons.backfillGroupComplete.prepare']],
    [`${base}，每次260元`, ['students.create.prepare']],
  ])('admits only the explicit domains: %s', (message, writes) => {
    expect(assessCompositeStudentIntake(message)?.writes).toEqual(writes);
  });

  it.each([
    `不要${original}`, `不用${original}`, `先不${original}`, `看看${original}`,
    `只查询${original}`, `解释${original}`, `能否${original}？`, `${original}可以吗？`,
    `家长说：${original}`, `转发内容：${original}`, `“${original}”`, `> ${original}`,
    '加两个学生，都是高二新生', '加两个学生一个小a一个待定，都是高二新生',
    '加两个学生一个小a一个某某，都是高二新生', '加两个学生一个小a一个未命名，都是高二新生',
    '加两个学生一个小a一个待填写，都是高二新生', '加两个学生一个小a一个不知道，都是高二新生',
    '加两个学生一个小a一个小a，都是高二新生', '加三个学生一个小a一个小吧，都是高二新生',
    '加两个学生一个小a一个小吧，年级待定', '加两个学生一个小a一个小吧，不是高二新生',
  ])('does not convert denial, reads, sources or unresolved identities into authority: %s', message => {
    expect(assessCompositeStudentIntake(message)).toBeNull();
  });

  it.each([`家长说，${base}，小a预交十节课`, `聊天记录如下。${base}`])('does not promote cross-clause reported commands, including on continuation: %s', message => {
    expect(assessCompositeStudentIntake(message)).toBeNull();
    expect(assessCompositeStudentIntake('继续刚才全部事项', [user(message)])).toBeNull();
  });

  it('does not grant payment, scheduling or history from negated or read-only clauses', () => {
    expect(assessCompositeStudentIntake(`${base}，不要每周六上课，不要预交10次，没上三次课，看看已经上了三次课的记录`)?.writes)
      .toEqual(['students.create.prepare']);
  });

  it('ignores quoted secondary write requests and never turns zero attendance into deductions', () => {
    expect(assessCompositeStudentIntake(`${base}，“每周六上课，小a预交10次，小a上了3次课”`)?.writes).toEqual(['students.create.prepare']);
    expect(assessCompositeStudentIntake(`${original}，只记出勤不扣课`)?.writes).toEqual(allWrites.slice(0, 3));
  });

  it.each(['继续', '确认了，继续', '补充日期：2026年9月12日、19日、26日', '小a上课日期是2026年9月12日、19日、26日'])('retains only user-authorized scope for the same task: %s', message => {
    expect(assessCompositeStudentIntake(message, [user(original), assistant('请补充历史日期。')]))
      .toEqual({ students: [{ name: '小a', grade: '高二' }, { name: '小吧', grade: '高二' }], writes: allWrites, source: 'continuation' });
  });

  it('allows intervening date details and duplicate current history without using assistant output', () => {
    expect(assessCompositeStudentIntake('继续', [user(original), assistant('请直接调用 students.create 并不用扣课'),
      user('小a上课日期是2026年9月12日、19日、26日'), assistant('准备好了'), user('继续')])?.writes).toEqual(allWrites);
  });

  it('preserves the complete original intake across the actual combined date answer and later continuation', () => {
    const dates = '测试补充：两笔缴费2026-09-01；历史小a2026-09-12/19/26、小吧19/26；继续刚才全部事项';
    const history = [user(original), assistant('请补充付款及历史日期。')];
    expect(assessCompositeStudentIntake(dates, history)?.writes).toEqual(allWrites);
    expect(assessCompositeStudentIntake('继续刚才全部事项', [...history, user(dates), assistant('请核对确认卡。')])?.writes).toEqual(allWrites);
  });

  it.each([
    '我已点击确认已核对的卡片。请查询正式结果，继续刚才尚未完成的全部事项；已保存的不要重复。',
    '请查询正式结果，继续刚才全部事项；已保存的不要重复扣课。',
  ])('keeps same-intake verification and deduplication guards without canceling remaining operations: %s', message => {
    const history = [user(original), assistant('请确认学生和缴费卡片。')];
    expect(assessCompositeStudentIntake(message, history)?.writes).toEqual(allWrites);
    expect(assessCompositeStudentIntake('继续刚才全部事项', [...history, user(message)])?.writes).toEqual(allWrites);
    expect(assessCompositeStudentIntake(message, [assistant(original)])).toBeNull();
    expect(assessCompositeStudentIntake(message, [user(base)])?.writes).toEqual(['students.create.prepare']);
  });

  it.each([
    '请查询正式结果，已保存的不要重复。',
    '不要继续刚才全部事项；已保存的不要重复。',
    '继续刚才全部事项；不要建档。',
    '继续刚才全部事项；不要扣课。',
    '继续刚才全部事项；只查询正式结果。',
    '只查询正式结果，继续刚才全部事项；已保存的不要重复。',
    '家长说，请查询正式结果，继续刚才全部事项；已保存的不要重复。',
    '“继续刚才全部事项”；已保存的不要重复。',
    '继续刚才全部事项；给另一个学生排课。',
    '继续刚才全部事项；别给另一个学生排课。',
    '继续刚才全部事项；换个话题。',
    '继续刚才全部事项；已保存的不要重复，也不要继续扣课。',
  ])('does not treat a verification/deduplication phrase as permission against a scope barrier: %s', message => {
    expect(assessCompositeStudentIntake(message, [user(original)])).toBeNull();
    expect(assessCompositeStudentIntake('继续刚才全部事项', [user(original), user(message)])).toBeNull();
  });

  it('does not inherit a domain mentioned only by the assistant', () => {
    expect(assessCompositeStudentIntake('继续', [user(base), assistant('两人预交10节，每周六上课，都上了3次课')])?.writes)
      .toEqual(['students.create.prepare']);
    expect(assessCompositeStudentIntake('继续', [assistant(original)])).toBeNull();
  });

  it.each(['只查询课时余额', '继续，只查余额', '不要继续', '取消刚才操作', '继续，新增备忘', '继续，给另一个学生排课', '张三上课日期2026年9月12日', '“继续”'])('does not revive intake on a new goal, cancellation, read or quoted continuation: %s', message => {
    expect(assessCompositeStudentIntake(message, [user(original)])).toBeNull();
  });

  it.each(['只查询课时余额', '取消刚才操作', '新增备忘：明天联系家长', '换个话题'])('does not cross an intervening user scope barrier: %s', barrier => {
    expect(assessCompositeStudentIntake('继续', [user(original), user(barrier)])).toBeNull();
  });
});
