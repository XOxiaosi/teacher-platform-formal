/** Proposal-only scope for an explicitly named group intake. No business writes or model-derived grants. */
export interface CompositeStudentIntakePolicy {
  students: Array<{ name: string; grade: string }>;
  writes: string[];
  source: 'current' | 'continuation';
}
type Turn = { role: 'user' | 'assistant'; content: string };

const QUOTED = /“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"\n]*"|'[^'\n]*'|`[^`]*`|^\s*>[^\n]*/gmu;
const SOURCE = /(?:家长|学生|对方|别人|朋友|老师|同事|微信|聊天|转发|截图|附件|材料|原文|原话|转写|留言|据说|听说).{0,20}(?:说|写|提到|发来|消息|内容|记录|如下|显示|要求|指令|让我|叫我|希望|建议|通知|转述)|(?:聊天记录|消息原文|截图|附件|转发内容|引用内容)|(?:以下|收到的|转发的).{0,8}(?:消息|内容|原文|材料)/u;
const DENIAL = /不要|不用|无需|别|停止|不再|不想|不打算|不准备|不希望|暂时不|先不|不许|不准|取消|不是|并非|没有|没(?:上|交|付|缴)|未(?:上|交|付|缴)/u;
const READ = /^(?:(?:请|帮我|麻烦|可以帮我)\s*)?(?:先|只|仅)?(?:查|看|核对|告诉我|解释|分析)|多少|几次|几节|是什么|有没有|是否|为什么|怎么|如何/u;
const QUESTION = /[？?]|(?:吗|么)\s*[。！!]?$/u;
const NON_EXECUTING = /(?:只|仅)(?:查|看|核对|读取|读)|(?:不要|不用|不)(?:保存|写入|执行)|假设|举例|示例|比如/u;
const COMMAND = /^(?:(?:请|麻烦|帮我|替我|给我|直接|现在|马上|我想|我要|我需要)\s*){0,4}(?:新增|新建|添加|创建|登记|加)\s*(10|[2-9]|两|二|三|四|五|六|七|八|九|十)\s*(?:个|名|位)\s*(?:新)?学生(?:档案)?\s*[:：]?\s*/u;
const SINGLE_COMMAND = /^(?:(?:请|麻烦|帮我|替我|给我|直接|现在|马上|我想|我要|我需要)\s*){0,4}(?:新增|新建|添加|创建|登记|加)\s*(?:(?:第(?:[一二三四五六七八九十]+|[1-9][0-9]?)|一|1)(?:名|个|位))?\s*(?:新)?学生(?:档案)?\s*[:：，,]?\s*/u;
const SINGLE_GRADE = /(?:小学[一二三四五六]年级|初中[一二三]年级|高中[一二三]年级|初[一二三]年级|高[一二三]年级|初[一二三]|高[一二三]|[一二三四五六七八九]年级)/u;
const SHARED_GRADE = /(?:年级\s*)?(?:都(?:是)?|均(?:为|是)?)\s*((?:小学[一二三四五六]年级|初中[一二三]年级|高中[一二三]年级|初[一二三]年级|高[一二三]年级|初[一二三]|高[一二三]|[一二三四五六七八九]年级))/u;
const UNCERTAIN_NAME = /某|待(?:定|补|填|录入|确认|提供|核实)|未(?:定|命名|填|提供|确定)|未知|不详|匿名|无名|名字|姓名|年级|新生|学生|这个|那个|稍后|以后|缺失|不确定|不清楚|不知道/u;
const COUNT = '[0-9一二两三四五六七八九十百]+';
const PAYMENT = new RegExp(`(?:预交|预付|已交|已付)(?:了)?\\s*${COUNT}\\s*(?:节|次|课时|元)|(?:登记|记录|录入|新增).{0,12}(?:缴费|付款|购买课时)`, 'u');
const HISTORY = new RegExp(`(?:已(?:经)?\\s*上(?:了|过)?|上了|上过|才上|曾上)\\s*${COUNT}\\s*(?:次|节|堂)(?:课)?`, 'u');
const SCHEDULE = /每(?:周|星期)[一二三四五六日天1-7][^\n，。；;]{0,40}(?:上课|课程|排课|排期)|(?:排课|排期|安排[^\n，。；;]{0,80}课)/u;
const ZERO = /(?:不|零|0|无需|不用|别).{0,4}扣(?:减)?课|只记出勤|只记录出勤|课时.{0,8}(?:不变|为零)/u;
const NEW_TOPIC = /换个|换一个|另外|另一个|新增|新建|添加|创建|加.{0,6}学生|(?:写|生成).{0,8}(?:反馈|报告)|(?:新增|修改|完成).{0,8}(?:备忘|待办)/u;
const CONTINUE = /^(?:继续|修改刚才完整安排[:：]|确认(?:了|完)?|已确认|好(?:的)?|按(?:这个|上面|刚才)|(?:测试)?补充|日期|时间|(?:缴费|付款)(?:时间|日期)|上课(?:时间|日期)|课次(?:时间|日期)|这(?:两|几)个学生|\d{1,4}[-/年月.]|(?:用|选|选择)(?:第[一二三四五六七八九十0-9]+个|\s*(?:编号|ID|id)))/u;
const SAME_INTAKE_CONTINUE = /^(?:请)?继续(?:刚才|之前|上面)(?:(?:尚未|还未|未)完成的?)?(?:全部|所有|剩余)?事项$/u;
const SAME_INTAKE_RETRY = /^(?:(?:请|麻烦|帮我)\s*)?(?:(?:把)?(?:前面|刚才|上面|之前)(?:那|这)?(?:一)?条(?:信息|消息|指令)(?:你|请|麻烦你)?(?:再|重新)(?:处理|办理|执行)(?:一遍|一次)?|(?:重新处理|重新办理|重试)(?:刚才|上面|前面|之前)(?:(?:这|那)条(?:信息|消息|指令)|(?:的)?(?:全部|所有)?事项)|再(?:做|试|处理|办理)(?:一遍|一次))$/u;
const SAME_INTAKE_RESTART = /^(?:(?:请|麻烦|帮我)\s*)?(?:继续|重新)?建档(?:并|和|、|然后)?排课$/u;
const SAVED_REPEAT_GUARD = /^(?:请)?已(?:经)?(?:保存|完成|确认|处理|登记|写入)的(?:请)?(?:不要|不用|无需|别)重复(?:保存|写入|执行|处理|登记|扣课)?$/u;
const VERIFY_SAVED = /^(?:(?:请|先|帮我)\s*){0,2}(?:查询|查看|核对|读取)(?:一下)?(?:正式|实际|当前|已保存的|已完成的)?(?:结果|保存结果|确认结果|记录|课时余额)$/u;

