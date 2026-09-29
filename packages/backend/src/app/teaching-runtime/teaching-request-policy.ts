/** Current-turn scope. History supplies facts, never permission to revive old writes. */
type Turn = { role: 'user' | 'assistant'; content: string };
export interface TeachingRequestPolicy { reply: string | null; writes: readonly string[] }
const SCOPE_REPLY = '目前我可以帮助管理学生、课程、课时、缴费记录、家长反馈和待办。课件或讲稿生成、通用学科问答、投资建议及通用编程暂不在范围内。本次没有修改教学资料，也没有继续之前的任务。';
const FOLLOW_UP = /^(?:继续|好的?|对的?|可以|确认|就这样|按这个|还是|改成|改为|补充|时间是|地点是|名单是|周[一二三四五六日天]|星期[一二三四五六日天]|上午|下午|晚上|\d{1,4}[-/:年月])|(?:还是那个孩子)$/u;
const RECORD_REQUEST = /^(?:请|帮我|麻烦)?(?:记一条|记个|记录|添加备忘|新增备忘|提醒我|帮我记|记下|设置提醒)/u;
function unsupported(message: string): boolean {
  if (RECORD_REQUEST.test(message)) return false;
  message = message.split(/[，。；;\n]/u).filter(clause => !/不要|不用|无需|别|停止|不再/u.test(clause)).join('\n');
  return /(?:写|生成|制作|做一[份个套]|出一[份套]|设计).{0,24}(?:ppt|课件|讲稿|教案|试卷|习题|练习题)|(?:推荐|分析|买|预测|投资).{0,16}(?:股票|基金|比特币)|(?:写|生成|调试).{0,20}(?:python|代码|程序)|(?:create|write|generate).{0,24}(?:ppt|lesson plan|code)/iu.test(message);
}
export function assessTeachingRequest(message: string, history: readonly Turn[] = []): TeachingRequestPolicy {
  const current = message.trim();
  if (unsupported(current)) return { reply: SCOPE_REPLY, writes: [] };
  const prior = [...history];
  if (prior.at(-1)?.role === 'user' && prior.at(-1)?.content === message) prior.pop();
  const newGoal = /查|看看|新增|添加|创建|建档|排课|补录|完课|扣课|结算|出勤|备忘|待办|提醒|不要|不用|停止|不再/u.test(current);
  const context: string[] = [];
  const question = [...prior].reverse().find(turn => turn.role === 'assistant')?.content ?? '';
  const gradeReply = /年级/u.test(question) && /(?:高[一二三]|初[一二三]|[一二三四五六七八九]年级)/u.test(current) && current.length < 40;
  if ((FOLLOW_UP.test(current) || gradeReply) && !newGoal) {
    for (const turn of prior.reverse().filter(turn => turn.role === 'user')) {
      if (unsupported(turn.content)) return { reply: SCOPE_REPLY, writes: [] };
      context.unshift(turn.content);
      if (!FOLLOW_UP.test(turn.content) || /新增|排课|补录|完课|扣课|结算|出勤|备忘|提醒|建档/u.test(turn.content)) break;
    }
  }
  const active = [...context, current].join('\n').split(/[，。；;\n]/u)
    .filter(clause => !/不要|不用|无需|别|停止|不再/u.test(clause))
    .filter(clause => !/^(?:请|帮我|可以帮我)?(?:查|看看)/u.test(clause.trim())).join('\n');
  const writes: string[] = [];
  if (/(?:新增|添加|创建|登记).{0,12}学生|建档/u.test(active)) writes.push('students.create');
  const completion = /(?:完课|已上课|(?:已|已经|之前).{0,12}上(?:过|了)?.{0,8}课|实际.{0,8}(?:出勤|上课)|扣(?:减)?课|课时.{0,8}扣|结算)/u.test(active);
  if (completion) writes.push('lessons.backfillComplete.prepare');
  else if (/(?:排课|排期|补录|安排.{0,12}课|准备.{0,12}课程|课程.{0,12}(?:改|调)|上课时间)/u.test(active)) writes.push('scheduling.prepare');
  if (/(?:备忘|待办|提醒|记一条|记个)/u.test(active)) writes.push('memos.prepare');
  return { reply: null, writes };
}
export function scopedTeachingTools(names: readonly string[], policy: TeachingRequestPolicy): string[] {
  return names.filter(name => !['students.create', 'scheduling.prepare', 'memos.prepare', 'lessons.backfillComplete.prepare'].includes(name) || policy.writes.includes(name));
}
