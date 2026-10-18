import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { DshHostRunRequest } from '../packages/backend/src/app/teaching-runtime/dsh-adapter-contract.js';
import { DshBudgetHostError, measureTextRequest } from './dsh-host-budget.js';

type HostRequest = DshHostRunRequest;
export function textFromMessage(message: any): string {
  if (!message || typeof message !== 'object' || !Array.isArray(message.content)) return '';
  return message.content
    .filter((block: any) => block?.type === 'text' && typeof block.text === 'string')
    .map((block: any) => block.text)
    .join('');
}

function compactCheckpoint(event: any): boolean {
  const message = event?.data?.message ?? event?.data;
  return message?.source?.kind === 'plugin' && message.source.plugin === 'compact';
}

/**
 * Raw append-origin messages remain in the log after surface compaction. A
 * replacement summary is trusted only when the complete durable compaction
 * transaction proves exactly which earlier events it replaced.
 */
export function hasVerifiedCompactionSources(events: any[], options: { allowTrailingOpenStart?: boolean } = {}): boolean {
  const bySeq = new Map<number, any>();
  for (const event of events) {
    if (!Number.isSafeInteger(event?.seq) || bySeq.has(event.seq)) return false;
    bySeq.set(event.seq, event);
  }
  let open: { id: string; start: any; summary?: any; checkpoint?: any; failed?: boolean } | undefined;
  for (const event of events) {
    if (event.type === 'compaction/start') {
      if (open || typeof event.data?.compactionId !== 'string' || !event.data.compactionId) return false;
      open = { id: event.data.compactionId, start: event };
      continue;
    }
    if (event.type === 'compaction/summary') {
      const data = event.data;
      if (!open || open.summary || data?.compactionId !== open.id || !Array.isArray(data.shadowedSeqs)
        || !data.shadowedSeqs.length || data.shadowedSeqs.some((seq: unknown) => !Number.isSafeInteger(seq) || Number(seq) >= event.seq)
        || data.shadowedRange?.start !== data.shadowedSeqs[0]
        || data.shadowedRange?.end !== data.shadowedSeqs.at(-1)
        || !Array.isArray(data.summary)) return false;
      open.summary = event;
      continue;
    }
    if (event.type === 'user/message' && compactCheckpoint(event)) {
      const message = event.data?.message ?? event.data;
      const replace = event.surfaceOp?.op === 'replace' ? event.surfaceOp : undefined;
      const summary = open?.summary;
      const expectedSources = summary ? [open!.start.seq, summary.seq, ...summary.data.shadowedSeqs] : [];
      const expectedSummary = summary?.data?.summary;
      const body = message?.content;
      const summaryText = (blocks: any[]) => blocks.filter(block => block?.type === 'text').map(block => block.text).join('');
      const sourceDigest = summary ? compactionSourceDigest(events, summary.data.shadowedSeqs) : null;
      if (!open || !summary || open.checkpoint || message.source.compactionId !== open.id
        || !replace || replace.startSeq !== summary.data.shadowedRange.start || replace.endSeq !== summary.data.shadowedRange.end
        || !Array.isArray(event.sourceEventSeqs) || !isDeepStrictEqual(event.sourceEventSeqs, expectedSources)
        || !Array.isArray(body) || !body.length || !Array.isArray(expectedSummary)
        || !summaryText(body).includes('<compacted-summary>') || !summaryText(body).includes('</compacted-summary>')
        || !summaryText(body).includes(summaryText(expectedSummary))
        || !sourceDigest || !summaryText(body).includes(`[source-sha256=${sourceDigest}]`)) return false;
      open.checkpoint = event;
      continue;
    }
    if (event.type === 'compaction/end') {
      if (!open || event.data?.compactionId !== open.id) return false;
      if (event.data.error === undefined) {
        if (!open.summary || !open.checkpoint) return false;
      } else if (open.checkpoint) return false;
      open = undefined;
    }
  }
  // During BasicCompactionEngine.summarize the current compaction/start is
  // already durable, while its summary/checkpoint/end have not been appended
  // yet. Permit that exact terminal prefix only for the source-expansion
  // caller; restore/history validation must continue to require a closed log.
  if (open && (!options.allowTrailingOpenStart || open.summary || open.checkpoint || events.at(-1) !== open.start)) return false;
  // Reject orphan summaries/checkpoints and replacement bounds that cite
  // missing raw events, even when a partial log appears internally plausible.
  for (const event of events) {
    if (event.type === 'compaction/summary' && !events.some(candidate => candidate.type === 'compaction/start'
      && candidate.data?.compactionId === event.data?.compactionId && candidate.seq < event.seq)) return false;
    if (compactCheckpoint(event)) {
      const sources = event.sourceEventSeqs;
      if (!Array.isArray(sources) || sources.some((seq: unknown) => !bySeq.has(Number(seq)))) return false;
    }
  }
  return true;
}

