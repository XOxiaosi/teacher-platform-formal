import type { DshHostBudgetCall, DshHostBudgetPolicy, DshHostBudgetResult, DshHostRunRequest } from '../packages/backend/src/app/teaching-runtime/dsh-adapter-contract.js';

const object = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value);
export class DshBudgetHostError extends Error {
  constructor(readonly code: 'DSH_BUDGET_INPUT_TOO_LARGE' | 'DSH_BUDGET_TEXT_ONLY' | 'DSH_BUDGET_UNAVAILABLE') { super(code); }
}
export function validHostBudget(value: unknown, model: string): value is DshHostBudgetPolicy {
  return object(value) && Object.keys(value).every(key => ['model', 'version', 'maxInputTokens', 'maxOutputTokens'].includes(key))
    && value.model === model && ['version', 'maxInputTokens', 'maxOutputTokens'].every(key => Number.isSafeInteger(value[key]) && value[key] > 0);
}

export function createHostBudgetBridge(request: DshHostRunRequest, write: (frame: DshHostBudgetCall) => void, timeoutMs = 30_000) {
  let callId = 0; let closed = false; let failed = false;
  let errorCode: DshBudgetHostError['code'] | null = null;
  let pending: { phase: 'reserve' | 'settle'; id: number; resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> } | undefined;
  const fail = () => { closed = true; failed = true; errorCode ??= 'DSH_BUDGET_UNAVAILABLE'; if (pending) { clearTimeout(pending.timer); pending.reject(new DshBudgetHostError('DSH_BUDGET_UNAVAILABLE')); pending = undefined; } };
  const send = (phase: 'reserve' | 'settle', id: number, usage?: DshHostBudgetCall['usage']) => new Promise<void>((resolve, reject) => {
    if (closed || pending) { reject(new DshBudgetHostError('DSH_BUDGET_UNAVAILABLE')); return; }
    const timer = setTimeout(fail, timeoutMs);
    pending = { phase, id, resolve, reject, timer };
    try { write({ type: phase === 'reserve' ? 'budget_reserve' : 'budget_settle', sessionId: request.sessionId, executionId: request.executionId,
      callId: id, ...(phase === 'settle' ? { usage: usage ?? null } : {}) }); } catch { fail(); }
  });
  return {
    get failed() { return failed; }, get pendingCount() { return pending ? 1 : 0; },
    get errorCode() { return errorCode; },
    block(code: DshBudgetHostError['code']) { errorCode = code; fail(); },
    async reserve() { const id = ++callId; await send('reserve', id); return id; },
    async settle(id: number, usage: DshHostBudgetCall['usage']) { await send('settle', id, usage); },
    receive(value: unknown) {
      const frame = value as DshHostBudgetResult;
      if (!object(value) || value.type !== 'budget_result' || !pending || closed || frame.phase !== pending.phase
        || frame.callId !== pending.id || frame.sessionId !== request.sessionId || frame.executionId !== request.executionId || typeof frame.ok !== 'boolean') { fail(); return; }
      if (!frame.ok) { fail(); return; }
      clearTimeout(pending.timer); const item = pending; pending = undefined; item.resolve();
    },
    close() { if (pending) fail(); else closed = true; }, fail,
  };
}

/** DSH usage counts are disjoint; reasoning tokens are already in output. */
export function settledUsage(value: unknown): { promptTokens: number; completionTokens: number } | null {
  if (!object(value)) return null;
  const values = [value.inputTokens, value.outputTokens, value.cacheReadTokens ?? 0, value.cacheWriteTokens ?? 0, value.totalTokens];
  if (!values.every(count => Number.isSafeInteger(count) && count >= 0)) return null;
  const promptTokens = value.inputTokens + (value.cacheReadTokens ?? 0) + (value.cacheWriteTokens ?? 0);
  return Number.isSafeInteger(promptTokens) && promptTokens + value.outputTokens === value.totalTokens
    ? { promptTokens, completionTokens: value.outputTokens } : null;
}

/** Uses the fixed provider serializer, including system prompt and tool schemas.
 * UTF-8 bytes plus framing is a conservative upper bound for text tokens; never
 * truncate the actual request in order to fit the reserved maximum. */
export function boundedTextRequest(options: any, policy: DshHostBudgetPolicy, serialize: (options: any) => any): void {
  const textBlocks = (blocks: unknown): boolean => Array.isArray(blocks) && blocks.every(block => object(block)
    && (['text', 'reasoning', 'tool-call'].includes(block.type) || block.type === 'tool-result' && textBlocks(block.content)));
  if (options.provider !== 'deepseek-official' || options.model !== policy.model || options.maxTokens !== policy.maxOutputTokens
    || !Array.isArray(options.messages) || options.messages.some((message: any) => !textBlocks(message?.content))) throw new DshBudgetHostError('DSH_BUDGET_TEXT_ONLY');
  const serialized = serialize(options);
  const upperBound = Buffer.byteLength(JSON.stringify(serialized), 'utf8') + 1024
    + 64 * ((serialized.messages?.length ?? 0) + (serialized.tools?.length ?? 0));
  if (upperBound > policy.maxInputTokens) throw new DshBudgetHostError('DSH_BUDGET_INPUT_TOO_LARGE');
}

export function budgetedStream(policy: DshHostBudgetPolicy, bridge: ReturnType<typeof createHostBudgetBridge>, serialize: (options: any) => any) {
  return async function* (options: any, next: () => AsyncIterable<any>) {
    try { boundedTextRequest(options, policy, serialize); }
    catch (failure) { bridge.block(failure instanceof DshBudgetHostError ? failure.code : 'DSH_BUDGET_UNAVAILABLE'); throw failure; }
    const id = await bridge.reserve();
    let usage: ReturnType<typeof settledUsage> = null; let completed = false; let finish = false; let invalid = false; let usageCount = 0;
    try {
      for await (const chunk of next()) {
        if (finish) invalid = true;
        if (chunk.type === 'usage') { usageCount += 1; usage = settledUsage(chunk.usage); }
        if (chunk.type === 'finish') { finish = true; if (!['stop', 'tool-calls', 'max-tokens'].includes(chunk.reason?.kind)) invalid = true; }
        yield chunk;
      }
      completed = true;
    } finally {
      await bridge.settle(id, completed && finish && !invalid && usageCount === 1 && !options.signal?.aborted ? usage : null);
    }
  };
}
