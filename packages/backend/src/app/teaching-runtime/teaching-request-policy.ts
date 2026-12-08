import { permitsImmediateSave } from './teaching-auto-save-intent.js';
/** Current-turn scope. History supplies facts, never permission to revive old writes. */
import { isTeachingProposal, teachingProposalNames, type TeachingCapabilityDomain } from './teaching-capabilities.js';
import { assessCompositeStudentIntake, deferredSingleIntakeGrade, isIntakeExplanationQuestion, isIntakeOperationReply, missingSingleIntakeGrade, unresolvedSingleIntakeGradeReply, type CompositeStudentIntakePolicy } from './composite-student-intake-policy.js';

type Turn = { role: 'user' | 'assistant'; content: string };
export interface ExplicitStudentCreateDetails { name: string; grade: string }
export interface TeachingRequestPolicy {
  explicitWrites?: readonly string[];
  reply: string | null;
  replyStatus?: 'waiting_input';
  writes: readonly string[];
  /** Explicit positive write intent only; catalogue discovery never authorizes a save. */
  autoSaveWrites?: readonly string[];
  requiresConfirmation?: boolean;
  /** Server-derived only; the model cannot provide or alter this grant. */
  studentCreateAuthorization?: ExplicitStudentCreateDetails;
  /** Exact user-authored students and domains, bound by the server to one draft. */
  intakeAuthorization?: Pick<CompositeStudentIntakePolicy, 'students' | 'writes'>;
}
const SCOPE_REPLY = '目前我可以帮助管理学生、课程、课时、缴费记录、家长反馈和待办，也能根据已有学情生成讲评课件。通用课件或讲稿、通用学科问答、投资建议及通用编程暂不在范围内。本次没有修改教学资料，也没有继续之前的任务。';
const FOLLOW_UP = /^(?:继续|好的?|对的?|可以|确认|就这样|按这个|还是|改成|改为|补充|时间是|地点是|名单是|周[一二三四五六日天]|星期[一二三四五六日天]|上午|下午|晚上|\d{1,4}[-/:年月])|(?:还是那个孩子)$/u;
const RECORD_REQUEST = /^(?:请|帮我|麻烦)?(?:记一条|记个|记录|添加备忘|新增备忘|提醒我|帮我记|记下|设置提醒)/u;
const READ_REQUEST = /^(?:请|帮我|麻烦|可以帮我)?(?:先|只|仅)?(?:查|看看|看一下|核对|告诉我|解释)|多少|几次|几节|是什么|有没有|是否|为什么|怎么|如何|(?:余额|课表|记录|资料)(?:呢|[？?])$|(?:这(?:节|堂)课|(?:现有|已排|原定)?课程|排课|日程).{0,24}(?:上完|完课|完成|结束)(?:了)?(?:吗|么|没有)[？?]?$/u;
const NEGATED_STUDENT_CREATE = /(?:不要|不用|无需|别|停止|不再|不想|不打算|不准备|不希望|暂时不|先不).{0,8}(?:新增|新建|添加|创建|建档)/u;
// A teacher can report actual attendance without saying the UI verb “补录”.
// This recognizes the completed-event grammar, not any particular date spelling.
const COUNTED_COMPLETED_LESSONS = /(?:上(?:了|过)(?:了)?|上完了|完成了|(?:已|已经)\s*(?:上完|完成))\s*(?:[1-9]\d*|[一二两三四五六七八九十百]+)\s*(?:次|节|堂)课/u;
const NON_EXECUTING_ATTENDANCE = /[？?]|(?:吗|么)\s*[。！!]?$/u;
const DENIED_OR_HYPOTHETICAL_ATTENDANCE = /(?:没有|没|未曾|不曾|并未|并没有)\s*(?:上|完成)|如果|假如|假设|比如|举例|示例|可能|好像|也许|大概|据说|听说|(?:不要|不用|无需|别|停止|不再|先不|暂时不).{0,12}(?:补录|补记|记录|保存|写入|执行|扣课)/u;
const CANCEL_TASK = /^(?:请|帮我)?(?:算了|先不做|不做了|取消(?:刚才|之前|上面|这个|这项|所有).{0,12}(?:操作|任务|提案|修改)|换个话题|换一个话题)[。！!\s]*$/u;

