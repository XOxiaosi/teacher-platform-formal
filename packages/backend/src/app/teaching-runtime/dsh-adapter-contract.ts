import type { TeachingRuntimeInput, TeachingRuntimeOutput } from './runtime-driver.js';
import type { TeachingQueryTools } from './teaching-query-tools.js';
import type { CommonError, Result } from '@teacher-platform/contracts';
import type { ToolDefinition } from '../../shared/tool-registry/types.js';

export const DSH_PINNED_COMMIT = 'c291e7961a515f6d7af9304e7fd1d257929aef26';
export const DSH_TEACHING_PLUGINS = [
  'llm', 'session', 'token-meter', 'session-projection', 'system-prompt', 'tools', 'agent',
  'session-persistence-jsonl', 'agent-loop', 'compaction', 'compaction-basic',
] as const;

/** Versioned, bounded multipart transport for request bodies larger than one JSONL frame. */
export const DSH_HOST_PROTOCOL_VERSION = 2 as const;
export const DSH_HOST_REQUEST_CHUNK_BYTES = 48 * 1024;
export const DSH_HOST_REQUEST_MAX_BYTES = 64 * 1024 * 1024;
/** Inline tool results up to one source chunk stay on the original frame. */
export const DSH_HOST_TOOL_RESULT_INLINE_BYTES = DSH_HOST_REQUEST_CHUNK_BYTES;
export const DSH_HOST_TOOL_RESULT_CHUNK_BYTES = DSH_HOST_REQUEST_CHUNK_BYTES;
export const DSH_HOST_TOOL_RESULT_MAX_BYTES = DSH_HOST_REQUEST_MAX_BYTES;
export const DSH_HOST_FRAME_MAX_BYTES = 1024 * 1024;

/** This boundary is implemented by the fixed upstream host. It is not an
 * alternative Agent loop. Only the scripted-model host is authorized today. */
export interface DshTeachingHost {
  readonly commit: string;
  readonly model: 'scripted-test-only';
  readonly plugins: readonly string[];
  run(input: {
    sessionId: string;
    executionId: string;
    resume: boolean;
    message: string;
    history: TeachingRuntimeInput['history'];
    tools: TeachingQueryTools;
    signal: AbortSignal;
  }): Promise<DshHostResult>;
}

export interface DshHostResult {
  sessionId: string;
  lastEventSeq: number;
  outcome: 'completed' | 'waiting_input' | 'cancelled' | 'failed' | 'outcome_unknown';
  reply: string | null;
  /** True only when a durable completed turn was read without executing again. */
  replayed: boolean;
  modelCalls: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  toolCalls: number;
}

export interface DshUsageRecord {
  teacherId: string;
  taskId: string;
  executionId: string;
  sessionId: string;
  /** Stable key permits the future durable ledger to reject repeat settlement. */
  eventKey: string;
  replayed: boolean;
  outcome: DshHostResult['outcome'];
  cost: TeachingRuntimeOutput['cost'];
  currencyAmount: null;
}

/** Bidirectional JSONL bridge. Identity remains in the platform process:
 * neither definitions nor model arguments grant teacher impersonation. */
export interface DshHostRunRequest {
  sessionId: string;
  /** External, per-invocation storage/workspace root selected by the platform. */
  sessionRoot: string;
  executionId: string;
  resume: boolean;
  message: string;
  model: string;
  baseUrl?: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  tools: ToolDefinition[];
  budget: DshHostBudgetPolicy;
  writingMode?: 'feedback_draft';
  teacherPreferences?: { background: string; expression: string; revision: number };
}

export interface DshHostRequestStartFrame {
  type: 'request_start';
  protocolVersion: typeof DSH_HOST_PROTOCOL_VERSION;
  requestId: string;
  totalBytes: number;
  chunkCount: number;
  sha256: string;
}
export interface DshHostRequestChunkFrame {
  type: 'request_chunk';
  requestId: string;
  sequence: number;
  /** Base64 of one contiguous UTF-8 byte slice from the exact JSON request body. */
  data: string;
}
export interface DshHostRequestEndFrame {
  type: 'request_end';
  requestId: string;
  totalBytes: number;
  chunkCount: number;
  sha256: string;
}
export type DshHostRequestFrame = DshHostRequestStartFrame | DshHostRequestChunkFrame | DshHostRequestEndFrame;

export interface DshHostBudgetPolicy { model: string; version: number; maxInputTokens: number; maxOutputTokens: number }
export interface DshHostBudgetCall {
  type: 'budget_reserve' | 'budget_settle';
  sessionId: string;
  executionId: string;
  callId: number;
  usage?: { promptTokens: number; completionTokens: number; cacheHitTokens?: number } | null;
}
export interface DshHostBudgetResult {
  type: 'budget_result'; phase: 'reserve' | 'settle'; sessionId: string; executionId: string; callId: number;
  ok: boolean;
}
export type DshHostBudgetErrorCode = 'DSH_BUDGET_INPUT_TOO_LARGE' | 'DSH_BUDGET_TEXT_ONLY' | 'DSH_BUDGET_UNAVAILABLE';
export interface DshHostBudgetFailureFrame {
  ok: false;
  error: DshHostBudgetErrorCode;
  /** Present for input-range failure; absent means the host could not prove whether the provider was reached. */
  mainRequestAttempted?: boolean;
}

export interface DshHostToolCall {
  type: 'tool_call';
  sessionId: string;
  executionId: string;
  /** Positive, strictly increasing within this invocation. */
  callId: number;
  name: string;
  args: Record<string, unknown>;
}

export interface DshHostToolResult {
  type: 'tool_result';
  sessionId: string;
  executionId: string;
  callId: number;
  result: Result<unknown, CommonError>;
}

/** Bounded multipart form for tool results whose exact JSON exceeds the inline threshold. */
export interface DshHostToolResultStartFrame {
  type: 'tool_result_start';
  sessionId: string;
  executionId: string;
  callId: number;
  totalBytes: number;
  chunkCount: number;
  sha256: string;
}
export interface DshHostToolResultChunkFrame {
  type: 'tool_result_chunk';
  sessionId: string;
  executionId: string;
  callId: number;
  sequence: number;
  /** Base64 of one contiguous slice from JSON.stringify(DshHostToolResult), encoded as UTF-8. */
  data: string;
}
export interface DshHostToolResultEndFrame {
  type: 'tool_result_end';
  sessionId: string;
  executionId: string;
  callId: number;
  totalBytes: number;
  chunkCount: number;
  sha256: string;
}
export type DshHostToolResultFrame = DshHostToolResult | DshHostToolResultStartFrame
  | DshHostToolResultChunkFrame | DshHostToolResultEndFrame;
