import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
import type { DshHostRunRequest, DshHostToolCall, DshHostToolResult } from '../packages/backend/src/app/teaching-runtime/dsh-adapter-contract.js';

/**
 * One-shot host for the pinned DSH source tree. The formal backend starts this
 * file with tsx so the teacher-platform checkout does not vendor a second copy
 * of DSH. Stdout is a JSONL protocol; diagnostics stay on stderr.
 */

type HostRequest = DshHostRunRequest;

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

const QUERY_NAMES = new Set(['students.get', 'students.list', 'students.balance', 'scheduling.list',
  'lessons.list', 'payments.list', 'feedback.list', 'memos.list', 'students.records.list', 'students.ledger', 'feedback.context']);
const WRITE_NAMES = new Set(['students.create.prepare', 'scheduling.prepare', 'memos.prepare', 'lessons.backfillComplete.prepare', 'lessons.backfillMemberZero.prepare',
  'students.updateProfile.prepare', 'students.updateStatus.prepare', 'scheduling.reschedule.prepare', 'scheduling.cancel.prepare', 'lessons.updateRecord.prepare',
  'payments.create.prepare', 'payments.update.prepare', 'students.records.capture.prepare',
  'memos.update.prepare', 'memos.updateStatus.prepare', 'feedback.updateContent.prepare', 'feedback.updateStatus.prepare', 'feedback.draft.create.prepare']);
const ALLOWED_TOOL_NAMES = new Set([...QUERY_NAMES, ...WRITE_NAMES]);
const FORBIDDEN_ARGUMENTS = ['teacherId', 'prisma', 'credentials', 'apiKey'];
const MAX_FRAME_BYTES = 1024 * 1024;
/** DeepSeek function names accept only letters, numbers, `_` and `-`; the
 * platform keeps dotted names and translates them only inside the host. */
function wireToolName(name: string): string { return name.replaceAll('.', '_'); }
function object(value: unknown): value is Record<string, any> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function protocolError() { return new Error('DSH_TOOL_PROTOCOL_REJECTED'); }
function businessError(error: { code: string; message: string }): Error {
  // Preserve actionable public validation; never pass arbitrary internal text.
  const publicMessages = new Set(['参与名单与课程形式不一致', '参与学生不存在', '请明确不重复的参与学生名单',
    '请补充同一天内有效的开始和结束时间', '请提供具体日期，或每周星期以准备最近一次上课的确认卡']);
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
    || !Array.isArray(value.tools) || value.tools.length > ALLOWED_TOOL_NAMES.size
    || FORBIDDEN_ARGUMENTS.some(key => Object.hasOwn(value, key))) throw protocolError();
  const names = new Set<string>();
  for (const definition of value.tools) {
    if (!object(definition) || !ALLOWED_TOOL_NAMES.has(definition.name) || names.has(definition.name)
      || (QUERY_NAMES.has(definition.name) ? definition.sideEffect !== 'read' : definition.sideEffect !== 'create')
      || ![undefined, 'none'].includes(definition.confirmation)
      || typeof definition.description !== 'string' || !object(definition.parameters)
      || definition.parameters.type !== 'object' || !object(definition.parameters.properties)
      || FORBIDDEN_ARGUMENTS.some(key => Object.hasOwn(definition.parameters.properties, key))) throw protocolError();
    names.add(definition.name);
  }
  return structuredClone(value) as HostRequest;
}

/** One invocation, no direct database/network/shell access. Parent-side
 * execute is the step-bound runtime tool, so successful and denied calls are
 * auditable. */