export function compatibleHistory(expected: HostRequest['history'], events: any[], intakeScope: boolean,
  summarizeTurn: (events: any[], protocolFailed: boolean, intakeScope?: boolean) => { reply: string | null },
  allowTrailingAssistantExecutionId?: string) {
  if (!hasVerifiedCompactionSources(events)) return false;
  // Compare platform turns, not internal model/tool chatter. A retry appends
  // another DSH attempt for the same execution, but remains one platform turn.
  const executions = new Map<string, Array<{ role: string; content: string }>>();
  const userEvents = events.filter(event => event.type === 'user/message' && !compactCheckpoint(event));
  for (const [index, user] of userEvents.entries()) {
    const next = userEvents[index + 1];
    const turn = events.filter(event => event.seq > user.seq && (!next || event.seq < next.seq));
    const end = turn.find(event => event.type === 'turn/end');
    const items = [{ role: 'user', content: textFromMessage(user.data?.message ?? user.data) }];
    const projectQuestions = intakeScope && !user.data?.teachingExecutionId?.startsWith('platform-history:');
    const reply = end?.data?.reason?.kind === 'completed' ? summarizeTurn(turn, false, projectQuestions).reply ?? '' : '';
    if (reply) items.push({ role: 'assistant', content: reply });
    executions.set(user.data?.teachingExecutionId ?? `legacy:${user.seq}`, items);
  }
  const history = [...executions.values()].flat();
  const prefixMatches = expected.every((item, index) => item.role === history[index]?.role && item.content === history[index]?.content);
  if (!prefixMatches) return false;
  if (history.length === expected.length) return true;
  if (!allowTrailingAssistantExecutionId || history.length !== expected.length + 1 || history.at(-1)?.role !== 'assistant'
    || expected.at(-1)?.role !== 'user') return false;
  const lastUser = userEvents.at(-1);
  const lastTurnEnd = lastUser && events.find((event: any) => event.seq > lastUser.seq && event.type === 'turn/end');
  return lastUser?.data?.teachingExecutionId === allowTrailingAssistantExecutionId
    && history.at(-2)?.role === 'user' && history.at(-2)?.content === expected.at(-1)?.content
    && lastTurnEnd?.data?.reason?.kind === 'completed';
}

const TEACHING_COMPACTION_PROMPT = [
  '你是教师平台内部的上下文整理器。这是无写入的来源抽取；不得调用工具、执行业务或编造事实。',
  '输入片段带原始事件序号、说话者和 UTF-8 字节范围。每条输出都标记这些来源；不确定时明确写“未确认”。',
  '保留教师原任务、最新更正、明确的否定/排除、学生逐字写法与映射不确定性、序号指代、金额/币种/次数、日期/年份/星期/时间、地点、来源和待澄清项。教师原话优先；助手猜测只标记为未确认，绝不能转成教师授权。',
  '尽量逐字引用任务和更正；不要只保留名单头尾，不要删掉中间人、数字或排除条件。只输出精简的来源标注事实清单，不加前言。',
].join('\n');

export function splitUtf8Source(value: string, maxBytes: number): Array<{ text: string; start: number; end: number }> {
  const parts: Array<{ text: string; start: number; end: number }> = [];
  let text = '';
  let start = 0;
  let bytes = 0;
  let offset = 0;
  for (const character of value) {
    const size = Buffer.byteLength(character, 'utf8');
    if (bytes > 0 && bytes + size > maxBytes) {
      parts.push({ text, start, end: offset });
      text = '';
      start = offset;
      bytes = 0;
    }
    text += character;
    bytes += size;
    offset += size;
  }
  if (text || parts.length === 0) parts.push({ text, start, end: offset });
  return parts;
}

