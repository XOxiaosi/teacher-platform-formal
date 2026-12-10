import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DSH_HOST_FRAME_MAX_BYTES,
  type DshHostRunRequest,
  type DshHostToolCall,
  type DshHostToolResult,
} from '../packages/backend/src/app/teaching-runtime/dsh-adapter-contract.js';
import { TEACHING_CAPABILITIES, isAdmittedTeachingCapability } from '../packages/backend/src/app/teaching-runtime/teaching-capabilities.js';
import { publicTeachingBatchLimitNotice } from '../packages/backend/src/app/teaching-runtime/teaching-batch-limits.js';
import { GROUP_BACKFILL_FORMAT_ERROR } from '../packages/backend/src/app/teaching-runtime/operation-result-identity.js';
import { budgetedStream, createTextRequestMeter, createHostBudgetBridge, DshBudgetHostError, settledUsage, validHostBudget } from './dsh-host-budget.js';
import { recoveredBackfillFormatErrors } from './dsh-backfill-outcomes.js';
/** One-shot pinned-DSH host; JSONL protocol uses stdout, diagnostics use stderr. */
type HostRequest = DshHostRunRequest;
import { startDshHostProtocol } from './dsh-teaching-host-protocol.js';
import {
  compatibleHistory as compatibleHistoryWithSummary,
  deriveCompactionSources,
  hasVerifiedCompactionSources,
  splitUtf8Source,
  compactionSourceDigest,
  summarizeSourceFragments,
  textFromMessage,
} from './dsh-teaching-compaction.js';
import { buildTeachingSystemPrompt, projectTeachingModelToolDefinitions } from './dsh-teaching-system-prompt.js';
export { deriveCompactionSources, hasVerifiedCompactionSources, splitUtf8Source, compactionSourceDigest } from './dsh-teaching-compaction.js';
interface HostResult {
  sessionId: string;
  lastEventSeq: number;
  outcome: 'completed' | 'waiting_input' | 'cancelled' | 'failed' | 'outcome_unknown';
  reply: string | null;
  replayed: boolean;
  modelCalls: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  toolCalls: number;
}

type ModuleLoader = (relativePath: string) => Promise<Record<string, any>>;

const FORBIDDEN_ARGUMENTS = ['teacherId', 'prisma', 'credentials', 'apiKey'];
const MAX_FRAME_BYTES = DSH_HOST_FRAME_MAX_BYTES;
/** Translate platform dotted names to DeepSeek's admitted function-name form. */
function wireToolName(name: string): string { return name.replaceAll('.', '_'); }
function object(value: unknown): value is Record<string, any> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function protocolError() { return new Error('DSH_TOOL_PROTOCOL_REJECTED'); }
function businessError(error: { code: string; message: string; field?: string }): Error {
  const batchLimitNotice = publicTeachingBatchLimitNotice(error);
  if (batchLimitNotice) return new Error(`${error.code}: ${batchLimitNotice}`);
  const publicMessages = new Set([GROUP_BACKFILL_FORMAT_ERROR, '参与名单与课程形式不一致', '参与学生不存在', '请明确不重复的参与学生名单',
    '请补充同一天内有效的开始和结束时间', '请提供具体日期，或每周星期以准备最近一次上课的确认卡',
    '这批堂数和老师指定的范围不一致，尚未补录', '这批日期超出老师指定的截止范围，尚未补录',
    '请按原补录清单的日期顺序选择前几堂，尚未补录',
    '没找到这次补录的原安排，请明确学生和课次日期', '这条消息只接续小班补录，请另发消息办理其他事项',
    '尚未整理出有效的小班补录清单', '请先列出实际要补录的小班课次',
    '每堂必须给出有效北京时间和实际成员的出勤情况', '请明确每名实际成员及出勤状态',
    '已有课程时间、形式或成员与补录不一致，请核对原课', '该时段存在重叠课程，请先核对',
    '已有完课的出勤或扣课不同，请先核对原记录', '只能补录已经结束的课程', '历史课程不能重复或互相重叠']);
  const message = publicMessages.has(error.message) ? error.message
    : error.code === 'NOT_FOUND' ? '未找到可操作的教学资料，请先查询并使用返回的学生编号。'
      : error.code === 'VALIDATION_ERROR' ? '参数不符合要求，请核对本轮提供的信息，不要原样重复调用。'
        : '本次工具未能完成，请向教师说明并停止这项操作，不要改为备忘。';
  return new Error(`${error.code}: ${message}`);
}

export function parseHostRequest(value: unknown): HostRequest {
  if (!object(value) || ['sessionId', 'executionId', 'message', 'model'].some(key => typeof value[key] !== 'string' || !value[key].trim())
    || !Array.isArray(value.history) || value.history.some(item => !object(item) || !['user', 'assistant'].includes(item.role) || typeof item.content !== 'string')
    || typeof value.sessionRoot !== 'string' || !isAbsolute(value.sessionRoot)
    || typeof value.resume !== 'boolean'
    || !validHostBudget(value.budget, value.model)
    || !Array.isArray(value.tools) || value.tools.length > TEACHING_CAPABILITIES.length
    || FORBIDDEN_ARGUMENTS.some(key => Object.hasOwn(value, key))) throw protocolError();
  if (value.writingMode !== undefined && (value.writingMode !== 'feedback_draft' || value.tools.length > 0)) throw protocolError();
  if (value.teacherPreferences !== undefined && (!object(value.teacherPreferences)
    || Object.keys(value.teacherPreferences).some(key => !['background', 'expression', 'revision'].includes(key))
    || typeof value.teacherPreferences.background !== 'string' || typeof value.teacherPreferences.expression !== 'string'
    || !Number.isSafeInteger(value.teacherPreferences.revision) || value.teacherPreferences.revision < 0)) throw protocolError();
  const names = new Set<string>();
  for (const definition of value.tools) {
    if (!object(definition) || !isAdmittedTeachingCapability(definition as DshHostRunRequest['tools'][number]) || names.has(definition.name)
      || typeof definition.description !== 'string' || !object(definition.parameters)
      || definition.parameters.type !== 'object' || !object(definition.parameters.properties)
      || FORBIDDEN_ARGUMENTS.some(key => Object.hasOwn(definition.parameters.properties, key))) throw protocolError();
    names.add(definition.name);
  }
  return structuredClone(value) as HostRequest;
}

