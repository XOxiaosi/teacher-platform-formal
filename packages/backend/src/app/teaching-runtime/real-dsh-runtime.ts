import type { ModelCallLog } from './ai-operations.js';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { isAdmittedTeachingCapability, isTeachingDirectCapability } from './teaching-capabilities.js';
import { createDshHostEnvironment } from './dsh-host-environment.js';
import { encodeDshHostRequest, encodeDshHostToolResult, sendDshHostRequest, sendDshHostToolResult,
  type EncodedDshHostRequest } from './dsh-host-transport.js';
import { isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { AiBudgetError } from '../../features/provider-usage/ai-budget-policy.js';
import { createDshBudgetBridge, type DshBudgetService } from './dsh-budget-bridge.js';
import { err, ok, type Result } from '@teacher-platform/contracts';
import type { TeachingRuntimeDriver, TeachingRuntimeError, TeachingRuntimeInput, TeachingRuntimeOutput } from './runtime-driver.js';
import { dshTeachingSessionId } from './dsh-runtime-driver.js';
import type {
  DshHostResult,
  DshHostRunRequest,
  DshHostToolCall,
  DshHostToolResult,
  DshUsageRecord,
  DshHostBudgetPolicy,
} from './dsh-adapter-contract.js';
import type { ToolDefinition } from '../../shared/tool-registry/types.js';

export const DSH_PINNED_COMMIT = 'c291e7961a515f6d7af9304e7fd1d257929aef26';

export interface RealDshTeachingRuntimeOptions {
  /** Fixed upstream source checkout at DSH_PINNED_COMMIT. */
  runtimeRoot: string;
  /** Optional repo-external env file containing DEEPSEEK_API_KEY=... . */
  apiKeyFile?: string;
  /** Model accepted by the configured DeepSeek endpoint. */
  model?: string;
  baseUrl?: string;
  onModelCall?: (call: ModelCallLog) => Promise<void>;
  /** Host script path; defaults to the repository's JSONL bridge. */
  hostScript?: string;
  /** Upper bound for one isolated host invocation. */
  timeoutMs?: number;
  /** Repo-external root for DSH JSONL session persistence. */
  sessionRoot?: string;
  /** Formal project root used to resolve the host bridge when hostScript is omitted. */
  projectRoot?: string;
  /** Injectable only for synthetic tests; production reads the checkout's HEAD. */
  gitHeadReader?: (root: string) => string;
  /** Durable platform-owned usage sink; omitted only for configuration tests. */
  onUsage?: (record: DshUsageRecord) => Promise<void>;
  budget?: DshBudgetService;
}

type HostResult = DshHostResult;
export { encodeDshHostRequest, encodeDshHostToolResult };
export type { EncodedDshHostRequest };

function error(field: string, message: string, retryable: boolean): Result<never, TeachingRuntimeError> {
  return err({ code: 'VALIDATION_ERROR', field, message, retryable });
}

function keyFromFile(path: string | undefined): string | undefined {
  if (!path) return undefined;
  try {
    const line = readFileSync(path, 'utf8').split(/\r?\n/).find((item) => item.startsWith('DEEPSEEK_API_KEY='));
    const value = line?.slice('DEEPSEEK_API_KEY='.length).trim();
    return value || undefined;
  } catch {
    return undefined;
  }
}

function resolveKey(options: RealDshTeachingRuntimeOptions): string | undefined {
  const ambient = process.env.DEEPSEEK_API_KEY?.trim();
  return ambient || keyFromFile(options.apiKeyFile ?? process.env.DEEPSEEK_API_KEY_FILE);
}

function validConfig(options: RealDshTeachingRuntimeOptions): boolean {
  const root = resolve(options.runtimeRoot);
  const projectRoot = resolve(options.projectRoot ?? process.cwd());
  const script = resolve(options.hostScript ?? join(projectRoot, 'scripts/dsh-teaching-host.ts'));
  const sessionRoot = options.sessionRoot ?? process.env.DSH_SESSION_ROOT;
  let pinned = false;
  try {
    const readHead = options.gitHeadReader ?? ((directory: string) => execFileSync('git', ['-C', directory, 'rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 5_000, stdio: ['ignore', 'pipe', 'ignore'] }));
    pinned = readHead(root).trim() === DSH_PINNED_COMMIT;
  } catch { /* Missing Git metadata is not a verified runtime. */ }
  return pinned && isAbsolute(options.runtimeRoot)
    && existsSync(join(root, 'packages/core/agent-loop/src/index.ts'))
    && existsSync(join(root, 'node_modules/tsx/package.json'))
    && existsSync(script)
    && typeof sessionRoot === 'string'
    && isAbsolute(sessionRoot)
    && resolve(sessionRoot) !== root
    && resolve(sessionRoot) !== projectRoot
    && Boolean(resolveKey(options));
}

function hostFailure(message: string, retryable = true): Result<never, TeachingRuntimeError> {
  return error('DSH_HOST_UNAVAILABLE', message, retryable);
}

async function recordUsage(
  options: RealDshTeachingRuntimeOptions,
  input: TeachingRuntimeInput,
  sessionId: string,
  eventKey: string,
  outcome: DshUsageRecord['outcome'],
  cost: TeachingRuntimeOutput['cost'],
  replayed = false,
): Promise<Result<void, TeachingRuntimeError>> {
  if (!options.onUsage) return ok(undefined);
  try {
    await options.onUsage({
      teacherId: input.teacherId,
      taskId: input.taskId,
      executionId: input.executionId,
      sessionId,
      eventKey,
      replayed,
      outcome,
      cost,
      currencyAmount: null,
    });
    return ok(undefined);
  } catch {
    return error('DSH_USAGE_RECORD_FAILED', 'AI 用量记录未能保存，结果待核对', true);
  }
}

const FORBIDDEN_TOOL_ARGUMENTS = new Set(['teacherId', 'prisma', 'credentials', 'apiKey']);
function wireToolName(name: string): string { return name.replaceAll('.', '_'); }

export function safeToolDefinitions(input: Pick<TeachingRuntimeInput, 'tools' | 'message' | 'history'>): ToolDefinition[] {
  return input.tools.definitions
    .filter(definition => !isTeachingDirectCapability(definition.name))
    .filter(isAdmittedTeachingCapability)
    .map((definition) => {
      const parameters = structuredClone(definition.parameters);
      const normalizedParameters = Object.keys(parameters).length === 0
        ? { type: 'object', properties: {}, additionalProperties: false }
        : parameters;
      return {
        name: definition.name,
        description: definition.description,
        parameters: normalizedParameters,
        sideEffect: definition.sideEffect,
        ...(definition.confirmation ? { confirmation: definition.confirmation } : {}),
      };
    });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function invokeHost(options: RealDshTeachingRuntimeOptions, input: TeachingRuntimeInput, policy: DshHostBudgetPolicy,
  budget: ReturnType<typeof createDshBudgetBridge>): Promise<Result<HostResult, TeachingRuntimeError>> {
  if (input.signal.aborted) return error('DSH_CANCELLED', '教学任务已暂停', true);
  const root = resolve(options.runtimeRoot);
  const projectRoot = resolve(options.projectRoot ?? process.cwd());
  const script = resolve(options.hostScript ?? join(projectRoot, 'scripts/dsh-teaching-host.ts'));
  const sessionRoot = options.sessionRoot ?? process.env.DSH_SESSION_ROOT;
  const key = resolveKey(options);
  if (!key) return hostFailure('DeepSeek API 配置未就绪');
  if (!sessionRoot || !isAbsolute(sessionRoot)) return hostFailure('DSH 会话持久化目录未配置', false);
  const timeoutMs = options.timeoutMs ?? 120_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) return error('DSH_TIMEOUT_INVALID', 'DSH 运行超时配置无效', false);
  const sessionId = dshTeachingSessionId(input);
  const definitions = input.writingMode === 'feedback_draft' ? [] : safeToolDefinitions(input);
  const request: DshHostRunRequest = {
    sessionId,
    executionId: input.executionId,
    resume: input.sessionRef !== null,
    message: input.message,
    model: options.model ?? process.env.DEEPSEEK_MODEL ?? 'deepseek-flash',
    baseUrl: options.baseUrl ?? process.env.AI_MODEL_BASE_URL ?? 'https://api.deepseek.com/v1',
    history: input.history.map((entry) => ({ role: entry.role, content: entry.content })),
    tools: definitions,
    sessionRoot,
    budget: policy,
    ...(input.writingMode ? { writingMode: input.writingMode } : {}),
    ...(input.teacherPreferences ? { teacherPreferences: input.teacherPreferences } : {}),
  };
  const encodedRequest = encodeDshHostRequest(request);
  if (!encodedRequest) return error('DSH_HOST_CONTEXT_TOO_LARGE', '当前会话材料超过运行器可接收范围，原文未被截断', false);
  return await new Promise((resolveResult) => {
    let child: ChildProcessWithoutNullStreams;
    try { child = spawn(process.execPath, ['--import', 'tsx/esm', script], {
      // Resolve the DSH workspace's package aliases and tsx loader from the
      // fixed upstream checkout. The bridge itself remains an absolute path in
      // the formal project, so no source or credential is copied into DSH.
      cwd: root,
      env: createDshHostEnvironment({ runtimeRoot: root, sessionRoot, apiKey: key, baseUrl: request.baseUrl, model: request.model }),
      stdio: ['pipe', 'pipe', 'pipe'],
    }); } catch { resolveResult(hostFailure('AI 运行进程未能启动')); return; }
    let stderr = '';
    let settled = false;
    let stopping = false;
    let hostClosed = false;
    let expectedCallId = 1;
    let observedToolCalls = 0;
    let protocolFailure = false;
    let budgetFailure: Result<never, TeachingRuntimeError> | undefined;
    let finalResult: HostResult | undefined;
    let lineChain: Promise<void> = Promise.resolve();
    let activeBudgetOperation: Promise<unknown> | undefined;
    const finish = async (result: Result<HostResult, TeachingRuntimeError>) => {
      if (settled || stopping) return;
      stopping = true;
      clearTimeout(timer);
      input.signal.removeEventListener('abort', abort);
      // A reserve/settle already awaiting the DB can commit after timeout.
      // Drain it before taking usage, but never acknowledge it to a killed host.
      await activeBudgetOperation?.catch(() => undefined);
      settled = true;
      resolveResult(result);
    };
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      void finish(hostFailure('AI 运行超时，结果待核对', true));
    }, timeoutMs);
    const abort = () => {
      child.kill('SIGTERM');
      void finish(error('DSH_CANCELLED', '教学任务已暂停', true));
    };
    input.signal.addEventListener('abort', abort, { once: true });
    child.stdin.on('error', () => { child.kill('SIGTERM'); void finish(hostFailure('AI 运行连接中断，结果待核对', false)); });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => { stderr += chunk; });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const handleLine = async (line: string) => {
      if (settled || stopping || protocolFailure || budgetFailure || !line.trim()) return;
      let parsed: unknown;
      try { parsed = JSON.parse(line); } catch { protocolFailure = true; child.kill('SIGTERM'); return; }
      if (isPlainRecord(parsed) && ['budget_reserve', 'budget_settle'].includes(String(parsed.type))) {
        try {
          activeBudgetOperation = budget.handle(parsed);
          const acknowledgement = await activeBudgetOperation;
          if (!stopping && !hostClosed) child.stdin.write(`${JSON.stringify(acknowledgement)}\n`);
        }
        catch (failure) {
          const field = failure instanceof AiBudgetError && failure.reason === 'execution_limit' ? 'DSH_EXECUTION_LIMIT' : 'DSH_BUDGET_UNAVAILABLE';
          budgetFailure = error(field, failure instanceof AiBudgetError ? failure.message : 'AI 额度暂时无法核验，已停止后续调用', false);
          child.kill('SIGTERM');
        } finally { activeBudgetOperation = undefined; }
        return;
      }
      if (isPlainRecord(parsed) && parsed.type === 'tool_call') {
        const call = parsed as Partial<DshHostToolCall>;
        const validCall = call.sessionId === sessionId
          && call.executionId === input.executionId
          && call.callId === expectedCallId
          && Number.isSafeInteger(call.callId) && (call.callId as number) > 0
          && typeof call.name === 'string'
          && isPlainRecord(call.args)
          && Object.keys(call.args).every((key) => !FORBIDDEN_TOOL_ARGUMENTS.has(key))
          && definitions.some((definition) => definition.name === call.name || wireToolName(definition.name) === call.name);
        expectedCallId += 1;
        if (!validCall) {
          protocolFailure = true;
          child.kill('SIGTERM');
          return;
        }
        const definition = definitions.find((item) => item.name === call.name || wireToolName(item.name) === call.name);
        if (!definition) {
          protocolFailure = true;
          child.kill('SIGTERM');
          return;
        }
        await budget.recordTool(definition.name);
        const result = await input.tools.execute(definition.name, call.args);
        const response: DshHostToolResult = {
          type: 'tool_result', sessionId, executionId: input.executionId,
          callId: call.callId!, result,
        };
        try {
          if (!await sendDshHostToolResult(child, response, input.signal)) {
            protocolFailure = true;
            child.kill('SIGTERM');
            return;
          }
          observedToolCalls += 1;
        } catch {
          protocolFailure = true;
          child.kill('SIGTERM');
        }
        return;
      }
      if (isPlainRecord(parsed) && parsed.ok === true && parsed.result && !('type' in parsed)) {
        if (budget.pending) { protocolFailure = true; child.kill('SIGTERM'); return; }
        finalResult = parsed.result as HostResult;
        try { child.stdin.end(); } catch { /* close handler reports the failure */ }
        return;
      }
      if (isPlainRecord(parsed) && parsed.ok === false && ['DSH_BUDGET_INPUT_TOO_LARGE', 'DSH_BUDGET_TEXT_ONLY', 'DSH_BUDGET_UNAVAILABLE'].includes(String(parsed.error))) {
        const inputRangeFailure = parsed.error === 'DSH_BUDGET_INPUT_TOO_LARGE';
        const allowedKeys = inputRangeFailure ? ['ok', 'error', 'mainRequestAttempted'] : ['ok', 'error'];
        if (Object.keys(parsed).some(key => !allowedKeys.includes(key))
          || inputRangeFailure && parsed.mainRequestAttempted !== undefined && typeof parsed.mainRequestAttempted !== 'boolean') {
          protocolFailure = true; child.kill('SIGTERM'); return;
        }
        const reason = inputRangeFailure
          ? parsed.mainRequestAttempted === false
            ? '平台未能在当前预算内安全整理全部上下文；主请求未提交，原文未截断。上下文整理费用仅按实际可核验回执记录，缺失回执的用量记为未知。请稍后重试，若仍失败请联系平台支持检查本次请求容量。'
            : parsed.mainRequestAttempted === true
              ? '本轮主请求已提交；后续因输入范围限制停止，平台未能安全整理恢复，原文未截断。已执行操作以保存回执为准。主请求和上下文整理只按实际可核验回执计费，未返回回执时用量记录为未知。请稍后重试，若仍失败请联系平台支持检查本次请求容量。'
              : '本次请求仍超过可用输入范围，平台未能安全整理上下文；原文未截断。运行回执无法确认主请求是否提交及其用量，未确认的用量会记录为未知。请稍后重试，若仍失败请联系平台支持检查本次请求容量。'
          : parsed.error === 'DSH_BUDGET_TEXT_ONLY' ? '本次 AI 调用的内容或模型配置无法核验，已停止调用'
            : 'AI 额度暂时无法核验，已停止后续调用';
        budgetFailure = error(String(parsed.error), reason, false); child.kill('SIGTERM'); return;
      }
      // A host error or any unrecognized line is not a teacher-visible model
      // result. Kill the child and let the close handler return unavailable.
      protocolFailure = true;
      child.kill('SIGTERM');
    };
    lines.on('line', (line) => {
      lineChain = lineChain.then(() => handleLine(line)).catch(() => {
        protocolFailure = true;
        child.kill('SIGTERM');
      });
    });
    child.once('error', () => { void finish(hostFailure('AI 运行进程未能启动')); });
    child.once('close', async (code) => {
      hostClosed = true;
      clearTimeout(timer);
      input.signal.removeEventListener('abort', abort);
      lines.close();
      await lineChain;
      if (settled || stopping) return;
      if (budgetFailure) { finish(budgetFailure); return; }
      if (protocolFailure) {
        void stderr;
        finish(hostFailure('AI 运行协议无法核验，结果待核对', false));
        return;
      }
      if (finalResult && finalResult.toolCalls === observedToolCalls) {
        finish(ok(finalResult));
        return;
      }
      finish(hostFailure(code === null ? 'AI 运行进程被中断' : 'AI 运行连接中断，结果待核对', false));
    });
    void sendDshHostRequest(child, encodedRequest, input.signal).catch(() => {
      child.kill('SIGTERM');
      void finish(hostFailure('AI 运行连接中断，结果待核对', false));
    });
  });
}

/**
 * Real DSH adapter boundary. It reports `ready` only when the fixed source
 * tree, host script, and DeepSeek credential are all present. No test model or
 * legacy Agent loop is used as a fallback.
 */
export function createRealDshTeachingRuntime(options: RealDshTeachingRuntimeOptions): TeachingRuntimeDriver {
  const ready = validConfig(options);
  return {
    availability: ready ? 'ready' : 'unavailable',
    runtimeVersion: 'dsh-v1',
    async run(input) {
      // Recheck before every invocation so a checkout changed after startup
      // cannot bypass the pinned-source gate.
      if (!ready || !validConfig(options)) return hostFailure('真实 DSH 运行配置未就绪');
      if (!input.teacherId.trim() || !input.taskId.trim() || !input.executionId.trim()) {
        return error('DSH_IDENTITY_INVALID', '教学任务身份无效', false);
      }
      const sessionRef = dshTeachingSessionId(input);
      if (input.sessionRef !== null && input.sessionRef !== sessionRef) {
        return error('DSH_SESSION_MISMATCH', '教学任务上下文已变更，需要重新整理', false);
      }
      let policy: DshHostBudgetPolicy;
      try {
        const configured = await options.budget?.policy();
        if (!configured) return error('DSH_BUDGET_UNCONFIGURED', '教学 AI 额度尚未配置，已保存资料仍可使用', false);
        const model = options.model ?? process.env.DEEPSEEK_MODEL ?? 'deepseek-flash';
        if (configured.model !== model) return error('DSH_BUDGET_CHANGED', '教学 AI 模型与额度配置不一致，已停止调用', false);
        policy = { model, version: configured.version, maxInputTokens: configured.maxInputTokens, maxOutputTokens: configured.maxOutputTokens };
      } catch (failure) { return error('DSH_BUDGET_UNAVAILABLE', failure instanceof AiBudgetError ? failure.message : '教学 AI 额度暂时无法读取，已停止调用', false); }
      const budget = createDshBudgetBridge({ service: options.budget!, teacherId: input.teacherId, sessionId: sessionRef,
        executionId: input.executionId, requestId: input.requestId, onCall: options.onModelCall, policy, limitExecutionAttempts: true, metadata: {
          taskId: input.taskId,
          executionId: input.executionId,
          channel: input.usageChannel ?? 'unclassified',
          functionCategory: input.functionCategory ?? 'unclassified',
        } });
      const response = await invokeHost(options, input, policy, budget);
      const recordFailure = async (failure: Result<never, TeachingRuntimeError>) => {
        const cost = budget.usage;
        if (!cost) return failure;
        const recorded = await recordUsage(
          options,
          input,
          sessionRef,
          `${sessionRef}:execution:${input.executionId}:${cost.usageStatus}`,
          cost.usageStatus === 'unknown' ? 'outcome_unknown' : 'failed',
          cost,
        );
        return recorded.ok ? failure : recorded;
      };
      if (!response.ok) return recordFailure(response);
      const result = response.value;
      if (result.sessionId !== sessionRef || !Number.isSafeInteger(result.lastEventSeq) || result.lastEventSeq < 0) {
        return recordFailure(error('DSH_RESULT_INVALID', 'AI 运行结果无法核验', false));
      }
      if (!['completed', 'waiting_input', 'cancelled', 'failed', 'outcome_unknown'].includes(result.outcome)
        || typeof result.replayed !== 'boolean'
        || ![result.modelCalls, result.inputTokens, result.outputTokens].every((value) => value === null || Number.isSafeInteger(value) && value >= 0)
        || !Number.isSafeInteger(result.toolCalls) || result.toolCalls < 0) {
        return recordFailure(error('DSH_RESULT_INVALID', 'AI 运行结果无法核验', false));
      }
      const budgetUsage = budget.usage;
      const cost: TeachingRuntimeOutput['cost'] = {
        modelCalls: budgetUsage ? budgetUsage.modelCalls : result.modelCalls,
        inputTokens: budgetUsage ? budgetUsage.inputTokens : result.inputTokens,
        outputTokens: budgetUsage ? budgetUsage.outputTokens : result.outputTokens,
        toolCalls: result.toolCalls,
        synthetic: false,
        usageStatus: budgetUsage?.usageStatus
          ?? (result.modelCalls === null || result.inputTokens === null || result.outputTokens === null ? 'unknown' : 'reported'),
      };
      const recorded = await recordUsage(
        options,
        input,
        sessionRef,
        `${sessionRef}:execution:${input.executionId}:event:${result.lastEventSeq}`,
        result.outcome,
        cost,
        result.replayed,
      );
      if (!recorded.ok) return recorded;
      if (result.outcome === 'cancelled') return error('DSH_CANCELLED', '教学任务已暂停', true);
      if (result.outcome === 'outcome_unknown') return error('DSH_OUTCOME_UNKNOWN', '上次操作结果待核对，暂不重试', false);
      if (result.outcome === 'failed') return error('DSH_RUN_FAILED', 'AI 暂时未完成，可以重试', true);
      if (!result.reply?.trim()) return error('DSH_EMPTY_REPLY', 'AI 尚未返回完整结果', true);
      return ok({
        reply: result.reply,
        sessionRef,
        status: result.outcome === 'waiting_input' ? 'waiting_input' : 'succeeded',
        checkpoint: {
          schemaVersion: 1,
          runtimeVersion: 'dsh-v1',
          contextEpoch: input.contextEpoch,
          lastEventKey: `${sessionRef}:event:${result.lastEventSeq}`,
        },
        cost,
      });
    },
  };
}
