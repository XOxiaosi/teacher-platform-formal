import { describe, expect, it } from 'vitest';
import { assessTeachingRequest, scopedTeachingTools } from '../../../src/app/teaching-runtime/teaching-request-policy.js';
import { parseHostRequest } from '../../../../../scripts/dsh-teaching-host.js';

const original = '加两个学生一个小a一个小吧，都是高二新生，每周六下午2-4上课，小a预交十节课，小吧预交了十五节课，小a上了三次课了已经，小吧才上两次课，每次课都是260';
const proposals = ['students.intake.prepare'];

describe('compound intake reaches the actual scoped host protocol', () => {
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
    expect(policy.intakeAuthorization).toEqual({ students: [{ name: message.includes('小a') ? '小a' : '小明', grade: '高二' }], writes: domains });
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