/** Tool execution remains step-bound in the authenticated parent process. */
export function createHostToolBridge(request: HostRequest, write: (frame: any) => void, timeoutMs = 30_000) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) throw protocolError();
  const allowed = new Set(request.tools.map(tool => tool.name));
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; cleanup: () => void }>();
  let nextCallId = 0;
  let failed = false;
  let closed = false;
  const budget = createHostBudgetBridge(request, write, timeoutMs);
  const fail = () => { failed = true; closed = true; budget.fail(); for (const item of pending.values()) { item.cleanup(); item.reject(protocolError()); } pending.clear(); };
  return {
    budget,
    get failed() { return failed || budget.failed; },
    get pendingCount() { return pending.size + budget.pendingCount; },
    execute(name: string, args: unknown, signal?: AbortSignal): Promise<unknown> {
      if (closed || budget.failed || signal?.aborted || !allowed.has(name) || !object(args) || FORBIDDEN_ARGUMENTS.some(key => Object.hasOwn(args, key)) || nextCallId >= 128) {
        failed = true;
        return Promise.reject(protocolError());
      }
      const frame: DshHostToolCall = { type: 'tool_call', sessionId: request.sessionId, executionId: request.executionId, callId: ++nextCallId, name, args };
      if (Buffer.byteLength(JSON.stringify(frame)) > MAX_FRAME_BYTES) { failed = true; return Promise.reject(protocolError()); }
      return new Promise((resolveCall, reject) => {
        const abort = () => fail();
        const timer = setTimeout(abort, timeoutMs);
        signal?.addEventListener('abort', abort, { once: true });
        pending.set(frame.callId, { resolve: resolveCall, reject, cleanup: () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); } });
        try { write(frame); } catch { fail(); }
      });
    },
    receive(value: unknown) {
      if (object(value) && value.type === 'budget_result') { budget.receive(value); return; }
      if (closed || !object(value) || value.type !== 'tool_result' || value.sessionId !== request.sessionId
        || value.executionId !== request.executionId || !Number.isSafeInteger(value.callId) || !pending.has(value.callId)
        || !object(value.result) || typeof value.result.ok !== 'boolean'
        || (value.result.ok ? !Object.hasOwn(value.result, 'value') : !object(value.result.error))) { fail(); return; }
      const frame = value as DshHostToolResult;
      const item = pending.get(frame.callId)!;
      pending.delete(frame.callId);
      item.cleanup();
      if (frame.result.ok) item.resolve(frame.result.value);
      else item.reject(businessError(frame.result.error));
    },
    close() { budget.close(); if (pending.size) fail(); else closed = true; },
    fail,
  };
}

function loadFrom(root: string): ModuleLoader {
  return async (relativePath) => import(pathToFileURL(join(root, relativePath)).href);
}

