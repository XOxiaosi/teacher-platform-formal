import type { CommonError, Result } from '@teacher-platform/contracts';
import type { TeachingQueryTools } from './teaching-query-tools.js';

export const FEEDBACK_DIRECT_WRITING_PROMPT = '你是家长反馈起草助手。平台已准备好本次事实和输出格式。要求编号计划时，只选择已提供的记录编号和指定选项，正文由平台生成。要求润色正文时，仅依据给定材料润色，返回标题、给家长的正文和一行写作说明，略过没有依据的项目。不要查询、调用工具或处理保存，不要输出工具协议、XML 标记或内部过程。';

export interface TeachingRuntimeInput {
  teacherId: string;
  taskId: string;
  executionId: string;
  interrupted?: boolean;
  message: string;
  requestId?: string;
  /** Trusted platform classifications; no user content is stored in the budget ledger. */
  usageChannel?: string;
  functionCategory?: string;
  /** Trusted standalone generation. The platform assembles facts and persists the draft. */
  writingMode?: 'feedback_draft';
  teacherPreferences?: { background: string; expression: string; revision: number };
  sessionRef: string | null;
  contextEpoch: number;
  checkpoint: TeachingRuntimeCheckpoint | null;
  /** Current execution seed, optionally with bounded read-only follow-up context. */
  history: readonly { role: 'user' | 'assistant'; content: string }[];
  tools: TeachingQueryTools;
  signal: AbortSignal;
}

export interface TeachingRuntimeCheckpoint {
  schemaVersion: 1;
  runtimeVersion: 'dsh-v1' | 'octop-v1';
  contextEpoch: number;
  lastEventKey: string;
}

export interface TeachingRuntimeOutput {
  reply: string;
  clarification?: string;
  sessionRef: string;
  status: 'succeeded' | 'waiting_input';
  checkpoint: TeachingRuntimeCheckpoint | null;
  cost: {
    modelCalls: number | null; inputTokens: number | null; outputTokens: number | null;
    toolCalls: number; synthetic: boolean;
    /** Missing provider usage is unknown, never a zero-cost claim. */
    usageStatus?: 'reported' | 'unknown';
  };
}

/** A driver must state whether the saved task can safely be retried. This is
 * persisted as TaskRuntime.lastError; CommonError alone has no retry policy. */
export interface TeachingRuntimeError extends CommonError {
  retryable: boolean;
}

/** The platform owns tasks and receipts. The configured driver runs the agent. */
export interface TeachingRuntimeDriver {
  readonly availability: 'unavailable' | 'test' | 'ready';
  readonly runtimeVersion: string;
  run(input: TeachingRuntimeInput): Promise<Result<TeachingRuntimeOutput, TeachingRuntimeError>>;
}

/** The runtime adapter vocabulary is deliberately separate from the persisted
 * TaskRuntime DTO. This one-way mapping prevents a local test adapter from
 * being surfaced as production capability. */
export function toTaskRuntimeAvailability(
  availability: TeachingRuntimeDriver['availability'],
): 'available' | 'unavailable' | 'test_only' {
  if (availability === 'ready') return 'available';
  if (availability === 'test') return 'test_only';
  return 'unavailable';
}

export function createUnavailableTeachingRuntime(): TeachingRuntimeDriver {
  return {
    availability: 'unavailable',
    runtimeVersion: 'dsh-v1',
    async run() {
      return { ok: false, error: { code: 'VALIDATION_ERROR', field: 'runtime', message: 'AI 服务尚未连接。你的消息已保存，可以稍后继续。', retryable: true } };
    },
  };
}
