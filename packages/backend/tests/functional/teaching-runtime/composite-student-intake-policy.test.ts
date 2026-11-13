import { describe, expect, it } from 'vitest';
import { assessCompositeStudentIntake } from '../../../src/app/teaching-runtime/composite-student-intake-policy.js';
import { assessTeachingRequest } from '../../../src/app/teaching-runtime/teaching-request-policy.js';

const original = '加两个学生一个小a一个小吧，都是高二新生，每周六下午2-4上课，小a预交十节课，小吧预交了十五节课，小a上了三次课了已经，小吧才上两次课，每次课都是260';
const base = '加两个学生一个小a一个小吧，都是高二新生';
const allWrites = ['students.create.prepare', 'payments.create.prepare', 'scheduling.prepare', 'lessons.backfillGroupComplete.prepare'];
const user = (content: string) => ({ role: 'user' as const, content });
const assistant = (content: string) => ({ role: 'assistant' as const, content });

it.each(['加两个学生一个小a一个小吧，年级待定', '加两个学生一个小a一个小吧，不是高二新生'])('creates name-only students while leaving an unknown or denied grade empty: %s', message => {
  expect(assessCompositeStudentIntake(message)).toMatchObject({ students: [{ name: '小a', grade: '' }, { name: '小吧', grade: '' }] });
});