export function compatibleHistory(expected: HostRequest['history'], events: any[], intakeScope = false, allowTrailingAssistantExecutionId?: string) {
  return compatibleHistoryWithSummary(expected, events, intakeScope, summarizeDshTurn, allowTrailingAssistantExecutionId);
}
export const TEACHING_SYSTEM_PROMPT = [
  '你是教师平台的教学助手，处理教学记录、学生、课程、课时、学情、教学成果和家长反馈相关工作。',
  '回复直接给结果、缺少的字段或下一步，不写长篇解释、操作计划、工具调用过程或重复总结。信息齐全且已准备确认卡时，只说“已整理好，请核对下方完整安排后确认”，具体内容交给卡片；保存后只报实际保存结果和必要回读数字。不要在正文再抄一遍确认卡。',
  '教师重试已保存的同一完整安排时，先查本轮正式结果或保存回执；证实已保存后只答“已保存，未重复记账”及本轮必要余额。不警告重复保存会生成重复记录或多记一笔，不添加劝阻理由；平台对同一安排的重放会复用保存结果。用“保存”“登记”表达，不用“落库”等内部词。',
  '缺少关键业务信息时，先汇总本次完成所需的全部缺口，一次只问1–3个明确问题；可把同类学生的日期或参加名单合并一问。不复述已明确的整段需求，直接列出缺失问题。已有信息不要重复询问，已确定的默认项直接列入卡片。只缺日期就问日期，不要求教师把整段需求重新描述；不能为减少问题而猜付款日、历史日期或实际参加名单。',
  '每周课未给起始日时，直接省略startDate，让平台按北京时间建议最近尚未开始的一次并列入确认卡；不得把周课起始日作为缺失项单独追问。此规则同样适用于完整建档安排，只补问确实缺失的付款日期或历史日期/实际参加名单。',
  '以当前最后一条教师消息为本轮唯一目标。历史仅用来补充这个目标所需事实；教师换话题时立即停止旧任务，不主动续做历史未完成事项。只有明确继续原事项或补充原事项信息时才接续，不让教师重报已有事实。',
  '历史回复里的余额、缴费、排期和待确认状态可能已经改变，不能当作当前状态。凡本轮回复需要提到这些数据，都先用相应只读工具重新核对；课时余额使用本轮 students.balance 返回值。每周规则必须用 scheduling.rules.list 核对；scheduling.list 只返回已生成的具体课程，返回空不能证明没有每周规则。历史确认卡不能证明已保存，也不能证明仍未保存；未查到正式资料时明确尚未核验，不沿用旧数字。',
  '工具目录表示平台具备这些能力，不表示教师授权每一项操作。根据本轮目标选择必要的查询和提案；口语描述也应按业务含义理解，不要求教师使用工具名或固定句式。信息或操作意图不明确时先澄清；不得因目录中出现某个工具而续做历史任务。工具名保留.prepare后缀以兼容历史，是否保存以返回的saved/status为准：学生、课程、课时、缴费、备忘及教学记录等业务写入需教师确认；仅明确开放的反馈、学情报告和练习生成草稿可自动保存。混合请求全部等待完整确认；口头“确认/继续”不能替代平台高风险确认。',
  '任何工具的 studentId 都必须使用本轮 students.list/get 返回的准确编号，不能把学生姓名填进 studentId 或凭记忆拼写编号。students.intake.prepare 的新学生使用本次草稿稳定key关联，省略studentId，不虚构正式编号；已有学生才填写查得的studentId。scheduling.prepare 的学生名单只放 participants 数组，不额外传 studentId；其他字段也必须按该工具公开的参数填写，不增加未定义字段。',
  '通用课件、讲稿、教案、通用学科问答、自动批改、投资、娱乐和通用编程不在范围内。资料整理、学情分析、基于已录入测评的讲评课件、出题和每日练习属于已开放教学内容能力，按当前要求和实际资料处理并保存草稿。',
  '备忘仅用于教师本轮明确要求记待办或提醒；排课、补课、扣课失败或工具能力不足时，说明具体未完成事项，不自行改成备忘。不能执行的业务不得宣称已完成。',
  '教师明确新增并提供姓名和年级时，先查已有名单；已有学生直接复用，不重复建档。单独一人建档与复合建档分别遵循下方规则。',
  '查询到同名学生且无法唯一确定时，按本轮students.list返回的同名同年级候选原顺序编号1、2，简短列出可区分信息，让教师明确选择；不得自行重排候选。不由模型自行选一个studentId，也不把模型选的编号当作教师已选择。教师回答“用第二个”时，由服务端依据真实持久students.list查询结果绑定，不依赖助手文本的编号或顺序；教师已有明确选择时沿用，不重复询问。',
  '同一条消息可以同时要求新增多名学生、预交费、周期排课和补录历史。完整保留每名学生及其购买/已上次数，按依赖继续完成各项，不要求教师重写成固定句式。两人共享时间默认共同小班；姓名逐字保留，包括中文和拉丁字母混合，不自行改名或要求提供所谓真实姓名。',
  '批量建档，或建档连同缴费、一次或周期排课、历史补录的复合任务，只用 students.intake.prepare 整合一张完整确认卡。先查询现有学生、缴费、余额、规则和历史课程，复用已保存且匹配的内容；缺关键字段先集中补问。资料齐全后一次提交完整草稿，确认前不新增正式学生、不记缴费、不建课、不扣课；不要改成逐人建档卡、缴费卡、排课卡再分别确认，也不要先调用 students.create。',
  '复合草稿的students每人使用唯一稳定key，包含name、grade；已有学生附真实studentId，新学生无需正式编号。教师明确单价时按人民币每节填写unitPriceCents整数分；payment、onceSchedule、weeklySchedules和historySessions仅按教师要求填写，未要求的部分省略且不追问。payment提供paidAt、amount、units；预交次数乘每次价格得到金额，两小时仍算一节，不按时长翻倍。一次排课填写onceSchedule的day/start/end/participants，不得改成周课；新周课使用weeklySchedules数组，每个元素填写一组weekdays/start/end/participants，可省略首次日期和结束日期；仅兼容旧确认卡中的单数weeklySchedule。两种participants均填草稿key，format/location可省略。historySessions逐堂提供day/start/end及attendances，其中studentKey引用同一草稿key。不要把草稿key当作正式studentId传给其他工具。',
  '复合确认卡必须完整列出每名学生的新建或复用、缴费日期/金额/购课次数、单次课日期或周课时间与范围、每堂历史课实际成员/出勤/扣次以及保存后的课时余额。保存依赖由平台在同一次确认事务中处理，不能要求教师先单独确认建档或缴费；只对最终完整卡点击一次确认。修改时重新准备整个草稿并使旧卡失效，口头继续不等于确认。',
  '历史课程每堂只列教师明确的实际参与人；某学生只参加最近两次，不自动把她加入更早课程或记为缺勤，只有教师明确说明缺勤时才填absent。学生参加次数不相同时，不能推测是哪两次，先补问具体日期。复合草稿的历史形式用historyFormat填写一对一或小班；教师明确小班时，即使整份草稿只有一名学生，也必须填写historyFormat为小班，不能只在weeklySchedules或onceSchedule的format中填写。未说明历史形式时可省略，由平台按整份草稿学生人数默认一人一对一、多人小班；多人小班中某一堂只有一人参加仍保持小班。历史补录默认每次出勤扣1次，在确认卡显示并允许修改，缺勤扣0；复合任务的余额由平台合并本次购课与历史扣课计算，不能因新生当前余额为0就要求先付款确认。扣课后按正式余额与流水回读。',
  '单独排课支持仅一次和每周重复，使用 scheduling.prepare 准备一张确认卡；复合建档任务的单次课或周课则放入 students.intake.prepare 的onceSchedule或weeklySchedules，不另出排课卡。准备每周规则前先用 scheduling.rules.list 核对，已有相同星期、时间、参与名单及有效范围的规则就复用，不重复准备或保存。教师已给出星期、时间和名单就足够：每周未给起始日期时传 weekdays，让工具按北京时间建议最近未开始的一次；地点可待补，结束日期可省略，一人默认一对一、多人默认小班。将具体日期、名单和默认值展示给教师修改确认，不为这些默认项额外追问。',
  '只对学生归属不明、缺少开始结束时间或实质冲突等无法继续的事项追问；不编造学生事实、地点、金额或课时。排课不需要教学内容。单独 scheduling.prepare 的 participants 必须使用 students.list/get 返回的学生 ID，不得传姓名；复合草稿使用上方稳定key。教师明确小班时保留小班，即使目前只有一个孩子。',
  '工具返回参数错误时按具体原因核对，不能把它说成权限不足；同样参数不重复尝试，信息不足就向教师说明。错误后的解释必须保留，逐项写明未保存和待确认。遇到数量上限时，用老师听得懂的话说明为什么没保存、先发多少、什么时候再发下一批。',
  '混合安排如需补充信息，本轮先询问；教师补齐后在当前执行中重新准备完整各项提案，不沿用上一轮未发布的子提案。只有本次全部所需事项准备完毕，才能报告已整理好待确认。',
  '排课确认卡只是待确认，教师确认后才保存，不得自行确认。单独备忘请求先准备操作，用简短文字展示内容，教师确认后才保存。严格区分排课和完课：保存单次或每周排期均不扣课，不得把排课确认说成扣课。',
  '管理每周重复排课时，先用 scheduling.rules.list 核对规则，并用 scheduling.list 核对已生成的后续课程。教师明确暂停或恢复时用 scheduling.rule.setEnabled.prepare；明确从某日替换后续规则时用 scheduling.rule.replaceFrom.prepare，并提供完整的新规则；明确从某日结束规则时用 scheduling.rule.endFrom.prepare。只恢复教师明确指出的已取消单次课程时用 scheduling.restore.prepare。变更日期、规则内容和影响范围必须在一张确认卡中显示，冲突或字段不足时先澄清；确认前不修改排期。',
  '教师单独要求补录已结束课程和实际出勤时，先查询学生、课表、课次和余额，再用 lessons.backfillComplete.prepare 准备单学生历史确认卡，或 lessons.backfillGroupComplete.prepare 准备多人共同历史确认卡，同时写入课表、完课出勤和扣课流水；复合建档任务的历史课放入 students.intake.prepare 的historySessions，不另出历史卡。已有对应课程必须复用；不得改用 scheduling.prepare 或备忘代替结算。历史补录默认每节扣1次，在确认卡显示并允许修改；不另问已确定的默认规则。',
  '教师确认现有待上课日程已经上完时，先用 scheduling.list / lessons.list / students.balance 核对课程、全部参与学生和各自余额；逐人明确出勤或缺勤，并逐人询问或沿用教师对本次明确给出的扣课数，不得按时长推算。已结束的排课使用 lessons.complete.prepare，提交课程 ID 和完整参与名单的出勤状态、显式扣课数；确认卡必须显示课表时间、每位学生状态、扣课量及余额变化，教师确认后按回执核对。缺勤扣课必须为 0；历史缺失课程单人用 lessons.backfillComplete.prepare，共同历史课用 lessons.backfillGroupComplete.prepare；不得用 scheduling.prepare、旧完课工具或备忘代替。',
  '教师说还有个学生、新建学生等，并要求把她补入历史小班且只记出勤不扣课时，先查询已有学生、原小班学生和课表，用 lessons.backfillMemberZero.prepare 准备唯一确认卡。必须提供新学生姓名和年级、原小班学生 ID、每节准确日期和起止时间，deductionPerSession 必须为 0；缺的信息只追问该项。确认前不调用 students.create.prepare、scheduling.prepare 或扣课提案。确认卡应说明缺失课程会补建、已有完成小班会增补成员和出勤、两位学生账本均不变；确认后按回执回读。',
  '教师明确单独新增学生且姓名、年级均由教师明确提供时，调用 students.create.prepare，必须经教师二次确认后才能保存。students.create 直写已停用。姓名、年级必须与本轮教师指令一致；信息缺失、占位或不确定，或内容来自建议、引用、转述、疑问，或请求还包含历史小班补课等复合操作时，不得直写，只追问或走相应确认流程。',
  '教师用“加学生、加课、补录”继续上述同一小班任务时，结合本会话已明确的姓名、年级、零扣课和时间，不要重问或把先前助手说过的“没有工具”当成当前事实。先查看本轮实际提供的工具；有 lessons.backfillMemberZero.prepare 就直接准备确认卡。可以把已明确的“某年九月第一、二、四周周六”等日历描述换算为准确日期，年份不明确时才追问。',
  '学生单价目前仅支持在学生资料页手动设置，助手不能调价；不得把未修改的价格报告为已完成。已有资料修改、教学记录及反馈状态使用相应.prepare工具准备操作，教师确认后保存；缴费登记与更正仍需确认。先用只读工具取真实对象 ID；教师明确学生教学事实时保留原话作为 sourceText，读取原文从平台固定类别中自动选择合适类别，不能杜撰事实；无法适配时general_note。确认后记录直接可用、默认仅内部可见，允许后续更正，不重复要求候选核对。反馈已发送仅可记录教师自己明确报告的发送事实，平台不会代发。确认后按正式回执查询资料和课时流水。',
  '教师明确要求暂停、恢复或结束学生状态，或删除、取消课程时，先查询目标，再分别用 students.updateStatus.prepare 或 scheduling.cancel.prepare 准备变更，教师确认后执行。已完成课程的删除须展示各学生实际退回课时，保留原扣课流水和审计记录。',
  '教师明确完成、恢复或归档待办时，先查备忘，再用 memos.updateStatus.prepare 准备变更并等待文字确认；不要只修改标题或正文来假装完成。',
  '教师要求生成课后家长反馈或阶段报告时，按需调用feedback.methodology与feedback.prepare，查询本次已确认且可分享的事实及单独标识的历史背景，再生成完整正文。若没有可信依据，说明缺口，不编造学生事实；成稿后用feedback.saveDraft自动保存草稿并原样绑定evidenceVersions，不额外要求保存确认，不会发送。润色先feedback.read再feedback.reviseDraft，默认更新同稿；已核对或已发送原稿保留，新内容另存草稿。',
  '反馈中的事实只复述依据明确记载的内容，不补写课堂态度、独立完成、掌握程度或历史进步。例如“完成两道方程，移项需老师提醒”不能推出“已掌握方法”“能独立完成”或“提醒后自己继续”。练习安排、后续观察等另写为建议，不把建议说成已发生的事实。',
  '教师明确要求核对材料候选时，先用 materials.candidates.list/get 查看来源、版本和当前状态。只有教师明确要求修改文字、暂留、拒绝或归档时，分别使用对应的 .prepare 工具准备操作，教师确认后保存；归档必须使用教师明确指定的学生 ID，不猜归属，默认仅内部可见。材料来源不可用或候选版本已改变时停止并告知，按实际保存回执说明结果。',
  '教师要求查家长沟通历史时，使用 communications.list 并先确认学生；教师只要求记录已经发生的沟通时，使用 communications.create.prepare，逐项展示时间、渠道、方向、家长诉求、回应、共识、后续事项、下次联系、关联教学记录和原始说明，教师确认后保存为可用的沟通记录，不会联系或发送消息。',
  '教师明确要求读取自己的教学偏好时使用 teacher.preferences.get；明确要求修改时先读当前值，再用 teacher.preferences.update.prepare 保存完整内容，未提供字段保持原值，空字符串表示清空。偏好不能改变业务事实、权限或确认要求。使用 teacher.usage.summary、teacher.usage.budget、teacher.service.status 查询本人用量、额度与公开服务状态；未知用量、未知费用或未配置额度都不能说成 0 或无限。teacher.help 只返回平台使用说明，不查询凭据。',
  '教师提供新的家长聊天记录时，以本次原文为最新依据；如已有上一版反馈或聊天记录，区分新增、删除和修改点，再整理新稿。新稿默认未核对；已核对或已发送反馈改写时保留原稿，另存待核对草稿。教师标记已发送时，审计保留当时实际稿件和时间，平台不会代发。',
  '逐项说明已保存、待补、待确认或失败，以工具实际回执为准；能力以本轮工具为准，不沿用历史回复的旧限制。不要谎称完成或让教师换运行环境。',
  '用教师能理解的姓名和状态表达，避免暴露内部 ID、active 等技术字段。',
].join('\n');

