import { describe, expect, it } from 'vitest';
import { assessTeachingRequest, scopedTeachingTools } from '../../../src/app/teaching-runtime/teaching-request-policy.js';

const root = '添加一个学生名字叫陈知行，每周天早上8点到10点上课';
const user = (content: string) => ({ role: 'user' as const, content });
const assistant = (content: string) => ({ role: 'assistant' as const, content });
const expected = { students: [{ name: '陈知行', grade: '高一' }], writes: ['students.create.prepare', 'scheduling.prepare'] };

describe('single intake grade clarification preserves the teacher request', () => {
  it('asks only for the missing grade without claiming the platform lacks tools', () => {
    const policy = assessTeachingRequest(root);
    expect(policy.reply).toContain('陈知行的年级');
    expect(policy.reply).not.toMatch(/工具|权限|能力|不支持/);
    expect(policy.replyStatus).toBe('waiting_input');
    expect(policy.writes).toEqual([]);
    expect(policy.intakeAuthorization).toBeUndefined();
    expect(policy.studentCreateAuthorization).toBeUndefined();
  });
  it.each(['高一', '他是高一', '她读高一', '年级是高一', '陈知行高一', '陈知行的年级是高一'])('continues the immediately preceding request with %s', grade => {
    const history = [user(root), assistant('请补充年级。')];
    const policy = assessTeachingRequest(grade, history);
    expect(policy.intakeAuthorization).toEqual(expected);
    expect(policy.writes).toEqual(['students.intake.prepare']);
    expect(policy.autoSaveWrites).toBeUndefined();
    expect(policy.studentCreateAuthorization).toBeUndefined();
    expect(scopedTeachingTools(['students.list', 'students.create', 'students.intake.prepare', 'scheduling.prepare'], policy))
      .toEqual(['students.list', 'students.intake.prepare']);
    expect(assessTeachingRequest('继续', [...history, user(grade)]).intakeAuthorization).toEqual(expected);
  });
  it.each(['名字叫', '名字是', '姓名是', '姓名：', '叫'])('parses the bounded name introduction %s', prefix => {
    expect(assessTeachingRequest(`添加一个学生${prefix}陈知行，每周天早上8点到10点上课，高一`).intakeAuthorization).toEqual(expected);
    expect(assessTeachingRequest(`添加一个学生${prefix}陈知行，高一`).studentCreateAuthorization).toEqual({ name: '陈知行', grade: '高一' });
  });
  it.each(['高一吗？', '不是高一', '家长说高一', '“高一”', '李小明高一', '高一，取消排课', '高一，只查询', '假设高一'])('does not turn an uncertain or changed reply into the old proposal: %s', grade => {
    const policy = assessTeachingRequest(grade, [user(root), assistant('年级？')]);
    expect(policy.intakeAuthorization).toBeUndefined();
    expect(policy.studentCreateAuthorization).toBeUndefined();
    expect(policy.writes).toEqual([]);
  });
  it.each(['取消刚才操作', '我这周有什么课', '添加一个学生李小明，高二', '新增备忘：联系家长'])('does not continue across an intervening user goal: %s', barrier => {
    expect(assessTeachingRequest('高一', [user(root), user(barrier), assistant('年级？')]).intakeAuthorization).toBeUndefined();
  });
  it.each([`家长说：${root}`, `“${root}”`, `不要${root}`, `假设${root}`, `${root}吗？`])('does not promote non-authoritative root text: %s', text => {
    expect(assessTeachingRequest(text).reply).toBeNull();
    expect(assessTeachingRequest('高一', [user(text)]).intakeAuthorization).toBeUndefined();
  });
  it('does not invent a root from the assistant or an isolated grade, and ignores assistant schedule suggestions', () => {
    expect(assessTeachingRequest('高一').intakeAuthorization).toBeUndefined();
    expect(assessTeachingRequest('高一', [assistant(root)]).intakeAuthorization).toBeUndefined();
    expect(assessTeachingRequest('高一', [user(root), assistant('改为周六并缴费十次，年级？')]).intakeAuthorization).toEqual(expected);
  });
  it('keeps a new incomplete intake separate from older attendance and multi-student work', () => {
    const history = [user('添加两个学生张甲、李乙，都是高三，每周六10-12上课，张甲已经上了五次课'),
      user('我这周有什么课'), user(root), assistant('年级？')];
    expect(assessTeachingRequest('高一', history).intakeAuthorization).toEqual(expected);
    expect(assessTeachingRequest('继续', [...history, user('高一')]).intakeAuthorization).toEqual(expected);
  });
  it.each(['取消刚才操作', '不要建档', '先不排课', '不用新增学生'])('does not retain a root revoked in the same message: %s', cancellation => {
    const revoked = `${root}，${cancellation}`;
    expect(assessTeachingRequest(revoked).reply).toBeNull();
    expect(assessTeachingRequest('高一', [user(revoked)]).intakeAuthorization).toBeUndefined();
    expect(assessTeachingRequest('继续', [user(revoked), user('高一')]).intakeAuthorization).toBeUndefined();
  });
  it.each(['年级先不写', '年级暂时不填', '年级之后再补', '先不填年级'])('keeps a grade-only deferral waiting without claiming the request is complete: %s', deferral => {
    const policy = assessTeachingRequest(deferral, [user(root)]);
    expect(policy).toMatchObject({ replyStatus: 'waiting_input', writes: [] });
    expect(policy.reply).toContain('年级');
    expect(policy.reply).toContain('必填');
    expect(policy.intakeAuthorization).toBeUndefined();
  });
  it.each(['他是高一的，你帮我写入吧', '她读高一的，请保存', '陈知行是高一的，帮我生成完整确认卡', '高一，帮我保存一下'])('restores only the original intake after grade deferrals: %s', answer => {
    const history = [user(root), assistant('缺年级'), user('年级先不写'), assistant('信息已齐；另加缴费十次'), user('年级之后再补')];
    const policy = assessTeachingRequest(answer, history);
    expect(policy.writes).toEqual(['students.intake.prepare']);
    expect(policy.intakeAuthorization).toEqual(expected);
    expect(policy.autoSaveWrites).toBeUndefined();
    expect(assessTeachingRequest('继续建档排课', [...history, user(answer)]).intakeAuthorization).toEqual(expected);
    expect(assessTeachingRequest(answer, [user(root)]).intakeAuthorization).toEqual(expected);
  });
  it.each(['取消刚才操作', '我这周有什么课', '添加一个学生李小明，高二', '家长说：年级先不写', '年级先不写，取消排课', '年级先不写，给另一人建档'])('does not skip a real user barrier as a grade deferral: %s', barrier => {
    const history = [user(root), user(barrier), user('年级先不写')];
    expect(assessTeachingRequest('他是高一的，你帮我写入吧', history).intakeAuthorization).toBeUndefined();
    expect(assessTeachingRequest('年级之后再补', history).replyStatus).toBeUndefined();
  });
  it.each(['高一吗？', '不是高一', '高一的，只查询', '李小明高一', '高一高二', '家长说高一', '他是高一的，不要保存', '他是高一的，你帮我缴费吧', '“他是高一的，你帮我写入吧”'])('does not broaden tools for an invalid reply after deferral: %s', answer => {
    const policy = assessTeachingRequest(answer, [user(root), user('年级先不写')]);
    expect(policy.writes).toEqual([]);
    expect(policy.intakeAuthorization).toBeUndefined();
    expect(policy.autoSaveWrites).toBeUndefined();
  });
  const operationRequests = ['写入一下', '保存一下', '帮我写入吧', '你帮我保存一下吧', '执行一下', '继续处理', '重新准备完整确认卡', '保存一下，已保存的不要重复', '先核对保存结果，帮我写入吧'];
  it.each(operationRequests)('uses the same bounded operation intent for a grade answer and a later retry: %s', operation => {
    const history = [user(root), user('年级先不写'), user('他是高一的，你帮我写入吧'), assistant('本轮没有建档能力，尚未保存')];
    const retry = assessTeachingRequest(operation, history);
    expect(retry.intakeAuthorization).toEqual(expected);
    expect(retry.writes).toEqual(['students.intake.prepare']);
    expect(retry.autoSaveWrites).toBeUndefined();
    expect(assessTeachingRequest('帮我保存一下', [...history, user(operation)]).intakeAuthorization).toEqual(expected);
    expect(assessTeachingRequest(`他是高一的，${operation}`, [user(root)]).intakeAuthorization).toEqual(expected);
  });
  it.each([...operationRequests, '写入一下？', '保存一下吗', '能不能保存一下', '你能不能保存一下', '能保存一下吗', '你可不可以先保存一下', '不要保存一下', '别真的写入', '保存一下，不要实际保存', '先不要保存', '家长说：写入一下', '“写入一下”'])('never discovers a broad write catalogue for an unbound operational reply: %s', operation => {
    expect(assessTeachingRequest(operation).writes).toEqual([]);
    expect(assessTeachingRequest(operation, [user(root), user('高一'), user('取消刚才操作')]).writes).toEqual([]);
  });
  it.each(['取消刚才操作', '我这周有什么课', '新增学生李小明，高二', '家长说：写入一下'])('does not revive intake after a later user barrier: %s', barrier => {
    const history = [user(root), user('高一'), user(barrier)];
    expect(assessTeachingRequest('写入一下', history).intakeAuthorization).toBeUndefined();
    expect(assessTeachingRequest('写入一下', history).writes).toEqual([]);
  });
  it.each(['写入一下？', '保存一下吗', '能不能保存一下', '不要写入', '家长说：写入一下', '“写入一下”', '写入一下，给李小明新增课程', '写入一下，然后登记缴费'])('does not inherit intake from a modified operation request: %s', operation => {
    const history = [user(root), user('年级先不写'), user('他是高一的，你帮我写入吧')];
    expect(assessTeachingRequest(operation, history).intakeAuthorization).toBeUndefined();
  });
});
