import { describe, expect, it } from 'vitest';
import { assessTeachingRequest, scopedTeachingTools } from '../../../src/app/teaching-runtime/teaching-request-policy.js';
import { parseHostRequest } from '../../../../../scripts/dsh-teaching-host.js';

const original = '加两个学生一个小a一个小吧，都是高二新生，每周六下午2-4上课，小a预交十节课，小吧预交了十五节课，小a上了三次课了已经，小吧才上两次课，每次课都是260';
const proposals = ['students.create.prepare', 'payments.create.prepare', 'scheduling.prepare', 'lessons.backfillGroupComplete.prepare'];

describe('compound intake reaches the actual scoped host protocol', () => {
  it('admits all four requested proposal capabilities without a direct write', () => {
    const policy = assessTeachingRequest(original);
    expect([...policy.writes].sort()).toEqual([...proposals].sort());
    expect(policy.studentCreateAuthorization).toBeUndefined();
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

  it.each(['只查余额', '不要新增学生，也不要扣课', '换个话题'])('does not revive intake for %s', message => {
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
  ])('keeps a rejected intake continuation closed across the generic fallback: %s', message => {
    expect(assessTeachingRequest(message, [{ role: 'user', content: original }]).writes).toEqual([]);
  });

  it('allows a genuinely new feedback goal after intake', () => {
    expect(assessTeachingRequest('继续，生成家长反馈', [{ role: 'user', content: original }]).writes)
      .toContain('feedback.draft.create.prepare');
  });
});
