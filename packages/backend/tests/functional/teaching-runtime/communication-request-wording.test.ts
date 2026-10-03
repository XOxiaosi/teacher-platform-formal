import { describe, expect, it } from 'vitest';
import { assessTeachingRequest } from '../../../src/app/teaching-runtime/teaching-request-policy.js';

describe('explicit communication recording in ordinary wording', () => {
  it.each([
    '登记赵清禾2026年10月3日18:00已发生的电话沟通：家长关注移项出错。请给出待确认卡，勿联系家长。',
    '补录孙知夏2026年10月2日19:30已发生的微信沟通：家长已核对作业。',
    '记录赵清禾2026年10月1日17:00已发生的线下沟通：和家长讨论复习安排。',
    '登记家长沟通：已核对本周作业情况。',
  ])('admits only the confirmation proposal: %s', message => {
    const policy = assessTeachingRequest(message);
    expect(policy.writes).toContain('communications.create.prepare');
    expect(policy.writes).not.toContain('communications.create');
  });

  it('keeps an explicitly requested course alongside a communication proposal', () => {
    const policy = assessTeachingRequest('为张三安排明天10点上课，同时登记张三2026年10月3日18:00的电话沟通。');
    expect(policy.writes).toContain('scheduling.prepare');
    expect(policy.writes).toContain('communications.create.prepare');
  });

  it('does not turn backfilling a communication into course scheduling', () => {
    const policy = assessTeachingRequest('补录孙知夏2026年10月2日19:30已发生的微信沟通：家长已核对作业。');
    expect(policy.writes).toEqual(['communications.create.prepare']);
  });

  it.each([
    '不要登记赵清禾2026年10月3日18:00已发生的电话沟通。',
    '看看赵清禾2026年10月3日18:00的电话沟通记录。',
    '登记电话沟通是什么意思？',
    '家长说“登记赵清禾2026年10月3日18:00已发生的电话沟通”。',
    '转发内容：补录孙知夏2026年10月2日19:30的微信沟通。',
    '请联系赵清禾的家长进行电话沟通。',
  ])('does not authorize a write from reads, denial, source text or contact requests: %s', message => {
    expect(assessTeachingRequest(message).writes).not.toContain('communications.create.prepare');
  });
});
