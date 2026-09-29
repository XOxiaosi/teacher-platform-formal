import { describe, expect, it } from 'vitest';
import { assessTeachingRequest, scopedTeachingTools } from '../../../src/app/teaching-runtime/teaching-request-policy.js';

describe('BUG-001 current request scope', () => {
  const old = [{ role: 'user' as const, content: '补录合成学生两次课程，扣除课时' }];
  it.each(['写一个高一物理第一章的教学ppt讲稿', '帮我生成教案', '推荐明天买什么股票', '帮我写一段 Python 代码'])('declines unsupported new work without inheriting old writes: %s', message => {
    expect(assessTeachingRequest(message, old).reply).toContain('目前');
  });
  it.each(['提醒我明天准备物理PPT', '记一条备忘：写一个物理讲稿', '记录学生说股票跌了心情不好'])('does not confuse recorded material with a generation request: %s', message => {
    expect(assessTeachingRequest(message, old).reply).toBeNull();
  });
  it('blocks old scheduling and memo authority after a new balance question', () => {
    const policy = assessTeachingRequest('查一下合成乙还剩几次课', old);
    expect(scopedTeachingTools(['students.list', 'students.balance', 'scheduling.prepare', 'memos.prepare'], policy)).toEqual(['students.list', 'students.balance']);
  });
  it('continues an explicit schedule detail but never substitutes a memo', () => {
    const policy = assessTeachingRequest('周六上午10:00到12:00，还是那个孩子', old);
    expect(scopedTeachingTools(['scheduling.prepare', 'memos.prepare'], policy)).toEqual(['scheduling.prepare']);
  });
  it('does not jump across an intervening unsupported topic on a bare continuation', () => {
    expect(assessTeachingRequest('继续', [...old, { role: 'user', content: '帮我生成教案' }]).reply).toContain('目前');
  });
  it.each(['可以帮我查一下余额吗', '不要排课，只查询余额', '停止补录，查一下今天的课表', '查看之前的备忘', '查询排课'])('does not inherit cancelled write authority: %s', message => {
    expect(assessTeachingRequest(message, old).writes).toEqual([]);
  });
  it('does not reject a supported query because an unsupported action was explicitly negated', () => {
    expect(assessTeachingRequest('不要写PPT，只查余额', old)).toEqual({ reply: null, writes: [] });
  });
  it('retains a schedule goal through consecutive missing-detail replies', () => {
    const history = [...old, { role: 'user' as const, content: '周六上午' }, { role: 'assistant' as const, content: '几点结束？' }];
    expect(assessTeachingRequest('10:00到12:00', history).writes).toEqual(['scheduling.prepare']);
  });
  it('uses a requested grade detail to continue explicitly authorized student creation', () => {
    expect(assessTeachingRequest('合成甲，高一', [{ role: 'user', content: '新增学生' },
      { role: 'assistant', content: '学生姓名和年级是什么？' }]).writes).toEqual(['students.create']);
  });
  it('routes explicit historical attendance and deductions only to the completion proposal', () => {
    const policy = assessTeachingRequest('朱翔两次课实际已出勤，请补录完课并扣减 2 次课时', []);
    expect(scopedTeachingTools([
      'students.list', 'students.balance', 'scheduling.prepare', 'memos.prepare', 'lessons.backfillComplete.prepare',
    ], policy)).toEqual(['students.list', 'students.balance', 'lessons.backfillComplete.prepare']);
  });
  it('recognizes a natural-language statement that the student already attended past lessons', () => {
    const policy = assessTeachingRequest('朱翔爸爸刚刚缴费了十五次课，但是之前已经上了两次课，九月第二周周六和第四周周六上午10-12，是小班课，目前只有他一个孩子', []);
    expect(scopedTeachingTools([
      'students.list', 'students.balance', 'scheduling.prepare', 'memos.prepare', 'lessons.backfillComplete.prepare',
    ], policy)).toEqual(['students.list', 'students.balance', 'lessons.backfillComplete.prepare']);
  });
  it('keeps the historical completion tool available when the teacher replies 对的 to the confirmation turn', () => {
    const history = [
      { role: 'user' as const, content: '朱翔爸爸刚刚缴费了十五次课，但是之前已经上了两次课，九月第二周周六和第四周周六上午10-12，是小班课，目前只有他一个孩子' },
      { role: 'assistant' as const, content: '已准备补录两次完课并扣 2 次的确认卡，请核对。' },
    ];
    const policy = assessTeachingRequest('对的', history);
    expect(scopedTeachingTools([
      'students.list', 'students.balance', 'scheduling.prepare', 'memos.prepare', 'lessons.backfillComplete.prepare',
    ], policy)).toEqual(['students.list', 'students.balance', 'lessons.backfillComplete.prepare']);
  });
  it.each([
    '还有个学生合成乙要建档，加入已有已完成小班并记录出勤，只记出勤不扣课',
    '新建学生合成乙，补录三次历史小班课并加入已有课程，零扣课',
  ])('routes a new group member through one zero-deduction proposal: %s', message => {
    const policy = assessTeachingRequest(message, []);
    expect(scopedTeachingTools([
      'students.list', 'students.create', 'scheduling.prepare', 'memos.prepare',
      'lessons.backfillComplete.prepare', 'lessons.backfillMemberZero.prepare',
    ], policy)).toEqual(['students.list', 'lessons.backfillMemberZero.prepare']);
  });
  it('does not make a direct student write while zero-deduction details are still missing', () => {
    const policy = assessTeachingRequest('还有个学生要加入之前的小班课并出勤', []);
    expect(policy.writes).toEqual(['lessons.backfillMemberZero.prepare']);
  });
});
