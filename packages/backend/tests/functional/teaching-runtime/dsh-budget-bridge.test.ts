import { describe, expect, it, vi } from 'vitest';
import { createDshBudgetBridge, type DshBudgetService } from '../../../src/app/teaching-runtime/dsh-budget-bridge.js';
import { boundedTextRequest, budgetedStream, createHostBudgetBridge, createTextRequestMeter, measureTextRequest, settledUsage } from '../../../../../scripts/dsh-host-budget.js';
import type { DshHostBudgetCall, DshHostRunRequest } from '../../../src/app/teaching-runtime/dsh-adapter-contract.js';

const policy = { model: 'synthetic-only', version: 1, maxInputTokens: 10000, maxOutputTokens: 800 };
const request: DshHostRunRequest = { sessionId: 'session-a', executionId: 'execution-a', sessionRoot: '/synthetic',
  resume: false, message: '查询资料', model: policy.model, tools: [], history: [], budget: policy };
const options = { provider: 'deepseek-official', model: policy.model, maxTokens: policy.maxOutputTokens,
  messages: [{ role: 'user', content: [{ type: 'text', text: '查询资料' }] }] };
const serialize = (value: unknown) => value;
const call = (type: DshHostBudgetCall['type'], callId: number, usage?: DshHostBudgetCall['usage']) => ({ type, callId,
  sessionId: request.sessionId, executionId: request.executionId, ...(type === 'budget_settle' ? { usage } : {}) });
async function collect(stream: AsyncIterable<unknown>) { const chunks = []; for await (const chunk of stream) chunks.push(chunk); return chunks; }
function fixture() {
  const reserve = vi.fn(async () => ({})); const settle = vi.fn(async () => ({ state: 'reported' }));
  const parent = createDshBudgetBridge({ service: { reserve, settle } as unknown as DshBudgetService,
    teacherId: 'teacher-a', sessionId: request.sessionId, executionId: request.executionId, policy });
  const frames: DshHostBudgetCall[] = [];
  const host = createHostBudgetBridge(request, frame => {
    frames.push(frame);
    void parent.handle(frame as unknown as Record<string, unknown>).then(response => host.receive(response), () => host.fail());
  });
  return { parent, host, reserve, settle, frames };
}
const usage = { inputTokens: 20, cacheReadTokens: 80, outputTokens: 30, reasoningTokens: 25, totalTokens: 130 };

describe('authoritative unchanged-prefix metering', () => {
  const first = { ...options, system: '系统规则'.repeat(300), tools: [{ name: 'lookup', description: '查询'.repeat(200) }],
    messages: [{ role: 'user', content: [{ type: 'text', text: '记录教学进度'.repeat(180) }] }] };
  const followup = () => ({ ...structuredClone(first), messages: [...structuredClone(first.messages),
    { role: 'assistant', content: [{ type: 'reasoning', text: '先查学生' }, { type: 'tool-call', name: 'lookup', arguments: '{}' }] },
    { role: 'user', content: [{ type: 'tool-result', content: [{ type: 'text', text: '合成学生资料'.repeat(120) }] }] }] });
  it('admits growing tool rounds using cached-inclusive actual usage without increasing reserved caps', () => {
    const meter = createTextRequestMeter(policy, serialize), next = followup();
    expect(meter.measure(next).fits).toBe(false);
    meter.capture(first)(settledUsage({ inputTokens: 50, cacheReadTokens: 1450, outputTokens: 10, totalTokens: 1510 })!.promptTokens);
    const measured = meter.measure(next), added = next.messages.slice(first.messages.length);
    expect(measured.upperBound).toBe(1500 + 1024 + added.reduce((n, item) => n + Buffer.byteLength(JSON.stringify(item)) + 64, 0));
    expect(measured.fits).toBe(true);
    expect(measured.maxInputTokens).toBe(10000);
  });
  it.each(['system', 'tools', 'reasoning', 'reorder', 'delete', 'output', 'model'])('invalidates changed %s', change => {
    const meter = createTextRequestMeter(policy, serialize); meter.capture(first)(1500);
    const next: any = followup();
    if (change === 'system') next.system += 'changed';
    if (change === 'tools') next.tools[0].description += 'changed';
    if (change === 'reasoning') next.messages[0].content.push({ type: 'reasoning', text: 'changed' });
    if (change === 'reorder') next.messages.reverse();
    if (change === 'delete') next.messages.shift();
    if (change === 'output') next.maxTokens += 1;
    if (change === 'model') next.model = 'another-model';
    if (['output', 'model'].includes(change)) expect(() => meter.measure(next)).toThrow('DSH_BUDGET_TEXT_ONLY');
    else expect(meter.measure(next)).toEqual(measureTextRequest(next, policy, serialize));
  });
  it('captures sent bytes before provider mutation and never crosses runs', () => {
    const original = structuredClone(first), meter = createTextRequestMeter(policy, serialize);
    const record = meter.capture(original); original.messages[0].content[0].text = 'mutated'; record(1500);
    expect(meter.measure(followup()).fits).toBe(true);
    expect(meter.measure(original)).toEqual(measureTextRequest(original, policy, serialize));
    expect(createTextRequestMeter(policy, serialize).measure(followup()).fits).toBe(false);
  });
  it('records settled usage for successive provider calls without rejecting byte estimates', async () => {
    const f = fixture(), meter = createTextRequestMeter(policy, serialize);
    const send = budgetedStream(policy, f.host, serialize, meter);
    const next = async function* () { yield { type: 'usage', usage }; yield { type: 'finish', reason: { kind: 'stop' } }; };
    await collect(send(first, next));
    await collect(send(followup(), next));
    expect(f.reserve).toHaveBeenCalledTimes(2);
    expect(f.settle).toHaveBeenCalledTimes(2);
    f.host.close();
  });
  it('does not establish anchors from incomplete or invalid usage', async () => {
    for (const invalid of ['missing', 'error', 'cancelled', 'duplicate']) {
      const f = fixture(), meter = createTextRequestMeter(policy, serialize), controller = new AbortController();
      await collect(budgetedStream(policy, f.host, serialize, meter)({ ...first, signal: controller.signal }, async function* () {
        if (invalid !== 'missing') yield { type: 'usage', usage };
        if (invalid === 'duplicate') yield { type: 'usage', usage };
        if (invalid === 'cancelled') controller.abort();
        yield { type: 'finish', reason: { kind: invalid === 'error' ? 'error' : 'stop' } };
      }));
      expect(meter.measure(followup()).fits).toBe(false);
      f.host.close();
    }
  });
});