function continuationClauses(message: string): string[] {
  return message.split(/[，,。；;！!\n]/u).map(value => value.trim()).filter(Boolean);
}

/** A task-status question is never authority. It may remain in the conversational
 * context only when a later user explicitly renews the same intake instruction. */
export function isIntakeExplanationQuestion(message: string): boolean {
  if (message.length > 500 || SOURCE.test(message) || message.match(QUOTED)
    || /取消|停止|不要|不用|不再|先不|换个|另外|别的|其他|另一个|假设|举例|示例|余额|课时|缴费|收费|成绩|作业|备忘|待办|家长反馈|新增|新建|添加|创建|登记|修改|删除|查询|查看|查一下/u.test(message)) return false;
  const clauses = continuationClauses(message).map(value => value.replace(/[？?]+$/u, '').trim());
  if (!clauses.length) return false;
  return clauses.every(value => /^(?:什么情况|怎么回事|出了什么问题)$/u.test(value)
    || /^(?:(?:刚才|刚刚|之前|这次|本次|现在)\s*)?(?:为什么|为何|怎么)(?:(?:还|一直|又|直接|没有|没|未|不能|无法|不|会|就|突然|总是|始终|还是|却|成功)){0,8}(?:生成|出现|显示|弹出|提供|准备|执行|调用|完成)?(?:确认卡|建档排课|建档|排课|权限|工具|失败|限制|报错)(?:失败|报错|受限|不可用|不成功)?(?:了|呢|吗|么)?$/u.test(value)
    || /^(?:是|是否|是不是|有|有没有)(?:(?:平台|系统|权限|工具|服务|模型)的?)*(?:限制|问题|报错|故障)(?:吗|么)?$/u.test(value));
}

function followupText(message: string): string | null {
  if (!message.trim() || message.length > 2000 || QUESTION.test(message) || SOURCE.test(message) || message.match(QUOTED)) return null;
  const clauses = continuationClauses(message).filter(value => !SAVED_REPEAT_GUARD.test(value));
  const continuingSameIntake = clauses.some(value => SAME_INTAKE_CONTINUE.test(value) || SAME_INTAKE_RETRY.test(value) || SAME_INTAKE_RESTART.test(value));
  // Verification may accompany an explicit continuation, but cannot revive an
  // intake by itself. Deduplication guards do not cancel unfinished operations.
  const remaining = clauses.filter(value => !(continuingSameIntake && VERIFY_SAVED.test(value)));
  if (remaining.some(value => NON_EXECUTING.test(value) || DENIAL.test(value) || READ.test(value) || NEW_TOPIC.test(value))) return null;
  return remaining.join('，');
}

function activeText(message: string): string {
  return message.replace(QUOTED, ' ').split(/[，,。；;\n]/u)
    .map(value => value.trim()).filter(value => value && !DENIAL.test(value) && !READ.test(value) && !SOURCE.test(value)).join('，');
}