export function createHostToolBridge(request: HostRequest, write: (frame: DshHostToolCall) => void, timeoutMs = 30_000) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) throw protocolError();
  const allowed = new Set(request.tools.map(tool => tool.name));
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; cleanup: () => void }>();
  let nextCallId = 0;
  let failed = false;
  let closed = false;
  const fail = () => { failed = true; closed = true; for (const item of pending.values()) { item.cleanup(); item.reject(protocolError()); } pending.clear(); };
  return {
    get failed() { return failed; },
    get pendingCount() { return pending.size; },
    execute(name: string, args: unknown, signal?: AbortSignal): Promise<unknown> {
      if (closed || signal?.aborted || !allowed.has(name) || !object(args) || FORBIDDEN_ARGUMENTS.some(key => Object.hasOwn(args, key)) || nextCallId >= 128) {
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
    close() { if (pending.size) fail(); else closed = true; },
    fail,
  };
}

function loadFrom(root: string): ModuleLoader {
  return async (relativePath) => import(pathToFileURL(join(root, relativePath)).href);
}

function textFromMessage(message: any): string {
  if (!message || typeof message !== 'object' || !Array.isArray(message.content)) return '';
  return message.content
    .filter((block: any) => block?.type === 'text' && typeof block.text === 'string')
    .map((block: any) => block.text)
    .join('');
}

export function compatibleHistory(expected: HostRequest['history'], events: any[]) {
  // Compare platform turns, not internal model/tool chatter. A retry appends
  // another DSH attempt for the same execution, but remains one platform turn.
  const executions = new Map<string, Array<{ role: string; content: string }>>();
  const userEvents = events.filter(event => event.type === 'user/message');
  for (const [index, user] of userEvents.entries()) {
    const next = userEvents[index + 1];
    const turn = events.filter(event => event.seq > user.seq && (!next || event.seq < next.seq));
    const end = turn.find(event => event.type === 'turn/end');
    const items = [{ role: 'user', content: textFromMessage(user.data?.message ?? user.data) }];
    const reply = end?.data?.reason?.kind === 'completed' ? summarizeDshTurn(turn, false).reply ?? '' : '';
    if (reply) items.push({ role: 'assistant', content: reply });
    executions.set(user.data?.teachingExecutionId ?? `legacy:${user.seq}`, items);
  }
  const history = [...executions.values()].flat();
  return expected.every((item, index) => item.role === history[index]?.role && item.content === history[index]?.content)
    && (history.length === expected.length || (history.length === expected.length + 1 && history.at(-1)?.role === 'assistant'));
}

export const TEACHING_SYSTEM_PROMPT = [
  '你是教师平台的教学助手，只处理教学记录、学生、课程、课时和家长反馈相关工作。',
  '以当前最后一条教师消息为本轮唯一目标。历史仅用来补充这个目标所需事实；教师换话题时立即停止旧任务，不主动续做历史未完成事项。只有明确继续原事项或补充原事项信息时才接续，不让教师重报已有事实。',
  '课件/PPT/讲稿/教案生成、通用学科问答、出题批改、投资、娱乐及通用编程不在范围内；简短说明可支持的教学管理事项并结束，不生成内容，不查询学生、不执行旧任务、不准备备忘。必要的平台使用说明可以回答。',
  '备忘仅用于教师本轮明确要求记待办或提醒；排课、补课、扣课失败或工具能力不足时，说明具体未完成事项，不自行改成备忘。不能执行的业务不得宣称已完成。',
  '教师明确新增并提供姓名和年级时，先查已有名单再创建；已有学生直接复用，不重复建档。',
  '排课支持仅一次和每周重复，使用 scheduling.prepare 直接准备一张确认卡。教师已给出星期、时间和名单就足够：每周未给起始日期时传 weekdays，让工具按北京时间建议最近未开始的一次；地点可待补，结束日期可省略，一人默认一对一、多人默认小班。将具体日期、名单和默认值展示给教师修改确认，不为这些默认项额外追问。',
  '只对学生归属不明、缺少开始结束时间或实质冲突等无法继续的事项追问；不编造学生事实、地点、金额或课时。排课不需要教学内容。participants 必须使用 students.list/get 返回的学生 ID，不得传姓名。教师明确小班时保留小班，即使目前只有一个孩子。',
  '工具返回参数错误时按具体原因核对，不能把它说成权限不足；同样参数不重复尝试，信息不足就向教师说明。错误后的解释必须保留，逐项写明未保存和待确认。',
  '排课和备忘确认卡只是待确认，教师确认后才保存，不得自行确认。严格区分排课和完课：保存单次或每周排期均不扣课，不得把排课确认说成扣课。',
  '教师明确补录已结束课程、实际出勤并给出每节扣课数量时，先查询学生、课表、课次和余额，再用 lessons.backfillComplete.prepare 准备一张同时写入课表、完课出勤和扣课流水的确认卡。已有对应课程必须复用；不得改用 scheduling.prepare 或备忘代替结算。两节合计扣 2 次等明确数量可换算为每节 1 次；数量不明确时只追问这一项。',
  '教师说还有个学生、新建学生等，并要求把她补入历史小班且只记出勤不扣课时，先查询已有学生、原小班学生和课表，用 lessons.backfillMemberZero.prepare 准备唯一确认卡。必须提供新学生姓名和年级、原小班学生 ID、每节准确日期和起止时间，deductionPerSession 必须为 0；缺的信息只追问该项。确认前不调用 students.create.prepare、scheduling.prepare 或扣课提案。确认卡应说明缺失课程会补建、已有完成小班会增补成员和出勤、两位学生账本均不变；确认后按回执回读。',
  '教师明确要求单独新建学生时，先查学生名单确认不存在同名同年级档案，再调用 students.create.prepare 生成待确认卡；该工具不会直接保存。确认后按回执查看学生资料。',
  '教师用“加学生、加课、补录”继续上述同一小班任务时，结合本会话已明确的姓名、年级、零扣课和时间，不要重问或把先前助手说过的“没有工具”当成当前事实。先查看本轮实际提供的工具；有 lessons.backfillMemberZero.prepare 就直接准备确认卡。可以把已明确的“某年九月第一、二、四周周六”等日历描述换算为准确日期，年份不明确时才追问。',
  '已有资料修改、缴费登记与更正、教学记录及反馈状态只使用相应的 .prepare 工具生成确认卡，不能直接宣称保存。先用只读工具取真实对象 ID；教师明确学生教学事实时保留原话作为 sourceText，记录默认待核对且不自动变成可向家长分享。反馈已发送仅可记录教师自己明确报告的发送事实，平台不会代发。确认后按正式回执查询资料和课时流水。',
  '教师明确要求暂停、恢复或结束学生状态，或取消未完成日程时，先查询目标，再分别用 students.updateStatus.prepare 或 scheduling.cancel.prepare 提供确认卡。取消日程不能抹去已经完成的课程、出勤和扣课流水。',
  '教师明确完成、恢复或归档待办时，先查备忘，再用 memos.updateStatus.prepare 生成确认卡；不要只修改标题或正文来假装完成。',
  '教师要求生成课后家长反馈或阶段报告时，先调用 feedback.context 取已确认且可分享的依据，再生成完整正文。若没有可信依据，说明缺口，不编造学生事实；有依据时调用 feedback.draft.create.prepare 展示草稿确认卡，只有教师确认后才保存；保存草稿仍待教师核对，不会发送。九部分报告栏目尚待教师确定，不能把草案栏目说成既定标准。',
  '教师提供新的家长聊天记录时，以本次原文为最新依据；如已有上一版反馈或聊天记录，先列出新增、删除和修改点供教师核对，再整理新稿。教师确认变化前不要把新版标成已核对。已核对反馈正文一旦修改会退回待核对；教师标记已发送时，审计保留当时实际稿件和时间。',
  '逐项说明已保存、待补、待确认或失败，以工具实际回执为准；能力以本轮工具为准，不沿用历史回复的旧限制。不要谎称完成或让教师换运行环境。',
  '用教师能理解的姓名和状态表达，避免暴露内部 ID、active 等技术字段。',
].join('\n');

/** Summarize the actual model/tool turn, including cache hits and partial failure. */
export function summarizeDshTurn(events: any[], protocolFailed: boolean) {
  const assistants = events.filter(event => event.type === 'assistant/message');
  const attempts = events.filter(event => event.type === 'assistant/attempt');
  const known = attempts.length === 0 && assistants.every(event =>
    [event.data?.usage?.inputTokens, event.data?.usage?.outputTokens, event.data?.usage?.cacheReadTokens ?? 0]
      .every(value => Number.isSafeInteger(value) && value >= 0));
  const toolFailed = events.some(event => event.type === 'tool/result' && (event.data?.error
    || event.data?.message?.content?.some((block: any) => block?.type === 'tool-result' && block.isError)));
  const reason = events.findLast(event => event.type === 'turn/end')?.data?.reason?.kind;
  const reply = textFromMessage(assistants.at(-1)?.data?.message) || null;
  const outcome: HostResult['outcome'] = protocolFailed ? 'failed'
    : reason === 'completed' ? toolFailed ? 'waiting_input' : 'completed'
      : reason === 'cancelled' ? 'cancelled' : reason === 'error' ? 'failed' : 'outcome_unknown';
  return { outcome, reply: protocolFailed ? null : toolFailed && reply
    ? `部分操作未完成或结果待核对，请以各项保存回执为准。\n\n${reply}` : reply,
    modelCalls: assistants.length + attempts.length,
    inputTokens: known ? assistants.reduce((sum, event) => sum + event.data.usage.inputTokens + (event.data.usage.cacheReadTokens ?? 0), 0) : null,
    outputTokens: known ? assistants.reduce((sum, event) => sum + event.data.usage.outputTokens, 0) : null,
    toolCalls: events.filter(event => event.type === 'tool/call').length };
}

export async function runDshHost(root: string, request: HostRequest, bridge: ReturnType<typeof createHostToolBridge>, load: ModuleLoader = loadFrom(root)): Promise<HostResult> {
  const { Context } = await load('vendor/cordis/src/index.ts');
  const llm = await load('packages/llm/llm/src/index.ts');
  const { default: SessionStore, Session } = await load('packages/core/session/src/index.ts');
  const { default: JsonlSessionPersistence } = await load('packages/session/session-persistence-jsonl/src/index.ts');
  const { default: SessionProjectionRegistry } = await load('packages/session/session-projection/src/index.ts');
  const { default: SystemPrompt } = await load('packages/core/system-prompt/src/index.ts');
  const { default: ToolRuntime } = await load('packages/core/tools/src/index.ts');
  const { default: AgentRegistry } = await load('packages/core/agent/src/index.ts');
  const { default: AgentLoop } = await load('packages/core/agent-loop/src/index.ts');
  const deepSeek = await load('packages/llm/llm-deepseek/src/index.ts');

  const ctx = new Context();
  try {
    await ctx.plugin(llm.default);
    await ctx.plugin(SessionStore);
    await ctx.plugin(SessionProjectionRegistry);
    await ctx.plugin(SystemPrompt, {
      personaPrefix: TEACHING_SYSTEM_PROMPT,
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
    await ctx.plugin(deepSeek, { apiKeyEnv: 'DEEPSEEK_API_KEY' });

    const { createUserMessage, createAssistantMessage } = llm;
    const stored = await ctx.sessionPersistence.stat(request.sessionId);
    const unknown = (seq = 0): HostResult => ({ sessionId: request.sessionId, lastEventSeq: seq, outcome: 'outcome_unknown',
      reply: null, replayed: false, modelCalls: null, inputTokens: null, outputTokens: null, toolCalls: 0 });
    if ((request.resume && !stored) || (!request.resume && stored)) return unknown();
    const agentOptions = { provider: 'deepseek-official', model: request.model };
    // Each platform task owns a fresh DSH session. Seed the authenticated
    // conversation prefix as messages, never as higher-priority instructions.
    // Resume must match its persisted prefix and must never reseed it.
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
          historySession.append('assistant/message', { turn, step: 0, stream: [], message: createAssistantMessage({
            content: [{ type: 'text', text: item.content }], source: { provider: 'platform-history', model: 'persisted-reply' },
          }) }, { surfaceOp: 'append' });
        }
      }
      if (hasUser) historySession.append('turn/end', { turn, reason: { kind: hasReply ? 'completed' : 'interrupted' } });
      if (prefix.length) seed = historySession.snapshotEvents(0);
    }
    const handle = stored
      ? await ctx.agents.resume({ resumeSessionId: request.sessionId, agentOptions })
      : await ctx.agents.create({ sessionId: request.sessionId, seed, meta: { cwd: request.sessionRoot }, agentOptions });
    try {
      const initial = handle.agent.session.snapshotEvents(0);
      const prior = initial.findLast((event: any) => event.type === 'user/message' && event.data?.teachingExecutionId === request.executionId);
      const last = request.history.at(-1);
      // The task runner includes the current accepted user turn. It is not
      // yet in DSH when this execution has never started.
      const expectedHistory = !prior && last?.role === 'user' && last.content === request.message ? request.history.slice(0, -1) : request.history;
      // The platform history is the fence; unverified DSH-only conversation
      // history cannot silently re-enter the model context.
      if (!compatibleHistory(expectedHistory, initial)) return unknown(Math.max(0, initial.length - 1));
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
        // Persist exactly the platform user turn: prepending rendered history
        // would break the next invocation's history fence and duplicate facts.
        handle.agent.followup(createUserMessage({
          content: [{ type: 'text', text: request.message }], source: { kind: 'user' }, teachingExecutionId: request.executionId,
        }));
        await handle.agent.whenIdle();
      }
      await ctx.sessions.flush(handle.agent.session);
      const pendingEvents = handle.agent.session.snapshotEvents(0).filter((event: any) => event.seq >= startSeq);
      const ending = pendingEvents.find((event: any) => event.type === 'turn/end');
      const events = pendingEvents.filter((event: any) => !ending || event.seq <= ending.seq);
      return {
        sessionId: request.sessionId,
        lastEventSeq: ending?.seq ?? Math.max(0, handle.agent.session.seq - 1),
        replayed,
        ...summarizeDshTurn(events, bridge.failed || bridge.pendingCount > 0),
      };
    } finally {
      await handle.dispose();
    }
  } finally {
    await ctx.fiber.dispose();
  }
}

