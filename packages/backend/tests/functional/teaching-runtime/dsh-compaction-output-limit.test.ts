import { describe, expect, it } from 'vitest';
import { summarizeSourceFragments } from '../../../../../scripts/dsh-teaching-compaction.js';
import { budgetedStream, createHostBudgetBridge } from '../../../../../scripts/dsh-host-budget.js';
import type { DshHostRunRequest } from '../../../src/app/teaching-runtime/dsh-adapter-contract.js';

const request: DshHostRunRequest = { sessionId: 'output-limit', executionId: 'output-limit-turn', sessionRoot: '/synthetic',
  message: '继续', history: [], tools: [], resume: false, model: 'synthetic-only',
  budget: { model: 'synthetic-only', version: 1, maxInputTokens: 50_000, maxOutputTokens: 100 } };
const usage = { inputTokens: 50, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 150 };
const source = (seq: number, text: string) => ({ seq, role: 'user', sourceType: 'user/message', text });
class Assembler {
  finish: any = { kind: 'stop' };
  text = '';
  push(chunk: any) { if (chunk.type === 'text-delta') this.text += chunk.text; if (chunk.type === 'finish') this.finish = chunk.reason; }
  blocks() { return [{ type: 'text', text: this.text }]; }
}
function fixture(response: (text: string, index: number) => { text: string; finish?: string }) {
  const requests: string[] = [], frames: any[] = [];
  const bridge = createHostBudgetBridge(request, frame => { frames.push(frame); queueMicrotask(() => bridge.receive({
    type: 'budget_result', phase: frame.type === 'budget_reserve' ? 'reserve' : 'settle',
    sessionId: frame.sessionId, executionId: frame.executionId, callId: frame.callId, ok: true,
  })); });
  const budgetStream = budgetedStream(request.budget, bridge, value => value);
  const ctx = { llm: { stream: (options: any) => budgetStream(options, async function* () {
    const text = options.messages[0].content[0].text;
    requests.push(text);
    const result = response(text, requests.length);
    yield { type: 'text-delta', text: result.text };
    yield { type: 'usage', usage };
    if (result.finish) yield { type: 'finish', reason: { kind: result.finish } };
  }) } };
  const run = (sources: ReturnType<typeof source>[]) => summarizeSourceFragments(ctx, request, value => value,
    value => ({ role: 'user', ...value }), Assembler, sources);
  return { run, requests, frames, bridge };
}
const facts = (blocks: any[]) => blocks.map(block => block.text).join('').replace(/\[source[^\]]*\]/g, '').replace(/\s+/g, '');

describe('source extraction output limits preserve the complete source', () => {
  it('extracts a complete short multi-event span in one call with every source preserved', async () => {
    const f = fixture(text => ({ text, finish: 'stop' }));
    try {
      const result = await f.run([source(1, '第一人甲，高一。'), source(2, '第二人乙缴费2600元，排除丙和丁。')]);
      expect(facts(result)).toContain('第一人甲，高一。');
      expect(facts(result)).toContain('第二人乙缴费2600元，排除丙和丁。');
      expect(f.requests).toHaveLength(1);
      expect(f.requests[0]).toContain('event=1');
      expect(f.requests[0]).toContain('event=2');
    } finally { f.bridge.close(); }
  });
  it('retries truncated extraction with smaller raw-source ranges and charges every actual call', async () => {
    const original = '第一人甲，高一；第二人乙，高一；第二人缴费2600元、10次、每次260元；排除丙和丁；甲乙周六10–12；戊己周日14–16。';
    const input = [source(7, original)];
    const f = fixture((text, index) => index === 1 ? { text: '第一人甲，高一', finish: 'max-tokens' }
      : { text, finish: 'stop' });
    try {
      const result = await f.run(input);
      expect(f.requests.length).toBeGreaterThan(1);
      expect(facts(result)).toContain(original);
      expect(input).toEqual([source(7, original)]);
      expect(f.requests.slice(1).join('\n')).toContain('utf8_bytes=0-');
      const settles = f.frames.filter(frame => frame.type === 'budget_settle');
      expect(settles).toHaveLength(f.requests.length);
      expect(settles.every(frame => frame.usage?.promptTokens === 50 && frame.usage?.completionTokens === 100)).toBe(true);
    } finally { f.bridge.close(); }
  });

  it('keeps all completed facts when the merge itself exhausts its output', async () => {
    const f = fixture((text, index) => index === 1 || index > 3 ? { text: '第一人甲，高一', finish: 'max-tokens' }
      : { text, finish: 'stop' });
    try {
      const result = await f.run([source(1, '第一人甲，高一。'), source(2, '第二人乙缴费2600元，排除丙和丁。')]);
      expect(facts(result)).toContain('第一人甲，高一。');
      expect(facts(result)).toContain('第二人乙缴费2600元，排除丙和丁。');
      expect(result).toHaveLength(2);
      expect(f.frames.filter(frame => frame.type === 'budget_settle')).toHaveLength(4);
    } finally { f.bridge.close(); }
  });

  it('rejects a truncated indivisible source instead of returning a replacement summary', async () => {
    const input = [source(3, '甲')];
    const f = fixture(() => ({ text: '部分事实', finish: 'max-tokens' }));
    try {
      await expect(f.run(input)).rejects.toThrow(/source extraction/);
      expect(input).toEqual([source(3, '甲')]);
      expect(f.requests).toHaveLength(1);
      expect(f.frames.filter(frame => frame.type === 'budget_settle')).toHaveLength(1);
    } finally { f.bridge.close(); }
  });

  it('rejects missing terminal metadata even when the assembler defaults to stop', async () => {
    const f = fixture(() => ({ text: '只输出了第一人' }));
    try {
      await expect(f.run([source(4, '第一人甲；第二人乙。')])).rejects.toThrow(/source extraction/);
      expect(f.frames.filter(frame => frame.type === 'budget_settle')).toEqual([expect.objectContaining({ usage: null })]);
    } finally { f.bridge.close(); }
  });
});