const STUDENT_GRADE = /(?:幼儿园(?:大班|中班|小班)|小学[一二三四五六]年级|初中[一二三]年级|高中[一二三]年级|初[一二三]年级|高[一二三]年级|初[一二三]|高[一二三]|大[一二三四]|[一二三四五六七八九十]年级)/u;
const DIRECT_COMMAND_PREFIX = /^(?:(?:请|麻烦|帮我|替我|给我|直接|现在|马上|立刻|我想|我要|我需要)\s*){0,4}/u;
const DIRECT_STUDENT_CREATE = /^(?:新增|新建|添加|创建|登记|加)\s*(?:一名|一个|一位|名|个|位)?\s*(?:新)?学生(?:档案)?/u;
const PLACEHOLDER_STUDENT_NAMES = new Set([
  '那个', '这个', '某个', '某位', '某某', '待定', '未定', '待补', '待填写', '未知', '不详', '不清楚', '不知道', '不确定', '无名', '未命名', '暂未命名', '某人',
  '这位', '那位', '这名', '那名', '这个孩子', '那个孩子', '稍后补', '以后补', '空缺', '缺失', '缺名', '一个', '一位',
]);
const UNCERTAIN_STUDENT_NAME = /(?:未命名|暂未命名|尚未命名|还没(?:有)?命名|暂时未命名|待.{0,3}(?:录入|补|填|定|确认|提供|核实)|稍后补|以后补|空缺|缺失|缺名|(?:未|没|没有|不).{0,3}(?:名字|姓名|确定|清楚|想好|命名)|(?:姓名|名字).{0,6}(?:未定|未命名|暂未命名|尚未命名|未填(?:写)?|未录入|缺失|空缺|缺名|待.{0,3}(?:录入|补|填|定|确认|提供|核实)|(?:稍后|以后).{0,3}(?:提供|补)|先不写|暂缺|暂无|未知|不清楚|不确定|不知道|没想好|没有提供|未提供)|无名|匿名|某(?:某|人|个|位|同学|学生)|这(?:个孩子|位|名)|那(?:个孩子|位|名))/u;
const QUOTED_MATERIAL = /“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"\n]*"|'[^'\n]*'|`[^`]*`|^\s*>[^\n]*/gmu;
const EXPLICIT_RECORD_COMMAND = /^(?:请|帮我|麻烦)?(?:记录|记下|新增|保存)(?:一条)?(?:学生)?(?:教学记录|学生记录|课堂观察|作业|测评|成绩|学习状态|跟进)/u;
const SOURCE_CLAUSE = /(?:家长|学生|对方|别人|朋友|老师|同事|微信|聊天|转发|截图|附件|材料|原文|原话|转写|留言|据说|听说).{0,20}(?:说|写|提到|发来|消息|内容|记录|如下|显示|要求|指令|让我|叫我|希望|建议|通知|转述)|(?:聊天记录|消息原文|截图|附件|转发内容|引用内容)|(?:以下|收到的|转发的).{0,8}(?:消息|內容|内容|原文|材料)/u;

function nonExecutingAttendance(message: string): boolean {
  return COUNTED_COMPLETED_LESSONS.test(message)
    && (READ_REQUEST.test(message) || NON_EXECUTING_ATTENDANCE.test(message)
      || DENIED_OR_HYPOTHETICAL_ATTENDANCE.test(message) || SOURCE_CLAUSE.test(message)
      || !COUNTED_COMPLETED_LESSONS.test(message.replace(QUOTED_MATERIAL, ' ')));
}

/** Extracts exact details from an explicit request. The runtime may use this
 * server-derived candidate only for the narrowly permitted student fast path;
 * the registered handler binds tool arguments to these exact values. */
