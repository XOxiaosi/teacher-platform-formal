/** Current-turn scope. History supplies facts, never permission to revive old writes. */
import { isTeachingProposal, teachingProposalNames, type TeachingCapabilityDomain } from './teaching-capabilities.js';

type Turn = { role: 'user' | 'assistant'; content: string };
export interface TeachingRequestPolicy { reply: string | null; writes: readonly string[] }
const SCOPE_REPLY = '目前我可以帮助管理学生、课程、课时、缴费记录、家长反馈和待办。课件或讲稿生成、通用学科问答、投资建议及通用编程暂不在范围内。本次没有修改教学资料，也没有继续之前的任务。';
const FOLLOW_UP = /^(?:继续|好的?|对的?|可以|确认|就这样|按这个|还是|改成|改为|补充|时间是|地点是|名单是|周[一二三四五六日天]|星期[一二三四五六日天]|上午|下午|晚上|\d{1,4}[-/:年月])|(?:还是那个孩子)$/u;
const RECORD_REQUEST = /^(?:请|帮我|麻烦)?(?:记一条|记个|记录|添加备忘|新增备忘|提醒我|帮我记|记下|设置提醒)/u;
const READ_REQUEST = /^(?:请|帮我|麻烦|可以帮我)?(?:先|只|仅)?(?:查|看看|看一下|核对|告诉我|解释)|多少|几次|几节|是什么|有没有|是否|为什么|怎么|如何|(?:余额|课表|记录|资料)(?:呢|[？?])$/u;

/** Ordinary wording selects a relevant catalogue, not a hard-coded verb/field
 * combination. If the subject is unclear, DSH can discover the audited proposal
 * capabilities and clarify. This does not admit any business executor. Explicit
 * reads/cancellation remain closed, and memos still require their own request. */