describe('explicit composite student intake proposal scope', () => {
  const naturalRoster = '添加六个学生甲、乙、林黎、林梨、丙、丁，前两人是高一物理，周六10-12；其中第二人9月20日缴10次，每次300元，历史上过五次：9月第二、第四个周六及10月1/3/5日10-12。另四人高三物理，周日14-16。';
  it('derives the complete natural timetable scope from the formal entry without requiring 每周 or 上课', () => {
    expect(assessTeachingRequest(naturalRoster)).toMatchObject({ writes: ['students.intake.prepare'], intakeAuthorization: {
      writes: [...allWrites, 'students.unitPrice.prepare'], students: expect.arrayContaining([{ name: '乙', grade: '高一', unitPriceCents: 30_000 }]),
    } });
  });
  it.each(['林黎、林梨都不处理，甲也不处理，继续', '林黎和林梨是同一个人的两个写法，林黎和甲都不处理，继续',
    '不要处理林黎和林梨；甲也不处理；继续'])('keeps local exclusions across later continuation without trusting an assistant mapping: %s', exclusion => {
    const history = [user(naturalRoster), assistant('我猜乙和甲是同一个人，丙已缴费。'), user(exclusion)];
    const expected = [{ name: '乙', grade: '高一', unitPriceCents: 30_000 }, { name: '丙', grade: '高三' }, { name: '丁', grade: '高三' }];
    expect(assessTeachingRequest(exclusion, history.slice(0, -1)).intakeAuthorization?.students).toEqual(expected);
    expect(assessTeachingRequest('继续', history).intakeAuthorization?.students).toEqual(expected);
  });
  it.each(['补充，第二人每次260元，不是300元，继续', '第二人单价不是300元，是260元，继续', '第二人每次260元不是300元'])('applies the latest price correction to the original ordinal after exclusions: %s', correction => {
    const history = [user(naturalRoster), user('林黎、林梨都不处理，甲也不处理，继续')];
    const policy = assessTeachingRequest(correction, history);
    expect(policy.writes).toEqual(['students.intake.prepare']);
    expect(policy.intakeAuthorization).toEqual({ students: [{ name: '乙', grade: '高一', unitPriceCents: 26_000 }, { name: '丙', grade: '高三' }, { name: '丁', grade: '高三' }], writes: [...allWrites, 'students.unitPrice.prepare'] });
    expect(assessTeachingRequest('继续', [...history, user(correction)]).intakeAuthorization).toEqual(policy.intakeAuthorization);
  });
  it('keeps original permission through long input and many uninterrupted followups, but never crosses an old barrier', () => {
    const long = naturalRoster + '；备注：' + '课堂教学观察。'.repeat(800);
    const expected = assessTeachingRequest(naturalRoster).intakeAuthorization;
    expect(assessTeachingRequest(long).intakeAuthorization).toEqual(expected);
    const history = [user(long), ...Array.from({ length: 12 }, () => user('继续刚才全部事项'))];
    expect(assessTeachingRequest('继续', history).intakeAuthorization).toEqual(expected);
    expect(assessTeachingRequest('补充：' + '课堂教学观察。'.repeat(400) + '；继续', history).intakeAuthorization).toEqual(expected);
    expect(assessTeachingRequest('建档排课', [user(long), user('取消刚才操作'), ...history.slice(1)]).writes).toEqual([]);
    expect(assessTeachingRequest('继续', [assistant(long), ...history.slice(1)]).intakeAuthorization).toBeUndefined();
  });
  it('does not force excluded students payment or attendance onto the remaining roster', () => {
    const policy = assessTeachingRequest('第二人也不处理，继续', [user(naturalRoster)]);
    expect(policy.intakeAuthorization?.students.map(student => student.name)).not.toContain('乙');
    expect(policy.intakeAuthorization?.writes).toEqual(['students.create.prepare', 'scheduling.prepare']);
  });
  it.each(['前两人都不处理，继续', '继续，只处理第三人和第四人'])('applies group exclusion and only restrictions before generating a full card: %s', correction => {
    const roster = '添加四个学生张甲、李乙、王丙、赵丁，前两人高一，周六10-12；第二人9月20日缴10次，每次260元，历史上过五次；另两人高三，周日14-16';
    const expected = { students: [{ name: '王丙', grade: '高三' }, { name: '赵丁', grade: '高三' }], writes: ['students.create.prepare', 'scheduling.prepare'] };
    expect(assessTeachingRequest(correction, [user(roster)]).intakeAuthorization).toEqual(expected);
    expect(assessTeachingRequest('继续', [user(roster), user(correction)]).intakeAuthorization).toEqual(expected);
    expect(assessTeachingRequest('继续，只处理未确定的人', [user(roster)]).writes).toEqual([]);
  });
  it.each(['只处理第三人但不要排课，继续', '前两人都不处理，继续，只处理第二人', '继续，只处理未确定的人'])('does not revive a rejected roster restriction on later continuation: %s', correction => {
    const roster = '添加四个学生张甲、李乙、王丙、赵丁，前两人高一，周六10-12；第二人9月20日缴10次，每次260元，历史上过五次；另两人高三，周日14-16';
    const history = [user(roster), user(correction)];
    expect(assessTeachingRequest(correction, [user(roster)]).writes).toEqual([]);
    expect(assessTeachingRequest('继续', history).writes).toEqual([]);
    expect(assessTeachingRequest('继续', [...history, user('继续'), assistant('尚未保存。')]).writes).toEqual([]);
    for (let attempt = 0; attempt < 12; attempt++) {
      expect(assessTeachingRequest('继续', history).writes).toEqual([]);
      history.push(user('继续'));
    }
  });
  it.each(['第二人不要每次300元，继续', '第二人每次260元，不要扣课，继续', '家长说第二人单价不是300元，是260元，继续',
    '“第二人每次260元”；继续', '林黎和林梨是同一个人，继续'])('does not promote denied prices, quoted sources or identity guesses: %s', message => {
    expect(assessTeachingRequest(message, [user(naturalRoster)]).intakeAuthorization).toBeUndefined();
  });
  it('preserves ordered mixed-grade groups, the second student price, and the latest local exclusions', () => {
    const roster = '添加六个学生甲、乙、林黎、林梨、丙、丁，前两人是高一，另四人高三；第二人9月20日缴10次，每次260元；第二人上过五次课，每周六10-12上课，另四人每周日14-16上课。';
    expect(assessCompositeStudentIntake(roster)).toMatchObject({ students: [
      { name: '甲', grade: '高一' }, { name: '乙', grade: '高一', unitPriceCents: 26000 },
      { name: '林黎', grade: '高三' }, { name: '林梨', grade: '高三' }, { name: '丙', grade: '高三' }, { name: '丁', grade: '高三' },
    ], writes: expect.arrayContaining(['payments.create.prepare', 'scheduling.prepare', 'lessons.backfillGroupComplete.prepare', 'students.unitPrice.prepare']) });
    const scoped = assessCompositeStudentIntake('不处理第一人；排除林黎和林梨；继续', [user(roster), assistant('请核对完整安排。')]);
    expect(scoped).toMatchObject({ source: 'continuation', students: [
      { name: '乙', grade: '高一', unitPriceCents: 26000 }, { name: '丙', grade: '高三' }, { name: '丁', grade: '高三' },
    ], writes: expect.arrayContaining(['payments.create.prepare', 'scheduling.prepare', 'lessons.backfillGroupComplete.prepare', 'students.unitPrice.prepare']) });
    expect(scoped?.students.map(student => student.name)).not.toContain('甲');
    expect(scoped?.students.map(student => student.name)).not.toContain('林黎');
    expect(scoped?.students.map(student => student.name)).not.toContain('林梨');
    const guessed = assessCompositeStudentIntake('不处理第一人；排除林黎和林梨；继续', [user(roster), assistant('助手猜测甲是第二人，乙是第一人。')]);
    expect(guessed).toEqual(scoped);
    expect(assessTeachingRequest('不处理第一人；排除林黎和林梨；继续', [user(roster), assistant('助手猜测甲是第二人，乙是第一人。')]).intakeAuthorization)
      .toEqual(assessTeachingRequest('不处理第一人；排除林黎和林梨；继续', [user(roster), assistant('请核对完整安排。')]).intakeAuthorization);
  });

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

  it.each([
    '前面那条信息你再处理一遍',
    '请把前面那条消息再处理一次',
    '重新处理刚才这条消息',
    '按上面重新办理',
    '重试刚才全部事项',
    '请重试刚才全部事项',
    '再做一次',
  ])('restores the exact proposal scope for a natural retry of an uninterrupted intake: %s', message => {
    const history = [user(original), assistant('当前工具没有 students.create.prepare，无法建档。')];
    expect(assessCompositeStudentIntake(message, history)?.writes).toEqual(allWrites);
    expect(assessTeachingRequest(message, history).writes).toEqual(['students.intake.prepare']);
    expect(assessCompositeStudentIntake(message, [assistant(original)])).toBeNull();
  });

  it('can retry the same natural request twice after old failed assistant replies without using those replies for authority', () => {
    const retry = '前面那条信息你再处理一遍';
    const history = [user(original), assistant('没有建档工具。'), user(retry), assistant('只有其他 prepare 工具。')];
    expect(assessCompositeStudentIntake(retry, history)?.writes).toEqual(allWrites);
    expect(assessTeachingRequest(retry, history).writes).toEqual(['students.intake.prepare']);
    expect(assessCompositeStudentIntake(retry, [user(base), assistant(original), user(retry), assistant('继续所有操作')])?.writes)
      .toEqual(['students.create.prepare']);
  });

  it.each([
    '不要重试刚才全部事项', '前面那条信息你再处理一遍；不要扣课',
    '前面那条信息你再处理一遍；只查余额', '家长说，前面那条信息你再处理一遍',
    '“前面那条信息你再处理一遍”', '前面那条信息你再处理一遍？',
    '前面那条信息你再处理一遍；给另一个学生排课',
  ])('keeps unsafe natural retries outside the intake scope: %s', message => {
    expect(assessCompositeStudentIntake(message, [user(original)])).toBeNull();
  });

  it.each(['取消刚才操作', '只查询课时余额', '新增备忘：明天联系家长', '给另一个学生排课'])('does not retry an old intake across a different user goal: %s', barrier => {
    const history = [user(original), user(barrier), assistant('已处理当前请求。')];
    expect(assessCompositeStudentIntake('前面那条信息你再处理一遍', history)).toBeNull();
  });

  it.each(['只查询课时余额', '继续，只查余额', '不要继续', '取消刚才操作', '继续，新增备忘', '继续，给另一个学生排课', '张三上课日期2026年9月12日', '“继续”'])('does not revive intake on a new goal, cancellation, read or quoted continuation: %s', message => {
    expect(assessCompositeStudentIntake(message, [user(original)])).toBeNull();
  });

  it.each(['只查询课时余额', '取消刚才操作', '新增备忘：明天联系家长', '换个话题'])('does not cross an intervening user scope barrier: %s', barrier => {
    expect(assessCompositeStudentIntake('继续', [user(original), user(barrier)])).toBeNull();
  });
});