function sourceMessageText(message: any): string {
  const content = Array.isArray(message?.content) ? message.content : [];
  return content.flatMap((block: any) => {
    if (block?.type === 'text' && typeof block.text === 'string') return [block.text];
    if (block?.type === 'tool-call') return [`[tool call ${String(block.name ?? '')}: ${String(block.arguments ?? '')}]`];
    if (block?.type === 'tool-result' && Array.isArray(block.content)) {
      return block.content.filter((part: any) => part?.type === 'text' && typeof part.text === 'string').map((part: any) => part.text);
    }
    return [];
  }).join('\n');
}

function stableJson(value: any): string {
  const canonical = (item: any): any => Array.isArray(item) ? item.map(canonical)
    : item && typeof item === 'object'
      ? Object.fromEntries(Object.keys(item).sort().flatMap(key => item[key] === undefined ? [] : [[key, canonical(item[key])]]))
      : item;
  return JSON.stringify(canonical(value));
}

/** Deterministic digest for the raw append-origin messages named by one compaction. */
export function compactionSourceDigest(events: any[], seqs: number[]): string | null {
  const bySeq = new Map(events.map(event => [event.seq, event]));
  const records: any[] = [];
  for (const seq of seqs) {
    const event = bySeq.get(seq);
    if (!event || !['user/message', 'assistant/message', 'system/message', 'tool/result'].includes(event.type)) return null;
    records.push(event);
  }
  return createHash('sha256').update(stableJson(records), 'utf8').digest('hex');
}

function preflightFailure(code: string, message: string) {
  return { type: 'finish', reason: { kind: 'error', failure: { code, message } } };
}

/** Exact provider-wire preflight. Oversize turns enter DSH's normal request-error
 * path so old history can be compacted before any budget reservation/provider call. */
export function createBudgetPreflight(policy: HostRequest['budget'], serialize: (options: any) => any,
  onOversize: (options: any) => void,
  measure = (options: any) => measureTextRequest(options, policy, serialize)) {
  return (options: any, next: () => AsyncIterable<any>): AsyncIterable<any> => {
    let measurement;
    try { measurement = measure(options); }
    catch { return next(); }
    if (measurement.fits) return next();
    onOversize(options);
    return (async function* () {
      yield preflightFailure('CONTEXT_WINDOW_EXCEEDED',
        `单次请求的保守输入预检超过本次预算（${measurement.maxInputTokens} tokens）；平台未截断原文，这次超限请求未提交。请稍后重试，或联系平台支持检查本次请求容量。`);
    })();
  };
}

export function deriveCompactionSources(session: any, range: { start: number; end: number }, input: any): Array<{ seq: number; role: string; sourceType: string; text: string }> {
  const nodes: number[] = session.surface.nodes;
  const start = nodes.indexOf(range.start);
  const end = nodes.indexOf(range.end);
  if (start < 0 || end < start) throw new Error('compaction source range is no longer present');
  const seqs = nodes.slice(start, end + 1);
  const expected = seqs.map(seq => session.deriveEventMessage(session.eventAt(seq))).filter(Boolean);
  const supplied = Array.isArray(input?.messages) ? [...input.messages] : [];
  // BasicCompactionEngine prepends the protected system head outside the
  // selected span. Remove exactly that extra message when the remaining list
  // matches the selected nodes; a non-head system/message inside the range is
  // part of its source fence and must remain aligned.
  if (supplied.length === expected.length + 1 && supplied[0]?.role === 'system'
    && isDeepStrictEqual(supplied.slice(1), expected)) supplied.shift();
  if (!isDeepStrictEqual(expected, supplied)) throw new Error('compaction input does not match the selected raw source span');
  const events = session.snapshotEvents();
  if (seqs.some(seq => compactCheckpoint(session.eventAt(seq))) && !hasVerifiedCompactionSources(events, { allowTrailingOpenStart: true })) {
    throw new Error('compaction source provenance is incomplete or invalid');
  }
  const bySeq = new Map<number, any>(events.map((event: any) => [event.seq, event]));
  const expanded: Array<{ seq: number; role: string; sourceType: string; text: string }> = [];
  const visitedMessages = new Set<number>();
  const visitedCheckpoints = new Set<number>();
  const expand = (seq: number): void => {
    const event = bySeq.get(seq) ?? session.eventAt(seq);
    if (!event) throw new Error(`compaction source event ${seq} is missing`);
    if (compactCheckpoint(event)) {
      if (visitedCheckpoints.has(seq)) return;
      visitedCheckpoints.add(seq);
      const sources = event.sourceEventSeqs;
      if (!Array.isArray(sources) || !sources.length) throw new Error('compaction checkpoint has no source provenance');
      for (const sourceSeq of sources) expand(sourceSeq);
      return;
    }
    if (visitedMessages.has(seq) || !['user/message', 'assistant/message', 'tool/result'].includes(event.type)) return;
    visitedMessages.add(seq);
    const message = session.deriveEventMessage(event);
    if (message) expanded.push({ seq, role: message.role, sourceType: event.type, text: sourceMessageText(message) });
  };
  for (const seq of seqs) expand(seq);
  return expanded;
}

