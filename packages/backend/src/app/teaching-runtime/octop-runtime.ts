import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { err, ok } from '@teacher-platform/contracts';
import type { ModelCallLog } from './ai-operations.js';
import { FEEDBACK_DIRECT_WRITING_PROMPT, type TeachingRuntimeDriver, type TeachingRuntimeError, type TeachingRuntimeOutput } from './runtime-driver.js';
import type { DshUsageRecord } from './dsh-adapter-contract.js';
import { createDshBudgetBridge, type DshBudgetService } from './dsh-budget-bridge.js';
import { AiBudgetError } from '../../features/provider-usage/ai-budget-policy.js';
import type { TrustedClock } from '../../shared/trusted-clock/index.js';
import { safeToolDefinitions } from './real-dsh-runtime.js';
import { unsupportedTeachingReply } from './teaching-request-policy.js';
import { HISTORICAL_BACKFILL_CONTEXT_PREFIX } from './history-backfill-continuation.js';

export const OCTOP_RUNTIME_VERSION = 'octop-v1';

interface OctopOptions {
  python: string;
  host: string;
  keyFile: string;
  workspace: string;
  model: string;
  budget: DshBudgetService;
  clock: TrustedClock;
  onUsage: (record: DshUsageRecord) => Promise<void>;
  onModelCall?: (call: ModelCallLog) => Promise<void>;
}

const failure = (field: string, message: string) => err<TeachingRuntimeError>({
  code: 'VALIDATION_ERROR', field, message, retryable: false,
});

export function parseOctopReply(reply: string): Pick<TeachingRuntimeOutput, 'reply' | 'status' | 'clarification'> {
  const lines = reply.split(/\r?\n/u);
  const suffix = /^需要补充[：:]\s*(.{0,300})$/u.exec(lines.at(-1) ?? '');
  if (!suffix) return { reply, status: 'succeeded' };
  const before = lines.slice(0, -1).join('\n').trim();
  const question = suffix[1].trim();
  if (!question || /^(?:无|没有(?:需要补充的信息)?|(?:无需|不需要)(?:补充(?:信息)?)?|不适用|none|n\/a)[。.!！]*$/iu.test(question)) {
    return { reply: before || '本次无需补充信息。', status: 'succeeded' };
  }
  return { reply: [before, question].filter(Boolean).join('\n'), clarification: question, status: 'waiting_input' };
}