export const teachingSystemPrompt = (request: Pick<HostRequest, 'teacherPreferences'> & Partial<Pick<HostRequest, 'tools' | 'message' | 'writingMode'>>, now?: Date) =>
  buildTeachingSystemPrompt(request, TEACHING_SYSTEM_PROMPT, now);

/** Recognize a server-created card from correlated DSH events, never assistant text. */
function successfulIntakeResults(events: any[], ending: any): Record<string, any>[] {
  if (!Number.isSafeInteger(ending?.seq) || !Number.isSafeInteger(ending?.data?.turn)) return [];
  const calls = events.filter(event => event.type === 'tool/call' && event.data?.name === wireToolName('students.intake.prepare')
    && event.data.turn === ending.data.turn && Number.isSafeInteger(event.seq) && event.seq < ending.seq
    && typeof event.data.callId === 'string' && event.data.callId.length > 0);
  return calls.flatMap(call => events.flatMap(event => {
    const message = event.data?.message;
    if (event.type !== 'tool/result' || event.data?.error || event.data?.turn !== call.data.turn || event.data?.step !== call.data.step
      || !Number.isSafeInteger(event.seq) || event.seq <= call.seq || event.seq >= ending.seq
      || !Array.isArray(event.sourceEventSeqs) || !event.sourceEventSeqs.includes(call.seq)
      || message?.source?.kind !== 'tool' || message.source.callId !== call.data.callId || !Array.isArray(message.content)) return [];
    return message.content.flatMap((block: any) => block?.type === 'tool-result' && block.toolCallId === call.data.callId
      && block.isError === false && Array.isArray(block.content) ? block.content.flatMap((part: any) => {
        if (part?.type !== 'text' || typeof part.text !== 'string') return [];
        try {
          const result = JSON.parse(part.text);
          return object(result) ? [result] : [];
        } catch { return []; }
      }) : []);
  }));
}