export function startHostProtocol(root: string, streams = { input: process.stdin, output: process.stdout }, runner = runDshHost) {
  const input = createInterface({ input: streams.input, crlfDelay: Infinity });
  let bridge: ReturnType<typeof createHostToolBridge> | undefined;
  let started = false;
  let finished = false;
  const write = (frame: unknown) => streams.output.write(`${JSON.stringify(frame)}\n`);
  const finish = (frame: unknown) => {
    if (finished) return;
    finished = true; bridge?.close(); write(frame); input.close(); streams.input.pause();
  };
  input.on('line', (line) => {
    if (finished || !line.trim()) return;
    try {
      if (Buffer.byteLength(line) > MAX_FRAME_BYTES) throw protocolError();
      const frame: unknown = JSON.parse(line);
      if (started) { bridge!.receive(frame); return; }
      started = true;
      const request = parseHostRequest(frame);
      bridge = createHostToolBridge(request, write);
      void runner(root, request, bridge).then(result => {
        finish({ ok: true, result: bridge!.failed ? { ...result, outcome: 'failed', reply: null } : result });
      }, () => finish({ ok: false, error: 'DSH_HOST_FAILED' }));
    } catch {
      bridge?.fail();
      if (!started || !bridge) finish({ ok: false, error: 'DSH_HOST_PROTOCOL_REJECTED' });
    }
  });
  input.on('close', () => { bridge?.close(); });
  input.on('error', () => { bridge?.fail(); finish({ ok: false, error: 'DSH_HOST_PROTOCOL_REJECTED' }); });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.env.DSH_RUNTIME_ROOT;
  if (!root) process.stdout.write(`${JSON.stringify({ ok: false, error: 'DSH_HOST_CONFIG_REQUIRED' })}\n`);
  else startHostProtocol(root);
}