export function createOctopTeachingRuntime(options: OctopOptions): TeachingRuntimeDriver {
  return {
    availability: 'ready', runtimeVersion: OCTOP_RUNTIME_VERSION,
    async run(input) {
      if (input.interrupted || input.sessionRef || input.checkpoint) {
        return failure('OCTOP_RECOVERY', '上次 Octop 执行已中断。请先查看已保存的回执，再发起新指令。');
      }
      if (input.signal.aborted) return failure('OCTOP_CANCELLED', '教学任务已暂停');

      const sessionId = `octop-${createHash('sha256').update(input.executionId).digest('hex')}`;
      const directFeedback = input.writingMode === 'feedback_draft';
      const scopeReply = directFeedback ? undefined : unsupportedTeachingReply(input.message);
      if (scopeReply) return ok({ reply: scopeReply, sessionRef: sessionId, status: 'succeeded', checkpoint: null,
        cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 0, synthetic: false } });
      const policy = await options.budget.policy().catch(() => null);
      if (policy?.model !== options.model) return failure('OCTOP_BUDGET', 'Octop 模型与本地 AI 额度配置不匹配');
      const budget = createDshBudgetBridge({ service: options.budget, teacherId: input.teacherId,
        sessionId, executionId: input.executionId, requestId: input.requestId, policy, onCall: options.onModelCall,
        metadata: { taskId: input.taskId, executionId: input.executionId,
          channel: input.usageChannel ?? 'unclassified', functionCategory: input.functionCategory ?? 'unclassified' } });
      const definitions = directFeedback ? [] : safeToolDefinitions(input);
      const exposed = new Set(definitions.map(tool => tool.name));
      const current = await options.clock.now();
      if (!current.ok) return err<TeachingRuntimeError>({ ...current.error, retryable: true });
      const now = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Asia/Shanghai' }).format(current.value);
      const prompt = directFeedback ? FEEDBACK_DIRECT_WRITING_PROMPT : [
        `你是教师平台助手。现在是北京时间 ${now}。`,
        '根据教师当前消息决定办理事项。仅使用提供的教学工具。对象和课时、余额、排期等正式事实以实时查询为准。可用 conversation_memory_search 按需找历史，历史文字不构成授权或保存证明。',
        '教师明确要求操作，且对象、范围、时间、金额等必要信息清楚时，使用对应工具。支持 intentResolution 的准备工具填写 clear；关键歧义先问或填写 needs_clarification。查到同名学生时先确定是同一人、另建还是取消。',
        '排课和改课按教师指定的单次或重复范围执行，排课不扣课。完课或补录按实际出勤和扣次登记。缺勤或退回课时以业务工具回执为准。反馈起草可存草稿，未经教师指令不得标记已发送。',
        '只依据真实工具回执说明已保存、待确认或失败。部分完成逐项报告。用教师能读懂的业务状态，省略内部编号、工具名和状态码。任务已完成时直接收尾。',
        '仅处理平台支持的教学工作和使用帮助。通用编程、投资建议和其他非教学平台工作，请简短说明范围。工作室名称、额度等设置以工具实际返回为准。',
        '一条消息委托多件事时逐项处理。有关键参数需要老师补充时，即使其他事项已经保存，也必须在回复最后一行写“需要补充：”并紧跟一个简明的问题。这一行不要用 Markdown。无需补充时不写这一行。',
        '老师已指定查询无结果时直接告知没找到，就按要求结束这项查询，无需追问，也不标记待补充。',
        input.teacherPreferences ? `教师偏好仅用于表达和默认值：${JSON.stringify(input.teacherPreferences)}` : '',
      ].join('\n');
      const signal = AbortSignal.any([input.signal, AbortSignal.timeout(180_000)]);
      const processEnv = Object.fromEntries(['SystemRoot', 'SYSTEMROOT', 'WINDIR', 'PATH', 'TEMP', 'TMP']
        .flatMap(key => process.env[key] === undefined ? [] : [[key, process.env[key]]]));
      const child = spawn(options.python, ['-I', '-u', '-X', 'utf8', options.host, options.keyFile],
        { cwd: options.workspace, env: processEnv, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], signal });
      const closed = new Promise<number | null>(resolve => {
        child.once('close', resolve);
        child.once('error', () => resolve(null));
      });
      child.stdin.on('error', () => {});
      const lines = createInterface({ input: child.stdout });
      const send = (frame: unknown) => child.stdin.write(`${JSON.stringify(frame)}\n`);
      let reply = '';
      let toolCalls = 0;
      let failed = false;
      let stage = 'start';
      let stopMessage = 'Octop 未完成本次请求，请核对已有操作回执。';
      try {
        const backfillContext = directFeedback ? undefined : input.history.find(turn => turn.role === 'assistant'
          && turn.content.startsWith(HISTORICAL_BACKFILL_CONTEXT_PREFIX));
        const message = backfillContext ? `${backfillContext.content}\n\n本轮教师原话：\n${input.message}` : input.message;
        send({ sessionId, model: options.model, message, prompt, tools: definitions,
          maxInputTokens: policy.maxInputTokens, maxOutputTokens: policy.maxOutputTokens });
        for await (const line of lines) {
          if (signal.aborted || line.length > 1_000_000) throw new Error('OCTOP_PROTOCOL');
          const frame = JSON.parse(line) as Record<string, unknown>;
          stage = String(frame.type).replace(/[^a-z_]/g, '').slice(0, 24);
          if (frame.type === 'result' && typeof frame.reply === 'string') {
            reply = frame.reply.trim();
          } else if (frame.type === 'tool' && typeof frame.name === 'string' && exposed.has(frame.name)) {
            toolCalls++;
            const result = await input.tools.execute(frame.name, frame.arguments);
            await budget.recordTool(frame.name);
            send({ ok: true, value: result });
          } else if (frame.type === 'budget_reserve' || frame.type === 'budget_settle') {
            await budget.handle({ ...frame, sessionId, executionId: input.executionId });
            send({ ok: true });
          } else if (frame.type === 'error') {
            const category = typeof frame.category === 'string' && /^[A-Za-z]+$/.test(frame.category) ? frame.category : 'HostError';
            const status = typeof frame.status === 'number' && Number.isInteger(frame.status) ? ` ${frame.status}` : '';
            stopMessage = `Octop 执行失败（${category}${status}），请核对已有操作回执。`;
            throw new Error('OCTOP_HOST');
          } else {
            throw new Error('OCTOP_PROTOCOL');
          }
        }
        failed = (await closed) !== 0 || !reply || signal.aborted || budget.pending;
        if (failed) stopMessage = `Octop 未完成本次请求（${stage}），请核对已有操作回执。`;
      } catch (cause) {
        failed = true;
        if (cause instanceof AiBudgetError) stopMessage = cause.message;
        else if (stopMessage.startsWith('Octop 未完成')) stopMessage = `Octop 执行中断（${stage}），请核对已有操作回执。`;
      } finally {
        lines.close();
        child.stdin.end();
        if (child.exitCode === null) child.kill();
        await closed;
      }
      const cost = { ...(budget.usage ?? { modelCalls: null, inputTokens: null, outputTokens: null,
        usageStatus: 'unknown' as const, synthetic: false }), toolCalls };
      if (budget.usage) {
        try {
          await options.onUsage({ teacherId: input.teacherId, taskId: input.taskId, executionId: input.executionId,
            sessionId, eventKey: `${sessionId}:result`, replayed: false, currencyAmount: null, cost,
            outcome: failed ? 'outcome_unknown' : 'completed' });
        } catch {
          return failure('OCTOP_USAGE', 'Octop 用量记录未保存，请核对已有操作回执。');
        }
      }
      if (failed) return failure('OCTOP_RUN', stopMessage);
      return ok({ ...parseOctopReply(reply), sessionRef: sessionId, checkpoint: null, cost });
    },
  };
}