describe('per-provider-call durable budget bridge', () => {
  it('does not enter the actual stream until reservation acknowledgement and settles cached input once', async () => {
    const f = fixture(); let allow!: () => void;
    f.reserve.mockImplementationOnce(() => new Promise(resolve => { allow = () => resolve({}); }));
    const next = vi.fn(async function* () { yield { type: 'usage', usage }; yield { type: 'finish', reason: { kind: 'stop' } }; });
    const running = collect(budgetedStream(policy, f.host, serialize)(options, next));
    await vi.waitFor(() => expect(f.reserve).toHaveBeenCalledTimes(1)); expect(next).not.toHaveBeenCalled(); allow();
    await running;
    expect(f.settle).toHaveBeenCalledWith(f.reserve.mock.calls[0][0].id, 'teacher-a', { promptTokens: 100, completionTokens: 30 });
    expect(f.frames.map(frame => frame.type)).toEqual(['budget_reserve', 'budget_settle']);
  });
  it('assigns a new reservation to each attempt and across resumed host invocations', async () => {
    const f = fixture(); const next = async function* () { yield { type: 'finish', reason: { kind: 'error' } }; };
    await collect(budgetedStream(policy, f.host, serialize)(options, next));
    await collect(budgetedStream(policy, f.host, serialize)(options, next));
    const another = fixture(); await collect(budgetedStream(policy, another.host, serialize)(options, next));
    const ids = [...f.reserve.mock.calls, ...another.reserve.mock.calls].map(([entry]) => entry.id);
    expect(new Set(ids).size).toBe(3);
    expect(ids[0]).toMatch(/:1$/); expect(ids[1]).toMatch(/:2$/);
    expect(f.settle.mock.calls.every(args => args[2] === null)).toBe(true);
  });
  it.each(['missing', 'throw', 'cancelled', 'mismatch', 'post-finish', 'duplicate-usage'])('holds the full reserve for %s usage/outcome', async kind => {
    const f = fixture(); const controller = new AbortController();
    const stream = budgetedStream(policy, f.host, serialize)({ ...options, signal: controller.signal }, async function* () {
      if (kind !== 'missing') yield { type: 'usage', usage: kind === 'mismatch' ? { ...usage, totalTokens: 1 } : usage };
      if (kind === 'duplicate-usage') yield { type: 'usage', usage };
      if (kind === 'throw') throw new Error('provider interrupted');
      if (kind === 'cancelled') controller.abort();
      yield { type: 'finish', reason: { kind: 'stop' } };
      if (kind === 'post-finish') yield { type: 'text-delta', text: 'late' };
    });
    if (kind === 'throw') await expect(collect(stream)).rejects.toThrow('provider interrupted'); else await collect(stream);
    expect(f.settle).toHaveBeenCalledWith(expect.any(String), 'teacher-a', null);
  });
  it('passes byte-estimate-over-limit text intact while retaining protocol and image validation', async () => {
    const f = fixture(); const next = vi.fn(async function* () { yield { type: 'finish', reason: { kind: 'stop' } }; });
    const text = '字'.repeat(10000);
    const over = { ...options, messages: [{ role: 'user', content: [{ type: 'text', text }] }] };
    await collect(budgetedStream(policy, f.host, serialize)(over, next));
    expect(f.reserve).toHaveBeenCalledTimes(1); expect(next).toHaveBeenCalledTimes(1);
    expect(over.messages[0].content[0].text).toBe(text);
    const invalid = fixture(), forbidden = vi.fn(async function* () {});
    const image = { ...options, messages: [{ content: [{ type: 'tool-result', content: [{ type: 'image' }] }] }] };
    await expect(collect(budgetedStream(policy, invalid.host, serialize)(image, forbidden))).rejects.toThrow('DSH_BUDGET_TEXT_ONLY');
    expect(invalid.reserve).not.toHaveBeenCalled(); expect(forbidden).not.toHaveBeenCalled();
    expect(() => boundedTextRequest({ ...options, maxTokens: 5000 }, policy, serialize)).toThrow();
    expect(() => boundedTextRequest({ ...options, messages: [{ content: [{ type: 'tool-result', content: [{ type: 'image' }] }] }] }, policy, serialize)).toThrow();
  });
  it('exposes the same conservative UTF-8 preflight measurement used before reservation', () => {
    const measuredOptions = { ...options, messages: [{ role: 'user', content: [{ type: 'text', text: '中文🌤' }] }] };
    const measured = measureTextRequest(measuredOptions, policy, serialize);
    expect(measured.serializedBytes).toBe(Buffer.byteLength(JSON.stringify(measuredOptions), 'utf8'));
    expect(measured.upperBound).toBe(measured.serializedBytes + 1024 + 64 * measuredOptions.messages.length);
    expect(measured.maxInputTokens).toBe(policy.maxInputTokens);
    expect(measured.fits).toBe(true);
    expect(boundedTextRequest(measuredOptions, policy, serialize)).toEqual(measured);
    const oversized = measureTextRequest({ ...options, messages: [{ role: 'user', content: [{ type: 'text', text: '字'.repeat(10000) }] }] }, policy, serialize);
    expect(oversized.upperBound).toBeGreaterThan(oversized.maxInputTokens);
    expect(oversized.fits).toBe(false);
  });
  it('blocks later calls when reserve or settlement fails and never exposes failure internals to the host', async () => {
    const f = fixture(); f.settle.mockRejectedValueOnce(new Error('synthetic-db-password'));
    const next = vi.fn(async function* () { yield { type: 'usage', usage }; yield { type: 'finish', reason: { kind: 'stop' } }; });
    await expect(collect(budgetedStream(policy, f.host, serialize)(options, next))).rejects.toThrow('DSH_BUDGET_UNAVAILABLE');
    await expect(collect(budgetedStream(policy, f.host, serialize)(options, next))).rejects.toThrow('DSH_BUDGET_UNAVAILABLE');
    expect(f.reserve).toHaveBeenCalledTimes(1); expect(next).toHaveBeenCalledTimes(1); expect(f.parent.pending).toBe(true);
  });
  it('rejects identity forgery and duplicate/out-of-order budget frames', async () => {
    const f = fixture();
    await expect(f.parent.handle({ ...call('budget_reserve', 1), teacherId: 'teacher-b' })).rejects.toThrow();
    expect(f.reserve).not.toHaveBeenCalled();
    const valid = fixture(); await valid.parent.handle(call('budget_reserve', 1));
    await expect(valid.parent.handle(call('budget_reserve', 1))).rejects.toThrow();
    expect(valid.reserve).toHaveBeenCalledTimes(1); expect(valid.settle).not.toHaveBeenCalled();
  });
  it('stops all later requests from this host immediately after an overrun is reported', async () => {
    const f = fixture(); f.settle.mockResolvedValueOnce({ state: 'overrun' });
    await f.parent.handle(call('budget_reserve', 1));
    await expect(f.parent.handle(call('budget_settle', 1, { promptTokens: 10001, completionTokens: 20 }))).rejects.toThrow('超出本次预占');
    await expect(f.parent.handle(call('budget_reserve', 2))).rejects.toThrow();
    expect(f.reserve).toHaveBeenCalledTimes(1);
    expect(f.parent.pending).toBe(false);
    expect(f.parent.usage).toMatchObject({ modelCalls: 1, inputTokens: 10001, outputTokens: 20, usageStatus: 'reported' });
  });
  it('retains an earlier unknown call when a later call settles precisely', async () => {
    const f = fixture(); expect(f.parent.usage).toBeNull();
    await f.parent.handle(call('budget_reserve', 1));
    f.settle.mockResolvedValueOnce({ state: 'unknown' }); await f.parent.handle(call('budget_settle', 1, null));
    await f.parent.handle(call('budget_reserve', 2)); await f.parent.handle(call('budget_settle', 2, { promptTokens: 3, completionTokens: 2 }));
    expect(f.parent.pending).toBe(false);
    expect(f.parent.usage).toMatchObject({ modelCalls: null, inputTokens: null, outputTokens: null, usageStatus: 'unknown' });
  });
  it('requires exact authoritative totals and does not double-count reasoning', () => {
    expect(settledUsage(usage)).toEqual({ promptTokens: 100, completionTokens: 30 });
    expect(settledUsage({ ...usage, totalTokens: undefined })).toBeNull();
    expect(settledUsage({ ...usage, inputTokens: -1 })).toBeNull();
  });
});