function discoverProposals(active: string): string[] {
  const clauses = active.split(/[，。；;\n]/u).map(value => value.trim()).filter(Boolean);
  const actionable = clauses.filter(clause => !READ_REQUEST.test(clause));
  const request = actionable.join('\n');
  if (!request || /^(?:你好|您好|谢谢|好的?|对的?|可以|继续|确认|就这样|再见)[！!。\s]*$/u.test(request)) return [];
  let domains: TeachingCapabilityDomain[];
  // A parent-facing request stays within feedback even when it mentions a
  // student/lesson. It must not revive an earlier scheduling/payment task.
  if (/家长|反馈|报告/u.test(request)) domains = ['feedback'];
  else if (/备忘|待办|提醒|记一条|记个/u.test(request)) domains = ['memos'];
  else if (/缴费|付款|收款|课时|余额|退款|账/u.test(request)) domains = ['payments'];
  else if (/课程|课表|排期|上课|小班|出勤/u.test(request)) domains = ['scheduling'];
  else if (/课堂|教学记录|作业|成绩|观察|测评/u.test(request)) domains = ['records'];
  else if (/学生|同学|年级|资料|档案|初[一二三]|高[一二三]/u.test(request)) domains = ['students'];
  else domains = ['students', 'scheduling', 'records', 'payments', 'feedback'];
  return teachingProposalNames(domains);
}
function unsupported(message: string): boolean {
  if (RECORD_REQUEST.test(message)) return false;
  message = message.split(/[，。；;\n]/u).filter(clause => !/不要|不用|无需|别|停止|不再/u.test(clause)).join('\n');
  return /(?:写|生成|制作|做一[份个套]|出一[份套]|设计).{0,24}(?:ppt|课件|讲稿|教案|试卷|习题|练习题)|(?:推荐|分析|买|预测|投资).{0,16}(?:股票|基金|比特币)|(?:写|生成|调试).{0,20}(?:python|代码|程序)|(?:create|write|generate).{0,24}(?:ppt|lesson plan|code)/iu.test(message);
}
export function assessTeachingRequest(message: string, history: readonly Turn[] = []): TeachingRequestPolicy {
  const current = message.trim();
  if (unsupported(current)) return { reply: SCOPE_REPLY, writes: [] };
  if (/^(?:请|帮我)?(?:算了|先不做|不做了|取消(?:刚才|之前|上面|这个|这项|所有).{0,12}(?:操作|任务|提案|修改)|换个话题|换一个话题)[。！!\s]*$/u.test(current)) return { reply: null, writes: [] };
  const prior = [...history];
  if (prior.at(-1)?.role === 'user' && prior.at(-1)?.content === message) prior.pop();
  const newGoal = /查|看看|新增|新建|还有.{0,4}学生|加学生|添加|创建|建档|排课|补录|完课|扣课|结算|出勤|备忘|待办|提醒|更新|整理|家长|换个|换一|另外|不要|不用|停止|不再/u.test(current);
  const context: string[] = [];
  const question = [...prior].reverse().find(turn => turn.role === 'assistant')?.content ?? '';
  const gradeReply = /年级/u.test(question) && /(?:高[一二三]|初[一二三]|[一二三四五六七八九]年级)/u.test(current) && current.length < 40;
  // A teacher may restate the requested write while pointing at the same
  // lesson. Keep the earlier facts and authorization in that case, including
  // the grade and explicit zero-deduction rule; a new query or cancellation
  // must never inherit them.
  const explicitContinuation = /这(?:节|些|几|三)次?课|这节课|刚才|上面|之前说的/u.test(current)
    && /(?:直接|加入|加学生|加课|补录|补上|继续)/u.test(current)
    && !/(?:不要|不用|无需|停止|不再|只查|仅查)/u.test(current);
  const groupRoot = /(?:新增|新建|添加|创建|登记|加).{0,12}学生|学生.{0,8}建档|还有.{0,6}学生|另.{0,4}个学生/u;
  const continuation = ((FOLLOW_UP.test(current) || gradeReply) && !newGoal) || explicitContinuation;
  let foundGroupRoot = false;
  if (continuation) {
    for (const turn of [...prior].reverse().filter(turn => turn.role === 'user').slice(0, 8)) {
      if (unsupported(turn.content)) return { reply: SCOPE_REPLY, writes: [] };
      if (explicitContinuation && !groupRoot.test(turn.content)
        && /^(?:请|帮我|可以帮我)?(?:查|看看)|新增备忘|新建备忘|登记缴费|记录缴费|生成家长反馈|写家长反馈|停止|不要|不用/u.test(turn.content.trim())) break;
      context.unshift(turn.content);
      if (groupRoot.test(turn.content)) foundGroupRoot = true;
      if (foundGroupRoot
        || !explicitContinuation && (!FOLLOW_UP.test(turn.content) || /新增|新建|还有.{0,4}学生|排课|补录|完课|扣课|结算|出勤|备忘|提醒|建档/u.test(turn.content))) break;
    }
  }
  if (explicitContinuation && !foundGroupRoot) return { reply: null, writes: [] };
  const combined = [...context, current].join('\n');
  const positiveIntent = combined.split(/[，。；;\n]/u)
    .filter(clause => !/(?:不要|不用|无需|别|停止|不再).{0,8}(?:新增|新建|创建|建档|加入|补录)/u.test(clause)).join('\n');
  const active = combined.split(/[，。；;\n]/u)
    .filter(clause => !/不要|不用|无需|别|停止|不再/u.test(clause))
    .filter(clause => !READ_REQUEST.test(clause.trim())).join('\n');
  const writes: string[] = [];
  const newStudent = /(?:新增|新建|添加|创建|登记|加).{0,12}学生|学生.{0,8}建档|还有.{0,6}学生|另.{0,4}个学生/u.test(positiveIntent);
  const memberAttendance = /(?:小班|已有课程|已有.{0,6}课).{0,60}(?:出勤|上(?:过|了)?课|补录|加入)|(?:出勤|补录|加入).{0,60}(?:小班|已有课程)/u.test(positiveIntent);
  const zeroDeduction = /(?:不|零|0|无需|不用|别).{0,4}扣(?:减)?课|只记出勤|只记录出勤|课时.{0,8}(?:不变|为零)/u.test(combined);
  const batchMember = newStudent && memberAttendance;
  if (batchMember) writes.push('lessons.backfillMemberZero.prepare');
  else if (newStudent) writes.push('students.create.prepare');
  const completion = /(?:完课|已上课|(?:已|已经|之前).{0,12}上(?:过|了)?.{0,8}课|实际.{0,8}(?:出勤|上课)|扣(?:减)?课|课时.{0,8}扣|结算)/u.test(active);
  const reschedule = /(?:课程|上课|排课|排期).{0,20}(?:改|调|挪|推迟|提前|延后)|(?:改期|改课|调整|调一下|挪到|改到|改为|推迟|提前|延后).{0,20}(?:课程|上课|排课|排期|时间|日期|几点|周[一二三四五六日天])/u.test(active);
  if (completion && !batchMember && !zeroDeduction) writes.push('lessons.backfillComplete.prepare');
  else if (!batchMember && !reschedule && /(?:排课|排期|补录|安排.{0,12}课|准备.{0,12}课程|上课时间)/u.test(active)) writes.push('scheduling.prepare');
  const memoEdit = /(?:修改|更正|更新).{0,16}(?:备忘|待办)|(?:备忘|待办).{0,16}(?:修改|更正|更新)/u.test(active);
  const memoStatus = /(?:完成|做完|办完|归档|恢复).{0,12}(?:备忘|待办|提醒)|(?:备忘|待办|提醒).{0,12}(?:完成|做完|办完|归档|恢复)/u.test(active);
  if (!memoEdit && !memoStatus && /(?:备忘|待办|提醒|记一条|记个)/u.test(active)) writes.push('memos.prepare');
  if (/(?:修改|更正|更新|改成).{0,20}(?:学生姓名|年级|学生档案|学生资料)|(?:学生姓名|年级).{0,20}(?:修改|更正|改成)/u.test(active)) writes.push('students.updateProfile.prepare');
  if (/(?:暂停|恢复|结束).{0,12}(?:学生|学籍)|(?:学生|学籍).{0,12}(?:暂停|恢复|结束)/u.test(active)) writes.push('students.updateStatus.prepare');
  if (reschedule && !batchMember) writes.push('scheduling.reschedule.prepare');
  if (/(?:取消|删除).{0,12}(?:课程|日程|排课)|(?:课程|日程|排课).{0,12}(?:取消|删除)/u.test(active)) writes.push('scheduling.cancel.prepare');
  if (/(?:修改|更正|补充).{0,16}(?:教学记录|课后记录|作业记录|课堂记录)|(?:教学记录|课后记录).{0,16}(?:修改|更正|补充)/u.test(active)) writes.push('lessons.updateRecord.prepare');
  const paymentEdit = /(?:修改|更正|改正|调整).{0,16}(?:缴费|付款|购买课时)|(?:缴费|付款).{0,16}(?:修改|更正|改正)/u.test(active);
  if (paymentEdit) writes.push('payments.update.prepare');
  else if (/(?:登记|记录|录入|新增).{0,16}(?:缴费|付款|购买课时)|(?:缴费|付款).{0,16}(?:了|登记|记录)/u.test(active)) writes.push('payments.create.prepare');
  if (/(?:记录|记下|新增|补录).{0,20}(?:学生情况|课堂观察|作业|测评|成绩|学习状态|教学记录|学生记录|跟进)|(?:学生情况|课堂观察|作业|测评|成绩|学习状态|教学记录).{0,20}(?:记录|记下|补录)/u.test(active)) writes.push('students.records.capture.prepare');
  if (memoEdit) writes.push('memos.update.prepare');
  if (memoStatus) writes.push('memos.updateStatus.prepare');
  if (/(?:修改|改写|润色|更正).{0,16}(?:家长反馈|反馈草稿)|(?:家长反馈|反馈草稿).{0,16}(?:修改|改写|润色|更正)/u.test(active)) writes.push('feedback.updateContent.prepare');
  if (/(?:家长反馈|反馈).{0,16}(?:已核对|已发送|归档|标记状态)|(?:已核对|已发送|归档).{0,16}(?:家长反馈|反馈)/u.test(active)) writes.push('feedback.updateStatus.prepare');
  if (/(?:生成|写|起草|整理|准备).{0,20}(?:课后反馈|家长反馈|阶段报告|九部分报告)|(?:课后反馈|家长反馈|阶段报告|九部分报告).{0,16}(?:生成|起草|写一份)/u.test(active)
    && !/(?:修改|改写|更正).{0,16}(?:反馈|报告)/u.test(active)) writes.push('feedback.draft.create.prepare');
  // The specific patterns above preserve known atomic workflows. Failure to
  // match one is not evidence that an existing platform capability is absent.
  return { reply: null, writes: writes.length > 0 ? writes : discoverProposals(active) };
}
export function scopedTeachingTools(names: readonly string[], policy: TeachingRequestPolicy): string[] {
  return names.filter(name => !isTeachingProposal(name) || policy.writes.includes(name));
}
