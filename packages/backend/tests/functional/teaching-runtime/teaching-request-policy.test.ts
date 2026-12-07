import { describe, expect, it } from 'vitest';
import { assessTeachingRequest, scopedTeachingTools, unsupportedTeachingReply } from '../../../src/app/teaching-runtime/teaching-request-policy.js';

it('rejects a standalone programming request without hiding a valid teaching request', () => {
  expect(unsupportedTeachingReply('帮我写一段爬取网站数据的通用 Python 程序，要求能运行。')).toContain('通用编程暂不在范围内');
  expect(unsupportedTeachingReply('帮我写 Python 程序，另外给王浩然排课。')).toBeNull();
  expect(unsupportedTeachingReply('写一份练习题草稿并保存。')).toBeNull();
});

describe('BUG-001 current request scope', () => {
  const savedIntake = [
    { role: 'user' as const, content: '添加第一个学生，测试生，每周日上午十到十二上课，高三学生。' },
    { role: 'assistant' as const, content: '已确认保存学生与从十月十一日开始的每周日课程。' },
  ];
  it.each([
    '刚才那个学生国庆十月246上了三次课，早上10-12',
    '测试生十月2、4、6日上过三次课，早上10-12',
    '测试生已经上了3堂课',
    '测试生上过两节课',
    '测试生上完了三次课',
    '测试生完成了三节课',
    '测试生已经完成三节课',
  ])('opens only historical completion for a new attendance statement after saved intake: %s', message => {
    const policy = assessTeachingRequest(message, savedIntake);
    expect(policy.writes).toEqual(['lessons.backfillComplete.prepare']);
    expect(policy.intakeAuthorization).toBeUndefined();
    expect(scopedTeachingTools(['students.list', 'students.intake.prepare', 'students.create',
      'scheduling.prepare', 'payments.create.prepare', 'lessons.complete.prepare', 'lessons.backfillComplete.prepare'], policy))
      .toEqual(['students.list', 'lessons.backfillComplete.prepare']);
  });
  it.each([
    '刚才那个学生国庆上了三次课吗？',
    '查一下刚才那个学生国庆上了三次课的记录',
    '测试生没有上过三次课',
    '测试生没上过三次课',
    '如果测试生上了三次课，余额是多少',
    '假设测试生上了三次课',
    '测试生可能上了三次课',
    '家长说测试生上了三次课',
    '家长说，测试生上了三次课',
    '“测试生上了三次课”',
    '不要补录，测试生上了三次课',
    '测试生上了三次课，先不保存',
  ])('does not turn questions, denial or quoted past attendance into write authority: %s', message => {
    expect(assessTeachingRequest(message, savedIntake).writes).toEqual([]);
    const rejectedHistory = [...savedIntake, { role: 'user' as const, content: message },
      { role: 'assistant' as const, content: '了解。' }];
    for (const continuation of ['继续', '对的', '10:00到12:00']) {
      expect(assessTeachingRequest(continuation, rejectedHistory).writes).toEqual([]);
    }
  });
  it('does not offer a deducting historical proposal when the new statement explicitly requests zero deduction', () => {
    const policy = assessTeachingRequest('刚才那个学生上了三次课，只记录出勤不扣课', savedIntake);
    expect(policy.writes).not.toContain('lessons.backfillComplete.prepare');
    expect(policy.writes).not.toContain('lessons.complete.prepare');
    expect(policy.intakeAuthorization).toBeUndefined();
  });
  it.each(['继续', '对的', '10:00到12:00'])('continues the newest attendance goal without reopening saved intake: %s', message => {
    const history = [...savedIntake, { role: 'user' as const, content: '测试生十月2、4、6日上过三次课，早上10-12' },
      { role: 'assistant' as const, content: '请核对三堂历史补录确认卡。' }];
    const policy = assessTeachingRequest(message, history);
    expect(policy.writes).toEqual(['lessons.backfillComplete.prepare']);
    expect(policy.intakeAuthorization).toBeUndefined();
  });
  it.each(['不要补录，只查余额', '查另一个学生的余额', '取消刚才所有操作'])('does not revive attendance or intake across a cancellation or new object query: %s', barrier => {
    const history = [...savedIntake, { role: 'user' as const, content: '测试生十月2、4、6日上过三次课，早上10-12' },
      { role: 'user' as const, content: barrier }];
    expect(assessTeachingRequest('继续', history).writes).toEqual([]);
  });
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
    expect(assessTeachingRequest('不要写PPT，只查余额', old)).toEqual({ reply: null, writes: [], explicitWrites: [] });
  });
  it.each(['小明周六的课程时间改为10点', '为小明调一下上课时间'])('discovers rescheduling instead of a new course for an existing time change: %s', message => {
    expect(assessTeachingRequest(message, []).writes).toEqual(['scheduling.reschedule.prepare']);
  });
  it('does not offer a time-change proposal for a read-only question', () => {
    expect(assessTeachingRequest('告诉我小明课程时间是否改为10点', old).writes).toEqual([]);
  });
  it('retains a schedule goal through consecutive missing-detail replies', () => {
    const history = [...old, { role: 'user' as const, content: '周六上午' }, { role: 'assistant' as const, content: '几点结束？' }];
    expect(assessTeachingRequest('10:00到12:00', history).writes).toEqual(['scheduling.prepare']);
  });
  it('uses the teacher-provided grade to finish a direct student request awaiting that detail', () => {
    const policy = assessTeachingRequest('高一', [{ role: 'user', content: '新增学生小明' },
      { role: 'assistant', content: '请补充学生年级' }]);
    expect(policy.writes).toEqual(['students.create.prepare']);
    expect(policy.studentCreateAuthorization).toEqual({ name: '小明', grade: '高一' });
  });
  it.each([
    '新增学生：合成新生，年级初二',
    '请帮我新建学生姓名：合成新生，初二',
    '添加一个新学生合成新生，年级是高一',
    '我想新增学生合成新生，年级初二',
  ])('routes an explicit new-student request through the confirmed student proposal: %s', message => {
    const policy = assessTeachingRequest(message);
    expect(policy.writes).toEqual(['students.create.prepare']);
    expect(policy.studentCreateAuthorization).toBeDefined();
    expect(scopedTeachingTools(['students.list', 'students.create', 'students.create.prepare'], policy))
      .toEqual(['students.list', 'students.create.prepare']);
  });
  it.each([
    '新增学生小明并加课，年级高一',
    '新增学生小明并补课，年级高一',
    '新增学生小明同时加课，年级高一',
    '新增学生小明再加课，年级高一',
    '新增学生小明并加一节课，年级高一',
    '新增学生小明并补两节课，年级高一',
    '新增学生小明并加数学课，年级高一',
  ])('does not parse a combined lesson request as an authorized student name: %s', message => {
    const policy = assessTeachingRequest(message);
    expect(policy.writes).not.toContain('students.create');
    expect(policy.studentCreateAuthorization).toBeUndefined();
    expect(scopedTeachingTools(['students.create', 'students.create.prepare'], policy)).toEqual([]);
  });
  it.each([
    '建议新增学生合成新生，年级初二',
    '把家长发来的消息“新增学生合成新生，初二”整理一下',
    '更新合成新生的年级为初二',
    '继续',
    '查合成甲的余额',
  ])('does not grant direct creation from suggestions, source material, edits, history or a topic change: %s', message => {
    const history = [{ role: 'user' as const, content: '新增学生合成新生，年级初二' },
      { role: 'assistant' as const, content: '建议创建合成新生档案。' }];
    const policy = assessTeachingRequest(message, history);
    expect(policy.writes).not.toContain('students.create');
    expect(policy.studentCreateAuthorization).toBeUndefined();
  });
  it.each([
    '不要新增学生小明，年级高一',
    '我不想新增学生小明，年级高一',
    '暂时不新建学生小明，年级高一',
  ])('does not expose creation proposals for explicitly denied student creation: %s', message => {
    const policy = assessTeachingRequest(message);
    expect(policy.writes).toEqual([]);
    expect(scopedTeachingTools(['students.create', 'students.create.prepare', 'students.updateProfile.prepare'], policy)).toEqual([]);
  });
  it('routes explicit historical attendance and deductions only to the completion proposal', () => {
    const policy = assessTeachingRequest('朱翔两次课实际已出勤，请补录完课并扣减 2 次课时', []);
    expect(scopedTeachingTools([
      'students.list', 'students.balance', 'scheduling.prepare', 'memos.prepare', 'lessons.complete.prepare', 'lessons.backfillComplete.prepare',
    ], policy)).toEqual(['students.list', 'students.balance', 'lessons.backfillComplete.prepare']);
  });
  it.each([
    '确认现有待上课日程已经上完，逐人核对出勤和扣课',
    '小明今天的课程已经上完了，按实际出勤确认扣 1 次',
    '这节课已经上完了',
    '确认现有排课已完成',
    '完课这节课，出勤学生扣 0 次',
  ])('routes ordinary scheduled completion to its per-student confirmation proposal: %s', message => {
    const policy = assessTeachingRequest(message);
    expect(scopedTeachingTools([
      'students.list', 'students.balance', 'scheduling.prepare', 'memos.prepare', 'lessons.complete.prepare', 'lessons.backfillComplete.prepare',
    ], policy)).toEqual(['students.list', 'students.balance', 'lessons.complete.prepare']);
  });
  it.each(['这节课已经上完了吗？', '现有排课完成了吗'])('does not offer a write proposal for a completion status question: %s', message => {
    expect(assessTeachingRequest(message).writes).toEqual([]);
  });
  it.each([
    '把这节课原来记成缺勤的课次更正为出勤',
    '上一节的出勤状态改成缺勤，原因是请假',
  ])('routes an attendance correction to its own confirmation proposal: %s', message => {
    expect(assessTeachingRequest(message).writes).toEqual(['lessons.statusCorrection.prepare']);
  });
  it('recognizes a natural-language statement that the student already attended past lessons', () => {
    const policy = assessTeachingRequest('朱翔爸爸刚刚缴费了十五次课，但是之前已经上了两次课，九月第二周周六和第四周周六上午10-12，是小班课，目前只有他一个孩子', []);
    expect(scopedTeachingTools([
      'students.list', 'students.balance', 'scheduling.prepare', 'memos.prepare', 'lessons.complete.prepare', 'lessons.backfillComplete.prepare',
    ], policy)).toEqual(['students.list', 'students.balance', 'lessons.backfillComplete.prepare']);
  });
  it('keeps the historical completion tool available when the teacher replies 对的 to the confirmation turn', () => {
    const history = [
      { role: 'user' as const, content: '朱翔爸爸刚刚缴费了十五次课，但是之前已经上了两次课，九月第二周周六和第四周周六上午10-12，是小班课，目前只有他一个孩子' },
      { role: 'assistant' as const, content: '已准备补录两次完课并扣 2 次的确认卡，请核对。' },
    ];
    const policy = assessTeachingRequest('对的', history);
    expect(scopedTeachingTools([
      'students.list', 'students.balance', 'scheduling.prepare', 'memos.prepare', 'lessons.complete.prepare', 'lessons.backfillComplete.prepare',
    ], policy)).toEqual(['students.list', 'students.balance', 'lessons.backfillComplete.prepare']);
  });
  it.each([
    '还有个学生合成乙要建档，加入已有已完成小班并记录出勤，只记出勤不扣课',
    '新建学生合成乙，补录三次历史小班课并加入已有课程，零扣课',
  ])('routes a new group member through one zero-deduction proposal: %s', message => {
    const policy = assessTeachingRequest(message, []);
    expect(scopedTeachingTools([
      'students.list', 'students.create.prepare', 'scheduling.prepare', 'memos.prepare',
      'lessons.backfillComplete.prepare', 'lessons.backfillMemberZero.prepare',
    ], policy)).toEqual(['students.list', 'lessons.backfillMemberZero.prepare']);
    expect(policy.writes).not.toContain('students.create');
  });
  it('withholds group backfill proposals until the teacher explicitly says no lesson deduction', () => {
    for (const message of [
      '还有个学生要加入之前的小班课并出勤',
      '还有个学生小明要建档，加入已有历史小班补录出勤',
      '还有个学生小明要加入已有历史小班补录出勤，“只记出勤不扣课”',
      '还有个学生小明加入已有历史小班补录出勤，第一节不扣课，第二节扣一次',
      '还有个学生小明加入已有历史小班补录出勤，第一节不扣课，第二节扣两次',
      '还有个学生小明加入已有历史小班补录出勤，第一节不扣课，第二节扣了两次',
      '还有个学生小明加入已有历史小班补录出勤，第一节不扣课，第二节扣掉两次',
      '还有个学生小明加入已有历史小班补录出勤，第一节不扣课，第二节扣除两次',
      '还有个学生小明加入已有历史小班补录出勤，第一节不扣课，第二节要扣除2课时',
      '还有个学生小明加入已有历史小班补录出勤，第一节不扣课，第二节扣去两次',
      '还有个学生小明加入已有历史小班补录出勤，只记出勤但扣课一次',
      '还有个学生小明加入已有历史小班补录出勤，是否不扣课？',
    ]) {
      const policy = assessTeachingRequest(message, []);
      expect(policy.writes).toEqual([]);
      expect(scopedTeachingTools(['lessons.backfillMemberZero.prepare', 'students.create.prepare', 'scheduling.prepare'], policy)).toEqual([]);
    }
  });
  it('keeps the same historical group task when the teacher says 加学生、加课、补录', () => {
    const history = [
      { role: 'user' as const, content: '还有个学生周璐冰，高一，加入朱翔的三次历史小班，只记出勤不扣课' },
      { role: 'assistant' as const, content: '请说明三次课的日期与时间。' },
      { role: 'user' as const, content: '9月第一周、第二周、第四周周六上午10点到12点' },
      { role: 'assistant' as const, content: '已核对课表。' },
    ];
    const current = '这节课的原定日期是每周六的上午十点到12点，周璐冰同学他9月的第一周就已经来了，朱翔是第二周才来的，你直接加学生、加课、补录';
    expect(assessTeachingRequest(current, history).writes).toEqual(['lessons.backfillMemberZero.prepare']);
    expect(assessTeachingRequest('这节课不要补录，只查朱翔余额', history).writes).toEqual([]);
  });
  it('does not revive an old group write through an unrelated intervening request', () => {
    const history = [
      { role: 'user' as const, content: '还有个学生合成乙，高一，加入已有小班并补录出勤，不扣课' },
      { role: 'assistant' as const, content: '请补充日期。' },
      { role: 'user' as const, content: '查一下合成甲的余额' },
      { role: 'assistant' as const, content: '余额 13 次。' },
    ];
    expect(assessTeachingRequest('这节课直接加学生、补录', history).writes).toEqual([]);
  });
  it('carries a group task whose student, grade, attendance and zero deduction arrived in separate turns', () => {
    const history = [
      { role: 'user' as const, content: '还有个学生周璐冰，需要建档' },
      { role: 'assistant' as const, content: '她读哪个年级？' },
      { role: 'user' as const, content: '高一' },
      { role: 'assistant' as const, content: '要加入哪几节课？' },
      { role: 'user' as const, content: '加入朱翔已有的历史小班，补录三次出勤，只记出勤不扣课' },
      { role: 'assistant' as const, content: '请补时间。' },
      { role: 'user' as const, content: '九月第一、第二、第四周周六上午十点到十二点' },
      { role: 'assistant' as const, content: '已核对时间。' },
    ];
    const current = '这节课的原定日期是每周六的上午十点到12点，你直接加学生、加课、补录';
    expect(assessTeachingRequest(current, history).writes).toEqual(['lessons.backfillMemberZero.prepare']);
  });
  it('scopes newly exposed data proposals to the teacher current request', () => {
    const names = ['students.list', 'students.records.list', 'students.ledger',
      'students.records.capture.prepare', 'payments.create.prepare', 'students.updateProfile.prepare',
      'feedback.updateContent.prepare'];
    expect(scopedTeachingTools(names, assessTeachingRequest('只查询学生课堂记录和课时流水')))
      .toEqual(['students.list', 'students.records.list', 'students.ledger']);
    expect(scopedTeachingTools(names, assessTeachingRequest('记录小明的课堂观察：今天能独立完成基础题')))
      .toEqual(['students.list', 'students.records.list', 'students.ledger', 'students.records.capture.prepare']);
    expect(scopedTeachingTools(names, assessTeachingRequest('登记小明缴费3900元买15节课')))
      .toEqual(['students.list', 'students.records.list', 'students.ledger', 'payments.create.prepare']);
    expect(assessTeachingRequest('暂停合成甲这个学生').writes).toContain('students.updateStatus.prepare');
    expect(assessTeachingRequest('取消明天这节课程').writes).toContain('scheduling.cancel.prepare');
    expect(assessTeachingRequest('这条待办已完成').writes).toEqual(['memos.updateStatus.prepare']);
  });
  it.each(['测试同学余额还剩多少课时', '测试同学的资料呢', '只核对一下学生资料', '取消刚才的操作', '先不做', '换个话题'])('keeps a read or cancellation closed after an old write: %s', message => {
    expect(assessTeachingRequest(message, old).writes).toEqual([]);
  });
  it('discovers a colloquial new goal without reviving the previous billing task', () => {
    const policy = assessTeachingRequest('把测试同学这次课堂表现整理一段给家长的话', old);
    expect(policy.writes).toContain('feedback.draft.create.prepare');
    expect(policy.writes).not.toContain('lessons.backfillComplete.prepare');
    expect(policy.writes).not.toContain('payments.create.prepare');
    expect(policy.writes).not.toContain('memos.prepare');
  });
  it.each([
    ['暂停每周重复排课规则', 'scheduling.rule.setEnabled.prepare'],
    ['从11月1日起替换每周课程规则', 'scheduling.rule.replaceFrom.prepare'],
    ['结束每周排课规则', 'scheduling.rule.endFrom.prepare'],
    ['恢复这条已取消的课程', 'scheduling.restore.prepare'],
    ['恢复已取消的每周课程', 'scheduling.restore.prepare'],
    ['修改我的教学偏好，表达方式先讲结论', 'teacher.preferences.update.prepare'],
    ['修改材料候选的文字', 'materials.candidates.edit.prepare'],
    ['记录昨晚和家长电话沟通的情况', 'communications.create.prepare'],
    ['暂留这项材料候选', 'materials.candidates.defer.prepare'],
    ['拒绝这项材料候选', 'materials.candidates.reject.prepare'],
    ['把这项材料候选归档给小明', 'materials.candidates.archive.prepare'],
  ])('opens only the matching explicit service or candidate action: %s', (message, capability) => {
    const policy = assessTeachingRequest(message);
    expect(policy.writes).toEqual([capability]);
  });
  it.each(['处理一下重复排课规则', '处理材料候选'])('does not expose specialized management proposals for an ambiguous request: %s', message => {
    const names = ['scheduling.rule.setEnabled.prepare', 'scheduling.rule.replaceFrom.prepare',
      'scheduling.rule.endFrom.prepare', 'scheduling.restore.prepare', 'materials.candidates.edit.prepare',
      'materials.candidates.defer.prepare', 'materials.candidates.reject.prepare', 'materials.candidates.archive.prepare'];
    expect(scopedTeachingTools(names, assessTeachingRequest(message))).toEqual([]);
  });
});
