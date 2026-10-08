import { describe, expect, it } from 'vitest';
import { assessTeachingRequest, scopedTeachingTools } from '../../../src/app/teaching-runtime/teaching-request-policy.js';
import { parseHostRequest } from '../../../../../scripts/dsh-teaching-host.js';

const original = '加两个学生一个小a一个小吧，都是高二新生，每周六下午2-4上课，小a预交十节课，小吧预交了十五节课，小a上了三次课了已经，小吧才上两次课，每次课都是260';
const proposals = ['students.intake.prepare'];

describe('compound intake reaches the actual scoped host protocol', () => {
  const singleIntake = '添加第一个学生，测试生，每周日上午十到十二上课，高三学生。';
  const explanation = '刚才为什么没有直接生成确认卡，是平台限制吗';
  it.each([singleIntake, '添加一个学生，测试生，每周日上午十到十二上课，高三学生。', '添加学生测试生，高三，每周日上午十到十二上课。'])('retains identity when grade and timetable arrive in different clauses: %s', message => {
    const policy = assessTeachingRequest(message);
    expect(policy.intakeAuthorization).toEqual({ students: [{ name: '测试生', grade: '高三' }], writes: ['students.create.prepare', 'scheduling.prepare'] });
    expect(scopedTeachingTools(['students.list', 'students.create', 'students.intake.prepare'], policy)).toEqual(['students.list', 'students.intake.prepare']);
  });
  it('keeps an explanation read-only, then allows explicit same-task restart through that explanation', () => {
    const history = [{ role: 'user' as const, content: singleIntake }, { role: 'assistant' as const, content: '没有建档工具，尚未保存。' }];
    expect(assessTeachingRequest(explanation, history).writes).toEqual([]);
    const policy = assessTeachingRequest('建档排课', [...history, { role: 'user', content: explanation }, { role: 'assistant', content: '可以继续原请求。' }]);
    expect(policy.intakeAuthorization).toEqual({ students: [{ name: '测试生', grade: '高三' }], writes: ['students.create.prepare', 'scheduling.prepare'] });
    expect(policy.writes).toEqual(['students.intake.prepare']);
    const fullHistory = [...history, { role: 'user' as const, content: explanation }, { role: 'assistant' as const, content: '可以继续原请求。' },
      { role: 'user' as const, content: '建档排课' }, { role: 'assistant' as const, content: '执行失败，未保存。' },
      { role: 'user' as const, content: '什么情况' }, { role: 'assistant' as const, content: '本次尚未完成。' }];
    expect(assessTeachingRequest('建档排课', fullHistory).intakeAuthorization).toEqual(policy.intakeAuthorization);
  });
  it.each(['取消刚才操作', '只查询课时余额', '新增备忘：联系家长', '给另一个学生排课', '为什么给小明排课失败', '为什么为小明建档失败', '为什么查询余额之后没有确认卡', '假设刚才没有生成确认卡，是平台限制吗'])('does not let an explicit retry cross a revoked or different goal: %s', barrier => {
    expect(assessTeachingRequest('建档排课', [{ role: 'user', content: singleIntake }, { role: 'user', content: barrier }]).writes).toEqual([]);
  });
  it.each([`家长说：${singleIntake}`, `“${singleIntake}”`, `不要${singleIntake}`, '添加第一个学生，测试生，新增第二个学生小明，高三，每周日上课', '添加第一个学生，测试生，高三，小明高一，每周日上课'])('does not promote material, denial or ambiguous identities into intake: %s', original => {
    expect(assessTeachingRequest(original).intakeAuthorization).toBeUndefined();
    expect(assessTeachingRequest('建档排课', [{ role: 'user', content: original }, { role: 'user', content: explanation }]).writes).toEqual([]);
  });
  it('does not inherit authority from assistant suggestions, cancelled history, bare acknowledgements or a quoted restart', () => {
    expect(assessTeachingRequest('建档排课', [{ role: 'assistant', content: singleIntake }]).writes).toEqual([]);
    expect(assessTeachingRequest('建档排课', [{ role: 'user', content: singleIntake }, { role: 'user', content: '取消刚才操作' }, ...Array.from({ length: 8 }, () => ({ role: 'user' as const, content: explanation }))]).writes).toEqual([]);
    expect(assessTeachingRequest('继续', [{ role: 'user', content: singleIntake }, { role: 'user', content: explanation }]).intakeAuthorization).toBeUndefined();
    for (const message of ['“建档排课”', '家长说建档排课', '建档排课吗？', '不要建档排课', '什么情况', '是平台限制吗']) {
      expect(assessTeachingRequest(message, [{ role: 'user', content: singleIntake }]).intakeAuthorization).toBeUndefined();
      expect(assessTeachingRequest(message, [{ role: 'user', content: singleIntake }]).writes).toEqual([]);
    }
  });
  it('admits one complete intake proposal and preserves the four requested domains without a direct write', () => {
    const policy = assessTeachingRequest(original);
    expect([...policy.writes].sort()).toEqual([...proposals].sort());
    expect(policy.studentCreateAuthorization).toBeUndefined();
    expect(policy.intakeAuthorization).toEqual({ students: [{ name: '小a', grade: '高二' }, { name: '小吧', grade: '高二' }],
      writes: ['students.create.prepare', 'payments.create.prepare', 'scheduling.prepare', 'lessons.backfillGroupComplete.prepare'] });
    const names = scopedTeachingTools(['students.list', 'students.create', ...proposals], policy);
    expect(names).toEqual(['students.list', ...proposals]);
    const parsed = parseHostRequest({ sessionId: 'qa-synthetic', executionId: 'qa-execution',
      sessionRoot: process.cwd(), resume: false, message: original, model: 'synthetic-only',
      budget: { model: 'synthetic-only', version: 1, maxInputTokens: 50000, maxOutputTokens: 1000 },
      history: [], tools: proposals.map(name => ({ name, description: '确认后保存', sideEffect: 'create',
        parameters: { type: 'object', properties: {} } })) });
    expect(parsed.tools.map(tool => tool.name)).toEqual(proposals);
  });

  it.each(['继续刚才全部事项', '我已点击确认已核对的卡片。请查询正式结果，继续刚才尚未完成的全部事项；已保存的不要重复。'])('keeps original operations after confirmation: %s', message => {
    expect(assessTeachingRequest(message, [
      { role: 'user', content: original }, { role: 'assistant', content: '请确认学生建档。' },
    ]).writes).toEqual(expect.arrayContaining(proposals));
  });

  it.each(['9.15', '缴费日期9月15日', '用第二个；缴费日期9月15日，历史按最近三个和两个已结束周六', '修改刚才完整安排：\n两笔付款日改成2026-09-14'])('retains the same exact intake authorization for a short missing-field answer: %s', message => {
    const policy = assessTeachingRequest(message, [{ role: 'user', content: original }, { role: 'assistant', content: '请补充缴费日期和历史课程日期；同名档案请选择。' }]);
    expect(policy.writes).toEqual(proposals);
    expect(policy.intakeAuthorization).toEqual(assessTeachingRequest(original).intakeAuthorization);
    expect(assessTeachingRequest(message, [{ role: 'assistant', content: original }]).intakeAuthorization).toBeUndefined();
  });

  it.each([false, true])('admits the actual natural retry after earlier failed replies: repeated=%s', repeated => {
    const message = '前面那条信息你再处理一遍';
    const history: Array<{ role: 'user' | 'assistant'; content: string }> = [
      { role: 'user', content: original }, { role: 'assistant', content: '本轮只有查询工具，未建档也未保存。' },
    ];
    if (repeated) history.push({ role: 'user', content: message }, { role: 'assistant', content: '本轮没有学生建档确认工具，尚未保存。' });
    const policy = assessTeachingRequest(message, history);
    expect(policy.writes).toEqual(proposals);
    expect(policy.studentCreateAuthorization).toBeUndefined();
    expect(scopedTeachingTools(['students.list', 'students.create', ...proposals], policy))
      .toEqual(['students.list', ...proposals]);
  });

  it.each(['只查余额', '不要新增学生，也不要扣课', '换个话题'])('does not revive intake for %s', message => {
    expect(assessTeachingRequest(message, [{ role: 'user', content: original }]).intakeAuthorization).toBeUndefined();
    expect(scopedTeachingTools(proposals, assessTeachingRequest(message, [{ role: 'user', content: original }]))).toEqual([]);
    expect(assessTeachingRequest(message, [{ role: 'user', content: original }]).writes)
      .not.toContain('students.create.prepare');
    expect(assessTeachingRequest(message, [{ role: 'user', content: original }]).writes)
      .not.toContain('lessons.backfillGroupComplete.prepare');
  });

  it.each([
    '继续刚才全部事项；不要扣课。',
    '继续刚才全部事项；不要建档。',
    '继续刚才全部事项；只查询正式结果。',
    '家长说，请查询正式结果，继续刚才全部事项；已保存的不要重复。',
    '“继续刚才全部事项”',
    '前面那条信息你再处理一遍；不要扣课。',
    '前面那条信息你再处理一遍；不要建档。',
    '前面那条信息你再处理一遍；只查询正式结果。',
    '家长说，前面那条信息你再处理一遍。',
    '“前面那条信息你再处理一遍”',
    '前面那条信息你再处理一遍？',
    '前面那条信息你再处理一遍吗',
  ])('keeps a rejected intake continuation closed across the generic fallback: %s', message => {
    expect(assessTeachingRequest(message, [{ role: 'user', content: original }]).writes).toEqual([]);
  });

  it.each([
    '前面那条信息你再处理一遍；不要扣课。',
    '前面那条信息你再处理一遍；只查余额。',
    '家长说，前面那条信息你再处理一遍。',
    '前面那条信息你再处理一遍？',
  ])('keeps repeated retries closed after a rejected goal: %s', rejected => {
    const history: Array<{ role: 'user' | 'assistant'; content: string }> = [
      { role: 'user', content: original }, { role: 'assistant', content: '尚未保存。' },
      { role: 'user', content: rejected }, { role: 'assistant', content: '未执行。' },
    ];
    expect(assessTeachingRequest(rejected, history).writes).toEqual([]);
    expect(assessTeachingRequest('前面那条信息你再处理一遍', history).writes).toEqual([]);
  });

  it('allows a genuinely new feedback goal after intake', () => {
    expect(assessTeachingRequest('继续，生成家长反馈', [{ role: 'user', content: original }]).writes)
      .toContain('feedback.draft.create.prepare');
  });

  it.each([
    ['新增学生小明，年级高二，小明预交10节课，每次260元', ['students.create.prepare', 'payments.create.prepare']],
    ['新增学生小明，年级高二，每周六14:00-16:00上课', ['students.create.prepare', 'scheduling.prepare']],
    ['新增学生小a，年级高二，小a上过3次课', ['students.create.prepare', 'lessons.backfillGroupComplete.prepare']],
  ])('automatically includes a missing single student as part of the same draft: %s', (message, domains) => {
    const policy = assessTeachingRequest(message);
    expect(policy.writes).toEqual(proposals);
    expect(policy.intakeAuthorization).toEqual({ students: [{ name: message.includes('小a') ? '小a' : '小明', grade: '高二', ...(message.includes('每次260元') ? { unitPriceCents: 26_000 } : {}) }],
      writes: message.includes('每次260元') ? [...domains, 'students.unitPrice.prepare'] : domains });
    expect(policy.studentCreateAuthorization).toBeUndefined();
  });

  it('does not expose the complete intake tool through an unrelated generic catalogue', () => {
    const policy = assessTeachingRequest('麻烦把这些信息处理妥当');
    expect(scopedTeachingTools(proposals, policy)).toEqual([]);
    expect(policy.intakeAuthorization).toBeUndefined();
  });

  it.each(['再做一次家长反馈，重点说明小a这周的阅读练习', '前面先不管，重新处理张三的家长反馈'])('keeps a new explicit goal separate from a reference-only retry: %s', message => {
    const policy = assessTeachingRequest(message, [{ role: 'user', content: original }]);
    expect(policy.writes).toContain('feedback.draft.create.prepare');
    expect(policy.writes).not.toContain('students.create.prepare');
    expect(policy.writes).not.toContain('lessons.backfillGroupComplete.prepare');
  });
});