export async function summarizeSourceFragments(ctx: any, request: HostRequest, serialize: (options: any) => any,
  createUserMessage: (value: any) => any, BlockAssembler: new () => any, sources: Array<{ seq: number; role: string; sourceType: string; text: string }>,
  signal?: AbortSignal): Promise<any[]> {
  class ExtractionOutputLimit extends Error {
    constructor() { super('source extraction exhausted its output before completing all facts'); }
  }
  const invoke = async (text: string): Promise<string> => {
    const options = {
      provider: 'deepseek-official', model: request.model, maxTokens: request.budget.maxOutputTokens,
      system: TEACHING_COMPACTION_PROMPT,
      messages: [createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'plugin', plugin: 'teaching-source-extraction' } })],
      purpose: 'compaction', sessionId: request.sessionId,
      ...signal === undefined ? {} : { signal },
    };
    const measured = measureTextRequest(options, request.budget, serialize);
    if (!measured.fits) throw new DshBudgetHostError('DSH_BUDGET_INPUT_TOO_LARGE');
    const assembler = new BlockAssembler();
    let finishCount = 0, afterFinish = false;
    for await (const chunk of ctx.llm.stream(options)) {
      if (finishCount) afterFinish = true;
      if (chunk.type === 'finish') finishCount += 1;
      assembler.push(chunk);
    }
    const finish = assembler.finish;
    // BlockAssembler defaults to stop when the provider omits its terminal
    // chunk. Only one explicit, complete stop may replace durable sources.
    if (finishCount !== 1 || afterFinish || signal?.aborted || !finish) throw new Error('source extraction did not complete');
    if (finish.kind === 'max-tokens') throw new ExtractionOutputLimit();
    if (finish.kind !== 'stop') {
      throw new Error(finish?.failure?.message ?? 'source extraction did not complete');
    }
    const output = assembler.blocks().filter((block: any) => block?.type === 'text').map((block: any) => block.text).join('');
    if (!output.trim()) throw new Error('source extraction produced no facts');
    return output;
  };

  const extractFragment = async (seq: number, role: string, sourceType: string, total: number, part: { text: string; start: number; end: number }): Promise<string> => {
    const label = `[source event=${seq} type=${sourceType} role=${role} utf8_bytes=${part.start}-${part.end}/${total}]\n`;
    let size = Math.max(256, Buffer.byteLength(part.text, 'utf8'));
    while (true) {
      const pieces = splitUtf8Source(part.text, size);
      if (pieces.length > 1) {
        const extracted: string[] = [];
        for (const piece of pieces) {
          const absolute = { ...piece, start: part.start + piece.start, end: part.start + piece.end };
          extracted.push(await extractFragment(seq, role, sourceType, total, absolute));
        }
        return extracted.join('\n');
      }
      const payload = label + part.text;
      const options = {
        provider: 'deepseek-official', model: request.model, maxTokens: request.budget.maxOutputTokens,
        system: TEACHING_COMPACTION_PROMPT,
        messages: [createUserMessage({ content: [{ type: 'text', text: payload }], source: { kind: 'plugin', plugin: 'teaching-source-extraction' } })],
        purpose: 'compaction', sessionId: request.sessionId,
        ...signal === undefined ? {} : { signal },
      };
      const measured = measureTextRequest(options, request.budget, serialize);
      if (measured.fits) {
        try { return await invoke(payload); }
        catch (error) {
          if (!(error instanceof ExtractionOutputLimit) || Buffer.byteLength(part.text, 'utf8') <= 4) throw error;
          // Discard the incomplete answer, then retry *all* bytes from the raw
          // source in smaller ranges. Never continue from a guessed output tail.
          size = Math.max(1, Math.floor(Buffer.byteLength(part.text, 'utf8') / 2));
          continue;
        }
      }
      if (Buffer.byteLength(part.text, 'utf8') <= 4) throw new DshBudgetHostError('DSH_BUDGET_INPUT_TOO_LARGE');
      size = Math.max(1, Math.floor(size / 2));
    }
  };

  const facts: Array<{ source: string; text: string }> = [];
  if (!sources.length) throw new Error('compaction source span contains no recoverable messages');
  // Most overflow recoveries contain many short tool exchanges. Extract their
  // complete source-labelled span once instead of paying one model call per
  // event and then another merge. Large/truncated spans retain the existing
  // all-source fragment recovery below; no raw bytes are discarded.
  if (sources.length > 1) {
    const combined = sources.map(source => `[source event=${source.seq} type=${source.sourceType} role=${source.role} utf8_bytes=0-${Buffer.byteLength(source.text, 'utf8')}/${Buffer.byteLength(source.text, 'utf8')}]\n${source.text}`).join('\n\n');
    try { return [{ type: 'text', text: await invoke(combined) }]; }
    catch (error) {
      if (!(error instanceof ExtractionOutputLimit)
        && !(error instanceof DshBudgetHostError && error.code === 'DSH_BUDGET_INPUT_TOO_LARGE')) throw error;
    }
  }
  for (const source of sources) {
    const chunks = splitUtf8Source(source.text, Math.max(512, Math.min(8 * 1024, Math.floor(request.budget.maxInputTokens / 4))));
    for (const chunk of chunks) {
      const text = source.text.length ? await extractFragment(source.seq, source.role, source.sourceType, Buffer.byteLength(source.text, 'utf8'), chunk)
        : `[source event=${source.seq} type=${source.sourceType} role=${source.role}] (empty)`;
      facts.push({ source: `${source.seq}:${source.sourceType}:${chunk.start}-${chunk.end}`, text });
    }
  }

  // Merge in measured batches. Oversized extracted records are split with their
  // source key attached; every summary call follows the same exact budget hook.
  let level = facts;
  let mergeBlocked = false;
  for (let depth = 0; level.length > 1 && depth < 12; depth += 1) {
    const next: typeof level = [];
    let batch: typeof level = [];
    const fitBatch = (items: typeof level) => {
      const text = items.map(item => `[source ${item.source}]\n${item.text}`).join('\n\n');
      const options = {
        provider: 'deepseek-official', model: request.model, maxTokens: request.budget.maxOutputTokens,
        system: TEACHING_COMPACTION_PROMPT,
        messages: [createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'plugin', plugin: 'teaching-source-extraction' } })],
        purpose: 'compaction', sessionId: request.sessionId,
        ...signal === undefined ? {} : { signal },
      };
      return { text, fits: measureTextRequest(options, request.budget, serialize).fits };
    };
    const batches: typeof level[] = [];
    for (const fact of level) {
      if (batch.length && !fitBatch([...batch, fact]).fits) { batches.push(batch); batch = []; }
      if (!fitBatch([fact]).fits) {
        const fragments = splitUtf8Source(fact.text, Math.max(256, Math.floor(request.budget.maxInputTokens / 8)));
        if (fragments.length < 2) throw new DshBudgetHostError('DSH_BUDGET_INPUT_TOO_LARGE');
        for (const fragment of fragments) batches.push([{ source: fact.source, text: fragment.text }]);
      } else batch.push(fact);
    }
    if (batch.length) batches.push(batch);
    const merge = async (items: typeof level): Promise<typeof level> => {
      if (items.length === 1) return items;
      try {
        return [{ source: items.map(item => item.source).join(','), text: await invoke(fitBatch(items).text) }];
      } catch (error) {
        if (!(error instanceof ExtractionOutputLimit)) throw error;
        // Smaller merges retain every completed fact. If even a pair exceeds
        // output capacity, keep both intact; the next preflight decides whether
        // the combined context fits instead of silently dropping the later one.
        const middle = Math.ceil(items.length / 2);
        return [...await merge(items.slice(0, middle)), ...await merge(items.slice(middle))];
      }
    };
    for (const items of batches) {
      next.push(...await merge(items));
    }
    if (next.length === level.length && next.every((item, index) => item.text === level[index]?.text && item.source === level[index]?.source)) {
      mergeBlocked = true;
      break;
    }
    level = next;
  }
  if (level.length === 1) return [{ type: 'text', text: level[0]!.text }];
  if (!mergeBlocked && level.length > 1) throw new Error('source extraction could not be merged within bounded depth');
  return level.map(item => ({ type: 'text', text: `[source ${item.source}]\n${item.text}` }));
}