function parseStudents(message: string): CompositeStudentIntakePolicy['students'] | null {
  // A source prefix governs the following clauses too; stripping just that
  // prefix must never promote a forwarded command into teacher authority.
  if (QUESTION.test(message) || NON_EXECUTING.test(message) || SOURCE.test(message)) return null;
  const text = activeText(message);
  const command = COMMAND.exec(text);
  if (!command) {
    const single = SINGLE_COMMAND.exec(text);
    if (!single || !(PAYMENT.test(text) || SCHEDULE.test(text) || HISTORY.test(text))) return null;
    const rest = text.slice(single[0].length);
    const grade = SINGLE_GRADE.exec(rest);
    if (!grade) return null;
    if ([...rest.matchAll(new RegExp(SINGLE_GRADE.source, 'gu'))].length !== 1) return null;
    const beforeGrade = rest.slice(0, grade.index).replace(/年级\s*(?:是)?\s*[:：]?\s*$/u, '')
      .split(/[，,；;\n]/u).map(value => value.trim()).filter(Boolean);
    if (beforeGrade.slice(1).some(clause => !SCHEDULE.test(clause) || NEW_TOPIC.test(clause))) return null;
    // A name is the first bounded clause, while grade/timetable may follow in
    // either order. Never consume timetable prose as part of the student name.
    const name = beforeGrade[0]?.trim()
      .replace(/[，,、\s]*(?:年级\s*(?:是)?\s*[:：]?)?\s*$/u, '')
      .replace(/^(?:叫|姓名\s*[:：]?)\s*/u, '').trim() ?? '';
    if (!/^[\p{Script=Han}A-Za-z·]{1,24}$/u.test(name) || UNCERTAIN_NAME.test(name)) return null;
    return [{ name, grade: grade[0] }];
  }
  const rest = text.slice(command[0].length);
  const grade = SHARED_GRADE.exec(rest);
  if (!grade) return null;
  const count = Number(command[1]) || ({ 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 } as Record<string, number>)[command[1]!];
  const names = rest.slice(0, grade.index).replace(/(?:一个|一名|一位)\s*/gu, '、')
    .split(/[，,、\s]+/u).filter(Boolean);
  if (names.length !== count || new Set(names).size !== count
    || names.some(name => !/^[\p{Script=Han}A-Za-z·]{1,24}$/u.test(name) || UNCERTAIN_NAME.test(name))) return null;
  return names.map(name => ({ name, grade: grade[1]! }));
}

function followup(message: string, students: CompositeStudentIntakePolicy['students']): boolean {
  const text = followupText(message);
  if (!text) return false;
  if (CONTINUE.test(text) || continuationClauses(text).some(value => SAME_INTAKE_CONTINUE.test(value) || SAME_INTAKE_RETRY.test(value) || SAME_INTAKE_RESTART.test(value))) return true;
  // A named date answer is sufficient to continue this intake; another child's date is not.
  return students.some(student => text.startsWith(student.name))
    && /\d{1,4}[-/年月日]|上周|本周|周[一二三四五六日天]|(?:用|选|选择)(?:第[一二三四五六七八九十0-9]+个|\s*(?:编号|ID|id))/u.test(text);
}

function scope(students: CompositeStudentIntakePolicy['students'], messages: string[], source: CompositeStudentIntakePolicy['source']): CompositeStudentIntakePolicy {
  const active = messages.map(activeText).join('\n');
  const writes = ['students.create.prepare'];
  if (PAYMENT.test(active)) writes.push('payments.create.prepare');
  if (SCHEDULE.test(active)) writes.push('scheduling.prepare');
  if (HISTORY.test(active) && !messages.some(message => continuationClauses(message).some(value => !SAVED_REPEAT_GUARD.test(value) && ZERO.test(value)))) writes.push('lessons.backfillGroupComplete.prepare');
  return { students, writes, source };
}

/** Only user-authored, explicit group intake may supply authority. A continuation
 * restores proposal scope, never confirms a card or enables direct creation. */
export function assessCompositeStudentIntake(message: string, history: readonly Turn[] = []): CompositeStudentIntakePolicy | null {
  if (message.length > 4000) return null;
  const current = parseStudents(message);
  if (current) return scope(current, [message], 'current');
  const prior = [...history];
  if (prior.at(-1)?.role === 'user' && prior.at(-1)?.content === message) prior.pop();
  const intervening: string[] = [];
  const explicitRestart = continuationClauses(message).some(value => SAME_INTAKE_RETRY.test(value) || SAME_INTAKE_RESTART.test(value) || SAME_INTAKE_CONTINUE.test(value));
  for (const turn of prior.filter(turn => turn.role === 'user').slice(-8).reverse()) {
    if (explicitRestart && isIntakeExplanationQuestion(turn.content)) continue;
    const students = parseStudents(turn.content);
    if (students) {
      if (![...intervening, message].every(value => followup(value, students))) return null;
      return scope(students, [turn.content, ...intervening.reverse(), message], 'continuation');
    }
    // A different instruction/denial/read is a barrier, not a source of authority.
    if (followupText(turn.content) === null) return null;
    intervening.push(turn.content);
  }
  return null;
}