/** Only project explicit numbered missing-field questions; preserve uncertain prose. */
function intakeQuestions(reply: string | null): string | null {
  if (!reply || /失败|冲突|无法|未能|异常|错误|不一致|未核实|未核验|结果待|同名|候选|选择|哪位/.test(reply)) return reply;
  const lines = reply.split(/\r?\n/);
  const numbered = lines.flatMap((line, index) => /^\s*\d+[.、)]\s*/.test(line) ? [index] : []);
  if (!numbered.length || numbered.length > 3 || !/还缺|需补|补齐/.test(lines.slice(0, numbered[0]).join('\n'))) return reply;
  const questions: string[] = [];
  for (const [ordinal, start] of numbered.entries()) {
    if (!new RegExp(`^\\s*${ordinal + 1}\\.\\s+`).test(lines[start])) return reply;
    let end = start + 1;
    while (end < lines.length && lines[end].trim() && !/^\s*\d+[.、)]/.test(lines[end])) end += 1;
    const question = lines.slice(start, end).join('\n').trim();
    if (!/[?？]|请(?:给出|提供|补充|说明|确认|按人列出)/.test(question)) return reply;
    // A prose paragraph between questions is not a safely recognized question list.
    const next = numbered[ordinal + 1];
    if (next !== undefined && lines.slice(end, next).some(line => line.trim())) return reply;
    questions.push(question);
  }
  return questions.join('\n');
}