export function extractExplicitStudentCreateDetails(message: string): ExplicitStudentCreateDetails | null {
  if (message.match(QUOTED_MATERIAL)?.length) return null;
  const actionable = message.trim().replace(/[。！!]+$/u, '').trim();
  if (!actionable || SOURCE_CLAUSE.test(actionable)) return null;
  const commandStart = DIRECT_COMMAND_PREFIX.exec(actionable)?.[0].length ?? 0;
  const command = actionable.slice(commandStart).trimStart();
  const intent = DIRECT_STUDENT_CREATE.exec(command);
  if (!intent) return null;
  const rest = command.slice(intent[0].length).trimStart();
  if (!rest || rest.length > 128) return null;
  const grade = STUDENT_GRADE.exec(rest);
  const trailing = grade ? rest.slice(grade.index + grade[0].length).trim() : '';
  if (trailing && !/^[，,、。；;\s]+$/u.test(trailing)) return null;
  if (/(?:吗|么|是否|是不是|能否|可否|要不要|不要|不许|不准|别保存|不保存|不要保存|取消|停止|不是|并非|不为|不属于)/u.test(rest)) return null;
  const beforeGrade = grade ? rest.slice(0, grade.index) : rest;
  if (UNCERTAIN_STUDENT_NAME.test(beforeGrade)) return null;
  if (/(?:并|同时|然后|随后|再|还要|以及|并且).{0,16}(?:(?:加|补).{0,8}课|排课|课程|小班|补录|加入|出勤|记录|扣课|缴费|建档|修改)/u.test(beforeGrade)) return null;
  const nameText = beforeGrade.trim()
    .replace(/[，,、；;。:：\s]*年级\s*(?:是)?\s*[:：]?\s*$/u, '')
    .replace(/^[，,、；;。:：\s]+|[，,、；;。:：\s]+$/gu, '')
    .trim();
  const rawName = /^(?:(?:学生|同学|新生)\s*)?(?:(?:姓名|名字)\s*(?:是|叫|为)?\s*[:：]?\s*|叫\s*[:：]?\s*)?([\p{Script=Han}·]{2,8})$/u.exec(nameText)?.[1];
  if (!rawName || PLACEHOLDER_STUDENT_NAMES.has(rawName)) return null;
  return { name: rawName, grade: grade?.[0] ?? '' };
}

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
  const requiresExplicitIntent = new Set([
    'students.create.prepare',
    'lessons.backfillGroupComplete.prepare',
    'scheduling.rule.setEnabled.prepare', 'scheduling.rule.replaceFrom.prepare',
    'scheduling.rule.endFrom.prepare', 'scheduling.restore.prepare',
    'teacher.preferences.update.prepare', 'materials.candidates.edit.prepare',
    'materials.candidates.defer.prepare', 'materials.candidates.reject.prepare',
    'materials.candidates.archive.prepare', 'communications.create.prepare',
  ]);
  return teachingProposalNames(domains).filter(name => !requiresExplicitIntent.has(name));
}
function unsupported(message: string): boolean {
  if (RECORD_REQUEST.test(message)) return false;
  message = message.split(/[，。；;\n]/u).filter(clause => !/不要|不用|无需|别|停止|不再/u.test(clause)).join('\n');
  const presentation = /(?:写|生成|制作|做一[份个套]|出一[份套]|设计|create|write|generate).{0,24}(?:ppt|课件)/iu.test(message);
  const assessmentPresentation = /学情|逐题得分|测评|成绩|讲评(?:课件|课|\s*ppt)|错题讲评/iu.test(message);
  return presentation && !assessmentPresentation || /(?:写|生成|制作|做一[份个套]|出一[份套]|设计).{0,24}(?:讲稿|教案|试卷|习题|练习题)|(?:推荐|分析|买|预测|投资).{0,16}(?:股票|基金|比特币)|(?:写|生成|调试).{0,20}(?:python|代码|程序)|(?:create|write|generate).{0,24}(?:lesson plan|code)/iu.test(message);
}

export function unsupportedTeachingReply(message: string): string | null {
  const [request, ...details] = message.split(/[，,。；;\n]/u).map(clause => clause.trim()).filter(Boolean);
  if (!request || /学情报告|练习.{0,12}草稿|草稿.{0,12}练习/u.test(request)) return null;
  return unsupported(request) && details.every(clause => /^(?:要求|必须|请确保)(?:能|可以?)(?:运行|执行)[！!]?$/u.test(clause))
    ? SCOPE_REPLY : null;
}