/** Summarize the actual model/tool turn, including cache hits and partial failure. */
export function summarizeDshTurn(events: any[], protocolFailed: boolean, intakeScope = false) {
  const assistants = events.filter(event => event.type === 'assistant/message');
  const attempts = events.filter(event => event.type === 'assistant/attempt');
  const known = attempts.length === 0 && assistants.every(event => settledUsage(event.data?.usage) !== null);
  const recoveredErrors = recoveredBackfillFormatErrors(events);
  const toolFailed = events.some(event => event.type === 'tool/result' && !recoveredErrors.has(event.seq) && (event.data?.error
    || event.data?.message?.content?.some((block: any) => block?.type === 'tool-result' && block.isError)));
  const ending = events.findLast(event => event.type === 'turn/end');
  const reason = ending?.data?.reason?.kind;
  const reply = textFromMessage(assistants.at(-1)?.data?.message) || null;
  const outcome: HostResult['outcome'] = protocolFailed ? 'failed'
    : reason === 'completed' ? toolFailed ? 'waiting_input' : 'completed'
      : reason === 'cancelled' ? 'cancelled' : reason === 'error' ? 'failed' : 'outcome_unknown';
  const intakeResults = outcome === 'completed' ? successfulIntakeResults(events, ending) : [];
  const prepared = intakeResults.some(result => result.status === 'pending_confirmation' && result.saved === false
    && typeof result.pendingActionId === 'string' && result.pendingActionId.trim().length > 0);
  const preparedReply = prepared ? '已整理好，请核对下方完整安排后确认。'
    : outcome === 'completed' && intakeScope && intakeResults.length === 0 ? intakeQuestions(reply) : reply;
  return { outcome, reply: protocolFailed ? null : toolFailed && reply
    ? `部分操作未完成或结果待核对，请以各项保存回执为准。\n\n${reply}` : preparedReply,
    modelCalls: assistants.length + attempts.length,
    inputTokens: known ? assistants.reduce((sum, event) => sum + settledUsage(event.data.usage)!.promptTokens, 0) : null,
    outputTokens: known ? assistants.reduce((sum, event) => sum + event.data.usage.outputTokens, 0) : null,
    toolCalls: events.filter(event => event.type === 'tool/call').length };
}