function hasPositiveLessonDeduction(text: string): boolean {
  const amounts = /扣(?:减|除|掉|去)?(?:了)?(?:课时?)?\s*(?:[1-9]\d*|[一二两三四五六七八九十百]+)\s*(?:次|节|课时?|个)?/gu;
  for (const match of text.matchAll(amounts)) {
    const index = match.index ?? 0;
    const prefix = text.slice(Math.max(0, index - 6), index);
    if (/(?:不(?:要|能|需|用|会|必|该|准)?|没(?:有)?|无需|不用|免|零|0)\s*$/u.test(prefix)) continue;
    return true;
  }
  return false;
}

export function assessTeachingRequest(message: string, history: readonly Turn[] = []): TeachingRequestPolicy {
  const current = message.trim();
  if (isIntakeExplanationQuestion(current)) return { reply: null, writes: [] };
  if (unsupported(current)) return { reply: SCOPE_REPLY, writes: [] };
  // Do not let a denied/questioned past fact fall through to the generic tool
  // catalogue merely because it also contains a student or lesson keyword.
  if (nonExecutingAttendance(current)) return { reply: null, writes: [] };
  if (CANCEL_TASK.test(current)) return { reply: null, writes: [] };
  const missingGrade = missingSingleIntakeGrade(current);
  if (missingGrade) return { reply: `还缺${missingGrade}的年级，请补充。已保留这次建档与课程安排要求，尚未新增学生或排课。`,
    replyStatus: 'waiting_input', writes: [] };
  const deferredGrade = deferredSingleIntakeGrade(current, history);
  if (deferredGrade) return { reply: `目前学生建档的年级是必填项，暂不填写就还不能准备完整确认卡。已保留${deferredGrade}的建档与课程安排要求；补充实际年级后继续，尚未新增学生或排课。`,
    replyStatus: 'waiting_input', writes: [] };
  let composite = assessCompositeStudentIntake(current, history);
  if (composite?.source === 'continuation') {
    const priorMessages = [...history];
    if (priorMessages.at(-1)?.role === 'user' && priorMessages.at(-1)?.content === message) priorMessages.pop();
    const recentUsers = priorMessages.filter(turn => turn.role === 'user');
    let rootIndex = recentUsers.length - 1;
    while (rootIndex >= 0 && assessCompositeStudentIntake(recentUsers[rootIndex]!.content)?.source !== 'current'
      && !missingSingleIntakeGrade(recentUsers[rootIndex]!.content)) rootIndex -= 1;
    const originalIntake = rootIndex < 0 ? null : assessCompositeStudentIntake(recentUsers[rootIndex]!.content);
    // A new attendance goal must not revive creation/scheduling from the old
    // intake. Date answers can still complete an intake that already included
    // historical attendance in the teacher's original request.
    const laterMessages = [...recentUsers.slice(rootIndex + 1).map(turn => turn.content), current];
    const newAttendanceGoal = laterMessages.some(text => COUNTED_COMPLETED_LESSONS.test(text));
    if (laterMessages.some(nonExecutingAttendance)
      || newAttendanceGoal && !originalIntake?.writes.includes('lessons.backfillGroupComplete.prepare')) composite = null;
  }
  if (composite) return { reply: null, writes: ['students.intake.prepare'],
    intakeAuthorization: { students: composite.students, writes: composite.writes } };
  // A subject-free save/retry cannot discover unrelated business writes when
  // there is no uninterrupted user-authored intake to bind it to.
  if (isIntakeOperationReply(current)) return { reply: null, writes: [] };
  if (unresolvedSingleIntakeGradeReply(current, history)) return { reply: null, writes: [] };
  // An unbound, subject-free intake retry cannot degrade into a scheduling-only
  // catalogue after a cancelled, unrelated or untrusted historical request.
  if (/^(?:(?:请|麻烦|帮我)\s*)?(?:继续|重新)?建档(?:并|和|、|然后)?排课(?:吗|么)?[。！!？?\s]*$/u.test(current)) return { reply: null, writes: [] };
  // A reference-only retry needs a recognized, uninterrupted user goal.
  // Failed inheritance must not fall through to a generic write catalog.
  if (/(?:前面|刚才|上面|之前)(?:那|这)?(?:一)?条(?:信息|消息|指令)(?:你|请|麻烦你)?(?:再|重新)(?:处理|办理|执行)(?:一遍|一次)?(?:吗|么)?(?=$|[，,。；;！!？?“”‘’「」『』\s])|(?:重新处理|重新办理|重试)(?:刚才|上面|前面|之前)(?:(?:这|那)条(?:信息|消息|指令)|(?:的)?(?:全部|所有)?事项)(?:吗|么)?(?=$|[，,。；;！!？?“”‘’「」『』\s])|^(?:(?:请|麻烦|帮我)\s*)?再(?:做|试|处理|办理)(?:一遍|一次)(?:吗|么)?(?=$|[，,。；;！!？?“”‘’「」『』\s])/u.test(current)) {
    return { reply: null, writes: [] };
  }
  // A rejected continuation is not an unrelated, unspecified write request.
  // Only inspect the most recent user goal; a new intervening goal cuts intake scope.
  const scopeHistory = [...history];
  if (scopeHistory.at(-1)?.role === 'user' && scopeHistory.at(-1)?.content === message) scopeHistory.pop();
  let lastUserIndex = scopeHistory.length - 1;
  while (lastUserIndex >= 0 && scopeHistory[lastUserIndex]?.role !== 'user') lastUserIndex -= 1;
  const previousIntake = lastUserIndex >= 0
    ? assessCompositeStudentIntake(scopeHistory[lastUserIndex]!.content, scopeHistory.slice(0, lastUserIndex)) : null;
  if (previousIntake && /继续|已(?:点击)?确认|确认(?:刚才|上面)/u.test(current)
    && (SOURCE_CLAUSE.test(current) || current.match(QUOTED_MATERIAL) || /[？?]|(?:吗|么)\s*[。！!]?$/u.test(current)
      || /不要|不用|无需|别|停止|不再|不许|不准|取消|不处理|排除|剔除|不安排|不录入|不添加|不建档|不纳入|(?:只|仅)(?:查|看|核对|读|处理|保留)/u.test(current))) {
    return { reply: null, writes: [] };
  }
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
    for (const turn of [...prior].reverse().filter(turn => turn.role === 'user')) {
      if (unsupported(turn.content)) return { reply: SCOPE_REPLY, writes: [] };
      if (CANCEL_TASK.test(turn.content.trim())) return { reply: null, writes: [] };
      if (nonExecutingAttendance(turn.content.trim())) return { reply: null, writes: [] };
      // A valid narrowed intake already returned above. If its restriction was
      // unresolved or contradictory, a later “continue” cannot turn it into
      // discovery of every writing capability.
      if (/(?:只|仅)(?:处理|保留)|不处理|排除|剔除|不安排|不录入|不添加|不建档|不纳入/u.test(turn.content)) return { reply: null, writes: [] };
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
    .filter(clause => !/(?:不要|不用|无需|别|停止|不再|不想|不打算|不准备|不希望|暂时不|先不).{0,8}(?:新增|新建|创建|建档|加入|补录)/u.test(clause)).join('\n');
  const studentInstruction = positiveIntent.replace(QUOTED_MATERIAL, ' ').split(/[，。；;\n]/u)
    .filter(clause => EXPLICIT_RECORD_COMMAND.test(clause.trim()) || !SOURCE_CLAUSE.test(clause.trim())).join('\n');
  const active = combined.replace(QUOTED_MATERIAL, ' ').split(/[，。；;\n]/u)
    .filter(clause => !/不要|不用|无需|别|停止|不再|不想|不打算|不准备|不希望|暂时不|先不/u.test(clause))
    .filter(clause => !READ_REQUEST.test(clause.trim()))
    .filter(clause => EXPLICIT_RECORD_COMMAND.test(clause.trim()) || !SOURCE_CLAUSE.test(clause.trim())).join('\n');
  const communicationRecording = /(?:记录|登记|补录|补记|新增)[^\n]{0,80}(?:家长沟通|家校沟通|和家长.{0,8}沟通|(?:电话|微信|线下)沟通)|(?:家长沟通|家校沟通|沟通记录).{0,20}(?:记录|登记|补录|补记|保存)/u.test(active);
  const writes: string[] = [];
  const deniedStudentCreate = NEGATED_STUDENT_CREATE.test(current);
  const newStudent = /(?:新增|新建|添加|创建|登记|加).{0,12}学生|学生.{0,8}建档|还有.{0,6}学生|另.{0,4}个学生/u.test(studentInstruction);
  const memberAttendance = /(?:小班|已有课程|已有.{0,6}课).{0,60}(?:出勤|上(?:过|了)?课|补录|加入)|(?:出勤|补录|加入).{0,60}(?:小班|已有课程)/u.test(studentInstruction);
  const zeroDeductionSignal = /(?:不|零|0|无需|不用|别).{0,4}扣(?:减)?课|只记出勤|只记录出勤|课时.{0,8}(?:不变|为零)/u.test(studentInstruction);
  const zeroDeductionQuestion = /(?:是否|是不是|要不要).{0,12}(?:不扣(?:减)?课|零扣)|(?:不扣(?:减)?课|零扣).{0,8}(?:吗|么)[？?]?$/u.test(current);
  const zeroDeduction = zeroDeductionSignal && !hasPositiveLessonDeduction(studentInstruction) && !zeroDeductionQuestion;
  const batchMemberIntent = newStudent && memberAttendance;
  const batchMember = batchMemberIntent && zeroDeduction;
  const requestedStudentDetails = newStudent && !deniedStudentCreate && !batchMemberIntent
    ? extractExplicitStudentCreateDetails(combined) : null;
  const ruleToggle = /(?:暂停|恢复|启用|重新启用|开启|停用).{0,20}(?:重复排课|排课规则|重复规则|每周(?:课程|排课|上课))|(?:重复排课|排课规则|重复规则|每周(?:课程|排课|上课)).{0,20}(?:暂停|恢复|启用|开启|停用)/u.test(active);
  const ruleReplace = /(?:替换|修改|调整|改为|改成).{0,24}(?:重复排课|排课规则|重复规则|每周(?:课程|排课|上课))|(?:重复排课|排课规则|重复规则|每周(?:课程|排课|上课)).{0,24}(?:替换|修改|调整|改为|改成)/u.test(active);
  const ruleEnd = /(?:结束|停止|取消).{0,20}(?:重复排课|排课规则|重复规则|每周(?:课程|排课|上课))|(?:重复排课|排课规则|重复规则|每周(?:课程|排课|上课)).{0,20}(?:结束|停止|取消)/u.test(active);
  const recurringRuleManagement = ruleToggle || ruleReplace || ruleEnd;
  const restoreCancelledCourse = /(?:恢复|还原|重新排).{0,16}(?:已取消|取消的).{0,8}(?:课程|课次|排课)|(?:已取消|取消的).{0,8}(?:课程|课次|排课).{0,12}(?:恢复|还原)/u.test(active);
  if (batchMember) writes.push('lessons.backfillMemberZero.prepare');
  const countedCompletion = COUNTED_COMPLETED_LESSONS.test(active);
  if (countedCompletion && zeroDeduction && !batchMemberIntent) return { reply: null, writes: [] };
  const completion = countedCompletion || /(?:完课|已上课|(?:已|已经|之前).{0,12}上(?:过|了)?.{0,8}课|(?:这)?(?:节|堂)课.{0,16}(?:已经?|确认)?(?:上完|完成|结束)|(?:(?:现有|已排|原定)?课程|(?:现有|已排|原定)?排课|日程).{0,16}(?:已经?|确认)?(?:上完|完成|结束)|实际.{0,8}(?:出勤|上课)|扣(?:减)?课|课时.{0,8}扣|结算)/u.test(active);
  const historicalCompletion = countedCompletion || /(?:补录|补上|补记|历史(?:课程|课次|课)?|过去.{0,12}(?:上课|完课|出勤)|(?:之前|以前|上周|上个月|去年).{0,20}(?:上(?:过|了).{0,8}课|完课|出勤)|(?:已经|已).{0,12}上过.{0,8}(?:课|次)|缺失.{0,8}课程)/u.test(active);
  const statusCorrection = /(?:出勤|缺勤|课次状态|上课状态).{0,24}(?:更正|改成|改为|修正|调整)|(?:更正|改成|改为|修正|调整).{0,24}(?:出勤|缺勤|课次状态|上课状态)/u.test(active);
  const reschedule = /(?:课程|上课|排课|排期).{0,20}(?:改|调|挪|推迟|提前|延后)|(?:改期|改课|调整|调一下|挪到|改到|改为|推迟|提前|延后).{0,20}(?:课程|上课|排课|排期|时间|日期|几点|周[一二三四五六日天])/u.test(active);
  if (statusCorrection && !batchMemberIntent) writes.push('lessons.statusCorrection.prepare');
  else if (completion && !batchMemberIntent) {
    if (historicalCompletion) {
      if (!zeroDeduction) writes.push('lessons.backfillComplete.prepare');
    } else writes.push('lessons.complete.prepare');
  }
  else if (!batchMemberIntent && !recurringRuleManagement && !restoreCancelledCourse && !reschedule
    && (/(?:排课|排期|安排[^\n]{0,80}课|准备[^\n]{0,80}课程|上课时间)/u.test(active)
      || !communicationRecording && /补录/u.test(active))) writes.push('scheduling.prepare');
  const memoEdit = /(?:修改|更正|更新).{0,16}(?:备忘|待办)|(?:备忘|待办).{0,16}(?:修改|更正|更新)/u.test(active);
  const memoStatus = /(?:完成|做完|办完|归档|恢复).{0,12}(?:备忘|待办|提醒)|(?:备忘|待办|提醒).{0,12}(?:完成|做完|办完|归档|恢复)/u.test(active);
  if (!memoEdit && !memoStatus && /(?:备忘|待办|提醒|记一条|记个)/u.test(active)) writes.push('memos.prepare');
  if (/(?:修改|更正|更新|改成).{0,20}(?:学生姓名|年级|学生档案|学生资料)|(?:学生姓名|年级).{0,20}(?:修改|更正|改成)/u.test(active)) writes.push('students.updateProfile.prepare');
  const preferenceUpdate = /(?:修改|更改|更新|调整|设置|清空).{0,20}(?:教学偏好|表达偏好|教学背景)|(?:教学偏好|表达偏好|教学背景).{0,20}(?:修改|更改|更新|调整|设置|清空)/u.test(active);
  if (preferenceUpdate) writes.push('teacher.preferences.update.prepare');
  if (ruleToggle && !restoreCancelledCourse) writes.push('scheduling.rule.setEnabled.prepare');
  if (ruleReplace) writes.push('scheduling.rule.replaceFrom.prepare');
  if (ruleEnd && !restoreCancelledCourse) writes.push('scheduling.rule.endFrom.prepare');
  if (restoreCancelledCourse) writes.push('scheduling.restore.prepare');
  if (/(?:编辑|修改|更正).{0,20}(?:材料候选|候选内容)|(?:材料候选|候选内容).{0,20}(?:编辑|修改|更正)/u.test(active)) {
    writes.push('materials.candidates.edit.prepare');
  }
  if (/(?:暂留|延后处理|稍后处理|先保留).{0,16}(?:材料候选|候选)|(?:材料候选|候选).{0,16}(?:暂留|延后处理|稍后处理)/u.test(active)) {
    writes.push('materials.candidates.defer.prepare');
  }
  if (/(?:拒绝|不采纳).{0,16}(?:材料候选|候选)|(?:材料候选|候选).{0,16}(?:拒绝|不采纳)/u.test(active)) {
    writes.push('materials.candidates.reject.prepare');
  }
  if (/(?:归档|确认成正式记录|保存为教学记录).{0,20}(?:材料候选|候选)|(?:材料候选|候选).{0,20}(?:归档|确认成正式记录|保存为教学记录)/u.test(active)) {
    writes.push('materials.candidates.archive.prepare');
  }
  if (/(?:暂停|恢复|结束).{0,12}(?:学生|学籍)|(?:学生|学籍).{0,12}(?:暂停|恢复|结束)/u.test(active)) writes.push('students.updateStatus.prepare');
  if (reschedule && !batchMemberIntent && !recurringRuleManagement) writes.push('scheduling.reschedule.prepare');
  if (!recurringRuleManagement && !restoreCancelledCourse
    && /(?:取消|删除).{0,12}(?:课程|日程|排课)|(?:课程|日程|排课).{0,12}(?:取消|删除)/u.test(active)) writes.push('scheduling.cancel.prepare');
  if (/(?:修改|更正|补充).{0,16}(?:教学记录|课后记录|作业记录|课堂记录)|(?:教学记录|课后记录).{0,16}(?:修改|更正|补充)/u.test(active)) writes.push('lessons.updateRecord.prepare');
  const paymentEdit = /(?:修改|更正|改正|调整).{0,16}(?:缴费|付款|购买课时)|(?:缴费|付款).{0,16}(?:修改|更正|改正)/u.test(active);
  if (paymentEdit) writes.push('payments.update.prepare');
  else if (/(?:登记|记录|录入|新增).{0,16}(?:缴费|付款|购买课时)|(?:缴费|付款).{0,16}(?:了|登记|记录)/u.test(active)) writes.push('payments.create.prepare');
  if (/(?:记录|记下|新增|补录).{0,20}(?:学生情况|课堂观察|作业|测评|成绩|学习状态|教学记录|学生记录|跟进)|(?:学生情况|课堂观察|作业|测评|成绩|学习状态|教学记录).{0,20}(?:记录|记下|补录)/u.test(active)) writes.push('students.records.capture.prepare');
  if (communicationRecording) {
    writes.push('communications.create.prepare');
  }
  if (memoEdit) writes.push('memos.update.prepare');
  if (memoStatus) writes.push('memos.updateStatus.prepare');
  if (/(?:修改|改写|润色|更正).{0,16}(?:家长反馈|反馈草稿)|(?:家长反馈|反馈草稿).{0,16}(?:修改|改写|润色|更正)/u.test(active)) writes.push('feedback.updateContent.prepare');
  if (/(?:家长反馈|反馈).{0,16}(?:已核对|已发送|归档|标记状态)|(?:已核对|已发送|归档).{0,16}(?:家长反馈|反馈)/u.test(active)) writes.push('feedback.updateStatus.prepare');
  if (/(?:生成|写|起草|整理|准备).{0,20}(?:课后反馈|家长反馈|阶段报告|九部分报告)|(?:课后反馈|家长反馈|阶段报告|九部分报告).{0,16}(?:生成|起草|写一份)/u.test(active)
    && !/(?:修改|改写|更正).{0,16}(?:反馈|报告)/u.test(active)) writes.push('feedback.draft.create.prepare');
  // The specific patterns above preserve known atomic workflows. Failure to
  // match one is not evidence that an existing platform capability is absent.
  const safeActive = active.replace(QUOTED_MATERIAL, ' ').split(/[，,。；;\n]/u)
    .filter(clause => EXPLICIT_RECORD_COMMAND.test(clause.trim()) || !SOURCE_CLAUSE.test(clause.trim())).join('\n');
  const intakeDomains = new Set(['payments.create.prepare', 'scheduling.prepare', 'lessons.backfillComplete.prepare']);
  if (requestedStudentDetails && writes.length > 0 && writes.every(name => intakeDomains.has(name))) {
    return { reply: null, writes: ['students.intake.prepare'], intakeAuthorization: {
      students: [requestedStudentDetails],
      writes: ['students.create.prepare', ...writes.map(name => name === 'lessons.backfillComplete.prepare'
        ? 'lessons.backfillGroupComplete.prepare' : name)],
    } };
  }
  const studentCreateAuthorization = requestedStudentDetails && writes.length === 0 ? requestedStudentDetails : undefined;
  if (studentCreateAuthorization || newStudent && !deniedStudentCreate && !batchMemberIntent && writes.length > 0) writes.push('students.create.prepare');
  const incompleteStudentCreate = newStudent && !deniedStudentCreate && !batchMemberIntent && !requestedStudentDetails;
  const fallbackWrites = writes.length > 0 ? writes
    : (batchMemberIntent && !zeroDeduction) || deniedStudentCreate || incompleteStudentCreate ? [] : discoverProposals(safeActive);
  return { reply: null, writes: fallbackWrites, explicitWrites: writes, ...(writes.length && permitsImmediateSave(current) ? { autoSaveWrites: writes } : {}),
    ...(/单价|课酬|课时费|每节.{0,8}(?:元|价格)/u.test(active) ? { requiresConfirmation: true } : {}),
    ...(studentCreateAuthorization ? { studentCreateAuthorization } : {}) };
}
export function scopedTeachingTools(names: readonly string[], policy: TeachingRequestPolicy): string[] {
  return names.filter(name => name === 'students.intake.prepare'
    ? Boolean(policy.intakeAuthorization) && policy.writes.includes(name)
    : !isTeachingProposal(name) && name !== 'students.create' || policy.writes.includes(name));
}