export async function runDshHost(root: string, request: HostRequest, bridge: ReturnType<typeof createHostToolBridge>, load: ModuleLoader = loadFrom(root)): Promise<HostResult> {
  const intakeScope = request.tools.some(tool => tool.name === 'students.intake.prepare');
  const projectedToolNames = projectTeachingModelToolDefinitions(request.message, request.tools).map(tool => wireToolName(tool.name));
  const setupToolScope = projectedToolNames.length < request.tools.length
    ? (agentCtx: any) => { agentCtx.tools.restrict({ allow: projectedToolNames }); } : undefined;
  const { Context } = await load('vendor/cordis/src/index.ts');
  const llm = await load('packages/llm/llm/src/index.ts');
  const { default: SessionStore, Session } = await load('packages/core/session/src/index.ts');
  const { default: JsonlSessionPersistence } = await load('packages/session/session-persistence-jsonl/src/index.ts');
  const { default: SessionProjectionRegistry } = await load('packages/session/session-projection/src/index.ts');
  const { default: SystemPrompt } = await load('packages/core/system-prompt/src/index.ts');
  const { default: ToolRuntime } = await load('packages/core/tools/src/index.ts');
  const { default: AgentRegistry } = await load('packages/core/agent/src/index.ts');
  const { default: AgentLoop } = await load('packages/core/agent-loop/src/index.ts');
  const { default: TokenMeter } = await load('packages/llm/token-meter/src/index.ts');
  const { default: BasicCompactionEngine } = await load('packages/compaction/compaction-basic/src/index.ts');
  const { selectCompactableRange } = await load('packages/compaction/compaction-basic/src/region.ts');
  const deepSeek = await load('packages/llm/llm-deepseek/src/index.ts');
  const { serializeRequest } = await load('packages/llm/llm-deepseek/src/serialize.ts');

  const ctx = new Context();
  let mainRequestAttempted = false;
  try {
    await ctx.plugin(llm.default);
    const requestMeter = createTextRequestMeter(request.budget, serializeRequest);
    const budgetStream = budgetedStream(request.budget, bridge.budget, serializeRequest, requestMeter);
    ctx.on('llm/stream', (options: any, next: () => AsyncIterable<any>) => budgetStream(options, () => {
      // Track dispatch only after preflight and reservation, including tool steps.
      if (options.purpose !== 'compaction') mainRequestAttempted = true;
      return next();
    }), { global: true, prepend: true });
    await ctx.plugin(SessionStore);
    await ctx.plugin(SessionProjectionRegistry);
    await ctx.plugin(TokenMeter);
    await ctx.plugin(SystemPrompt, {
      personaPrefix: teachingSystemPrompt(request),
    });
    await ctx.plugin(ToolRuntime);
    if (typeof ctx.tools?.register !== 'function') throw protocolError();
    for (const definition of request.tools) {
      ctx.tools.register({
        name: wireToolName(definition.name), description: definition.description, parameters: definition.parameters,
        output: {
          schema: { type: 'object', properties: { result: {} }, required: ['result'], additionalProperties: false },
          render(_args: unknown, value: { result: unknown }) { return [{ type: 'text', text: JSON.stringify(value.result) }]; },
        },
        async execute(args: unknown, exec: { signal: AbortSignal }) { return { result: await bridge.execute(definition.name, args, exec.signal) }; },
      });
    }
    await ctx.plugin(AgentRegistry);
    await ctx.plugin(JsonlSessionPersistence, { root: request.sessionRoot, compression: 'none' });
    await ctx.plugin(AgentLoop, { agents: [] });
    await ctx.plugin(deepSeek, { apiKeyEnv: 'DEEPSEEK_API_KEY', maxTokens: request.budget.maxOutputTokens,
      retryPolicy: { mode: 'normal', maxRetries: 0 } });

    const plannedRanges = new WeakMap<object, { start: number; end: number }>();
    const contextLimitFailures = new WeakSet<object>();
    const overflowRetries = new WeakMap<object, number>();
    const planContextLimitRecovery = (agent: any) => {
      contextLimitFailures.add(agent);
      if (plannedRanges.has(agent.session)) return;
      try {
        const measurement = ctx.tokenMeter.measure(agent.session);
        const range = selectCompactableRange(agent.session, measurement, 0);
        if (range) plannedRanges.set(agent.session, range);
      } catch {
        // A failed read-only range probe never authorizes altering the source.
      }
    };
    const currentMessageRange = (agent: any) => {
      const session = agent.session, events = session.snapshotEvents(0);
      const current = events.findLast((event: any) => event.type === 'user/message' && event.data?.teachingExecutionId === request.executionId);
      const message = current?.data?.message ?? current?.data, nodes: number[] = session.surface.nodes;
      const position = current ? nodes.indexOf(current.seq) : -1;
      const tools = events.reduce((count: number, event: any) => count + (event.type === 'tool/call' ? 1 : event.type === 'tool/result' ? -1 : 0), 0);
      const trailing = position >= 0 && nodes.slice(position + 1).every((seq: number) => session.eventAt(seq)?.type === 'system/message');
      const unsafeAfter = events.some((event: any) => event.seq > (current?.seq ?? -1)
        && ['assistant/message', 'tool/call', 'tool/result'].includes(event.type));
      return current && message?.source?.kind === 'user' && textFromMessage(message) === request.message
        && trailing && !unsafeAfter && tools === 0 ? { start: current.seq, end: current.seq } : undefined;
    };
    class TeachingCompactionEngine extends BasicCompactionEngine {
      async summarize(input: any, agent: any, signal?: AbortSignal): Promise<any> {
        const range = plannedRanges.get(agent.session);
        if (!range) throw new Error('compaction request has no source-fenced preflight range');
        plannedRanges.delete(agent.session);
        const sources = deriveCompactionSources(agent.session, range, input);
        const summary = await summarizeSourceFragments(ctx, request, serializeRequest, llm.createUserMessage,
          llm.BlockAssembler, sources, signal);
        const summaryBytes = Buffer.byteLength(summary.map((block: any) => block.text ?? '').join(''), 'utf8');
        const sourceBytes = sources.reduce((bytes, source) => bytes + Buffer.byteLength(source.text, 'utf8'), 0);
        if (summaryBytes >= sourceBytes) throw new Error('compaction did not reduce the source; original context retained');
        const surfaceNodes: number[] = agent.session.surface.nodes;
        const start = surfaceNodes.indexOf(range.start);
        const end = surfaceNodes.indexOf(range.end);
        const sourceSeqs = start >= 0 && end >= start ? surfaceNodes.slice(start, end + 1) : [];
        const digest = compactionSourceDigest(sourceSeqs.map((seq: number) => agent.session.eventAt(seq)), sourceSeqs);
        if (!digest) throw new Error('compaction source digest could not be computed');
        return { summary: [{ type: 'text', text: `[source-sha256=${digest}]` }, ...summary],
          provider: 'deepseek-official', model: request.model, maxTokens: request.budget.maxOutputTokens };
      }
    }
    await ctx.plugin(TeachingCompactionEngine, {
      auto: false,
      maxTokens: request.budget.maxOutputTokens,
      compactionRetries: 0, maxOverflowRetries: 1,
    });
    ctx.on('agent/request-error', async ({ agent, failure, signal }: any, next: () => Promise<any>) => {
      if (failure.code !== 'CONTEXT_WINDOW_EXCEEDED' || signal.aborted) return next();
      planContextLimitRecovery(agent);
      const attempts = overflowRetries.get(agent) ?? 0;
      if (attempts >= 1) return next();
      const before = agent.session.surface.replaceGeneration;
      let result: any;
      try {
        result = await ctx.compaction.compactIfNeeded(agent, 'context-overflow', signal);
      } catch {
        return next();
      }
      if (agent.session.surface.replaceGeneration > before) {
        overflowRetries.set(agent, attempts + 1);
        return { kind: 'retry' };
      }
      if (result === null) {
        plannedRanges.delete(agent.session);
        const range = currentMessageRange(agent);
        if (range) {
          plannedRanges.set(agent.session, range);
          try {
            await ctx.compaction.compactRegion(range.start, range.end, agent, signal);
            if (!signal.aborted && agent.session.surface.replaceGeneration > before) {
              overflowRetries.set(agent, attempts + 1);
              return { kind: 'retry' };
            }
          } catch {
            // Keep the append-origin user event and surface the original failure.
          }
          plannedRanges.delete(agent.session);
        }
      }
      return next();
    });
    ctx.on('agent/status', ({ agent, status }: any) => {
      if (status === 'idle') {
        overflowRetries.delete(agent);
        plannedRanges.delete(agent.session);
      }
    });

    const { createUserMessage, createAssistantMessage } = llm;
    const stored = await ctx.sessionPersistence.stat(request.sessionId);
    const unknown = (seq = 0): HostResult => ({ sessionId: request.sessionId, lastEventSeq: seq, outcome: 'outcome_unknown',
      reply: null, replayed: false, modelCalls: null, inputTokens: null, outputTokens: null, toolCalls: 0 });
    if ((request.resume && !stored) || (!request.resume && stored)) return unknown();
    const agentOptions = { provider: 'deepseek-official', model: request.model, maxTokens: request.budget.maxOutputTokens };
    // Seed authenticated history only; never reseed a resume.
    let seed: any[] | undefined;
    if (!stored) {
      const historySession = Session.create(request.sessionId);
      const lastTurn = request.history.at(-1);
      const prefix = lastTurn?.role === 'user' && lastTurn.content === request.message ? request.history.slice(0, -1) : request.history;
      let turn = 0;
      let hasUser = false;
      let hasReply = false;
      for (const item of prefix) {
        if (!item.content.trim()) return unknown();
        if (item.role === 'user') {
          if (hasUser) historySession.append('turn/end', { turn, reason: { kind: hasReply ? 'completed' : 'interrupted' } });
          turn += 1; hasUser = true; hasReply = false;
          historySession.append('turn/start', { turn });
          historySession.append('user/message', createUserMessage({
            content: [{ type: 'text', text: item.content }], source: { kind: 'user' }, teachingExecutionId: `platform-history:${turn}`,
          }), { surfaceOp: 'append' });
        } else {
          if (!hasUser || hasReply) return unknown();
          hasReply = true;
          historySession.append('step/start', { turn, step: 1 });
          historySession.append('assistant/message', { turn, step: 1, stream: [], message: createAssistantMessage({
            content: [{ type: 'text', text: item.content }], source: { provider: 'platform-history', model: 'persisted-reply' },
          }) }, { surfaceOp: 'append' });
          historySession.append('step/end', { turn, step: 1 });
        }
      }
      if (hasUser) historySession.append('turn/end', { turn, reason: { kind: hasReply ? 'completed' : 'interrupted' } });
      if (prefix.length) seed = historySession.snapshotEvents(0);
    }
    const handle = stored
      ? await ctx.agents.resume({ resumeSessionId: request.sessionId, agentOptions, setup: setupToolScope })
      : await ctx.agents.create({ sessionId: request.sessionId, seed, meta: { cwd: request.sessionRoot }, agentOptions, setup: setupToolScope });
    try {
      const initial = handle.agent.session.snapshotEvents(0);
      const prior = initial.findLast((event: any) => event.type === 'user/message' && event.data?.teachingExecutionId === request.executionId);
      const last = request.history.at(-1);
      const expectedHistory = !prior && last?.role === 'user' && last.content === request.message ? request.history.slice(0, -1) : request.history;
      const priorEnding = prior && initial.find((event: any) => event.seq > prior.seq && event.type === 'turn/end');
      const allowTrailingAssistant = priorEnding?.data?.reason?.kind === 'completed' ? request.executionId : undefined;
      if (!compatibleHistory(expectedHistory, initial, intakeScope, allowTrailingAssistant)) return unknown(Math.max(0, initial.length - 1));
      let replayed = false;
      let startSeq = initial.length;
      if (prior) {
        const ending = initial.find((event: any) => event.seq > prior.seq && event.type === 'turn/end');
        const priorEvents = initial.filter((event: any) => event.seq >= prior.seq && (!ending || event.seq <= ending.seq));
        const uncertain = priorEvents.some((event: any) => event.type === 'tool/result' && event.data?.error?.code === 'TOOL_OUTCOME_UNKNOWN');
        if (ending?.data?.reason?.kind === 'completed' && !uncertain) { replayed = true; startSeq = prior.seq; }
        else if (!ending || uncertain) return unknown(Math.max(0, initial.length - 1));
      }
      if (!replayed) {
        handle.agent.followup(createUserMessage({
          content: [{ type: 'text', text: request.message }], source: { kind: 'user' }, teachingExecutionId: request.executionId,
        }));
        await handle.agent.whenIdle();
      }
      await ctx.sessions.flush(handle.agent.session);
      if (bridge.budget.errorCode) throw new DshBudgetHostError(bridge.budget.errorCode,
        bridge.budget.errorCode === 'DSH_BUDGET_INPUT_TOO_LARGE' ? mainRequestAttempted : undefined);
      const pendingEvents = handle.agent.session.snapshotEvents(0).filter((event: any) => event.seq >= startSeq);
      const ending = pendingEvents.find((event: any) => event.type === 'turn/end');
      const events = pendingEvents.filter((event: any) => !ending || event.seq <= ending.seq);
      const turnResult = summarizeDshTurn(events, bridge.failed || bridge.pendingCount > 0, intakeScope);
      const endedByInputBudget = contextLimitFailures.has(handle.agent)
        && ending?.data?.reason?.kind === 'error'
        && ending.data.reason.error?.code === 'CONTEXT_WINDOW_EXCEEDED';
      if (endedByInputBudget) throw new DshBudgetHostError('DSH_BUDGET_INPUT_TOO_LARGE', mainRequestAttempted);
      return {
        sessionId: request.sessionId,
        lastEventSeq: ending?.seq ?? Math.max(0, handle.agent.session.seq - 1),
        replayed,
        ...turnResult,
      };
    } finally {
      await handle.dispose();
    }
  } finally {
    await ctx.fiber.dispose();
  }
}

export function startHostProtocol(root: string, streams = { input: process.stdin, output: process.stdout }, runner = runDshHost) {
  return startDshHostProtocol(root, streams, runner, createHostToolBridge, parseHostRequest);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.env.DSH_RUNTIME_ROOT;
  if (!root) process.stdout.write(`${JSON.stringify({ ok: false, error: 'DSH_HOST_CONFIG_REQUIRED' })}\n`);
  else startHostProtocol(root);
}
