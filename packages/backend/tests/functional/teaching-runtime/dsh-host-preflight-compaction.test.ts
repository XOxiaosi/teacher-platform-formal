import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { compactionSourceDigest, compatibleHistory, createBudgetPreflight, deriveCompactionSources, hasVerifiedCompactionSources, splitUtf8Source } from '../../../../../scripts/dsh-teaching-host.js';
import type { DshHostRunRequest } from '../../../src/app/teaching-runtime/dsh-adapter-contract.js';

const request: DshHostRunRequest = {
  sessionId: 'synthetic-session', sessionRoot: '/tmp/synthetic-dsh-session', executionId: 'synthetic-execution', resume: false,
  message: '查询合成学生余额', model: 'synthetic-only', history: [],
  budget: { model: 'synthetic-only', version: 1, maxInputTokens: 50000, maxOutputTokens: 1000 }, tools: [],
};

describe('DSH first-request budget preflight and compaction provenance', () => {  it('preflights the exact provider serialization and never reaches budget/provider next when over limit', async () => {
    const serialize = (options: any) => ({ messages: options.messages.map((message: any) => ({
      role: message.role, content: message.content.map((block: any) => block.text).join(''),
    })), tools: options.tools ?? [] });
    const options: any = { provider: 'deepseek-official', model: 'synthetic-only', maxTokens: 1000,
      messages: [{ role: 'user', content: [{ type: 'text', text: '正常教师请求'.repeat(200) }] }] };
    const onOversize = vi.fn();
    const overLimit = createBudgetPreflight({ ...request.budget, maxInputTokens: 1200 }, serialize, onOversize);
    const providerNext = vi.fn(async function* () { yield { type: 'finish', reason: { kind: 'stop' } }; });
    const chunks: any[] = [];
    for await (const chunk of overLimit(options, providerNext)) chunks.push(chunk);
    expect(providerNext).not.toHaveBeenCalled();
    expect(onOversize).toHaveBeenCalledWith(options);
    expect(chunks).toEqual([{ type: 'finish', reason: { kind: 'error', failure: expect.objectContaining({ code: 'CONTEXT_WINDOW_EXCEEDED' }) } }]);
    expect(chunks[0]!.reason.failure.message).toContain('平台未截断原文');
    expect(chunks[0]!.reason.failure.message).not.toMatch(/拆分|拆成|短任务/);
    const fits = createBudgetPreflight({ ...request.budget, maxInputTokens: 20_000 }, serialize, vi.fn());
    const accepted = vi.fn(async function* () { yield { type: 'finish', reason: { kind: 'stop' } }; });
    for await (const chunk of fits(options, accepted)) expect(chunk.type).toBe('finish');
    expect(accepted).toHaveBeenCalledOnce();
  });
  it('trusts only complete compaction replacements whose raw source event sequence and bounds match', () => {
    const sourceEvents: any[] = [
      { seq: 0, type: 'user/message', surfaceOp: 'append', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '原始教师任务' }] } },
      { seq: 1, type: 'assistant/message', surfaceOp: 'append', data: { message: { content: [{ type: 'text', text: '助手历史答复' }] } } },
    ];
    const digest = compactionSourceDigest(sourceEvents, [0, 1]);
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    const summary = [{ type: 'text', text: `[source-sha256=${digest}] 来源0：保留教师原话与金额。` }];
    const events: any[] = [
      ...sourceEvents,
      { seq: 2, type: 'compaction/start', data: { compactionId: 'compact:1', turn: null } },
      { seq: 3, type: 'compaction/summary', data: { compactionId: 'compact:1', summary,
        shadowedRange: { start: 0, end: 1 }, shadowedSeqs: [0, 1], shadowedTokenCount: 900 } },
      { seq: 4, type: 'user/message', surfaceOp: { op: 'replace', startSeq: 0, endSeq: 1 }, sourceEventSeqs: [2, 3, 0, 1],
        data: { source: { kind: 'plugin', plugin: 'compact', compactionId: 'compact:1' }, content: [
          { type: 'text', text: '<compacted-summary>' }, ...summary, { type: 'text', text: '</compacted-summary>' },
        ] } },
      { seq: 5, type: 'compaction/end', data: { compactionId: 'compact:1', turn: null } },
    ];
    expect(hasVerifiedCompactionSources(events)).toBe(true);
    expect(compatibleHistory([{ role: 'user', content: '原始教师任务' }], events)).toBe(true);
    const corruptSources = structuredClone(events);
    corruptSources[4]!.sourceEventSeqs = [2, 3, 1];
    expect(hasVerifiedCompactionSources(corruptSources)).toBe(false);
    expect(compatibleHistory([{ role: 'user', content: '助手生成的压缩摘要' }], corruptSources)).toBe(false);
    const corruptBounds = structuredClone(events);
    corruptBounds[4]!.surfaceOp.endSeq = 0;
    expect(hasVerifiedCompactionSources(corruptBounds)).toBe(false);
    const corruptSourceContent = structuredClone(events);
    corruptSourceContent[0]!.data.content[0].text = '被改写的原始教师任务';
    expect(hasVerifiedCompactionSources(corruptSourceContent)).toBe(false);
    expect(hasVerifiedCompactionSources(events.slice(0, 5))).toBe(false);
  });
  it('re-expands verified checkpoint provenance before a second compaction so original details survive', () => {
    const user = (text: string) => ({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } });
    const assistant = (text: string) => ({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } });
    const original = [
      { seq: 0, ...user('第二人9月20日缴10次共2600元，每次260元；只登记她的五次出勤，排除同音写法甲和乙。') },
      { seq: 1, ...assistant('建议按两个周课组登记；助手猜测的姓名映射未确认。') },
      { seq: 2, type: 'tool/result', data: { message: { role: 'user', source: { kind: 'tool', callId: 'lookup-1' },
        content: [{ type: 'tool-result', toolCallId: 'lookup-1', isError: false,
          content: [{ type: 'text', text: '正式查询回读：该生当前单价260元/节、课时余额5次。' }] }] } } },
    ] as any[];
    const firstDigest = compactionSourceDigest(original, [0, 1, 2])!;
    const firstSummary = [{ type: 'text', text: `[source-sha256=${firstDigest}] 已提取：新增学生和周期课程。` }];
    const events: any[] = [
      ...original,
      { seq: 3, type: 'compaction/start', data: { compactionId: 'compact:first', turn: null } },
      { seq: 4, type: 'compaction/summary', data: { compactionId: 'compact:first', summary: firstSummary,
        shadowedRange: { start: 0, end: 2 }, shadowedSeqs: [0, 1, 2], shadowedTokenCount: 800 } },
      { seq: 5, type: 'user/message', surfaceOp: { op: 'replace', startSeq: 0, endSeq: 2 }, sourceEventSeqs: [3, 4, 0, 1, 2],
        data: { source: { kind: 'plugin', plugin: 'compact', compactionId: 'compact:first' }, content: [
          { type: 'text', text: '<compacted-summary>' }, ...firstSummary, { type: 'text', text: '</compacted-summary>' },
        ] } },
      { seq: 6, type: 'compaction/end', data: { compactionId: 'compact:first', turn: null } },
      { seq: 7, ...user('再补充：高三两人周日14–16，两个名字写法都排除。') },
      { seq: 8, ...assistant('我会保留原排除条件，姓名映射不作确认。') },
    ];
    const secondDigest = compactionSourceDigest(events, [5, 7, 8])!;
    const secondSummary = [{ type: 'text', text: `[source-sha256=${secondDigest}] 已提取：高三周日上课；排除两名学生。` }];
    events.push(
      { seq: 9, type: 'compaction/start', data: { compactionId: 'compact:second', turn: null } },
      { seq: 10, type: 'compaction/summary', data: { compactionId: 'compact:second', summary: secondSummary,
        shadowedRange: { start: 5, end: 8 }, shadowedSeqs: [5, 7, 8], shadowedTokenCount: 950 } },
      { seq: 11, type: 'user/message', surfaceOp: { op: 'replace', startSeq: 5, endSeq: 8 }, sourceEventSeqs: [9, 10, 5, 7, 8],
        data: { source: { kind: 'plugin', plugin: 'compact', compactionId: 'compact:second' }, content: [
          { type: 'text', text: '<compacted-summary>' }, ...secondSummary, { type: 'text', text: '</compacted-summary>' },
        ] } },
      { seq: 12, type: 'compaction/end', data: { compactionId: 'compact:second', turn: null } },
    );
    expect(hasVerifiedCompactionSources(events)).toBe(true);
    const bySeq = new Map(events.map(event => [event.seq, event]));
    const derive = (event: any) => {
      const data = event.data?.message ?? event.data;
      return { role: event.type === 'assistant/message' ? 'assistant' : 'user', content: data.content };
    };
    const session = { surface: { nodes: [5, 7, 8] }, snapshotEvents: () => events,
      eventAt: (seq: number) => bySeq.get(seq), deriveEventMessage: derive };
    const selected = [5, 7, 8].map(seq => derive(bySeq.get(seq)));
    const sources = deriveCompactionSources(session, { start: 5, end: 8 }, { messages: selected });
    expect(sources.map(source => source.seq)).toEqual([0, 1, 2, 7, 8]);
    expect(sources[0]!.text).toContain('10次共2600元');
    expect(sources[0]!.text).toContain('只登记她的五次出勤');
    expect(sources[0]!.text).toContain('排除同音写法甲和乙');
    expect(sources[1]!.text).toContain('姓名映射未确认');
    expect(sources[2]).toMatchObject({ sourceType: 'tool/result', role: 'user' });
    expect(sources[2]!.text).toContain('该生当前单价260元/节、课时余额5次');
    expect(sources.map(source => source.text).join('\n')).not.toContain('已提取：新增学生和周期课程');
  });
  it('includes a non-head cold-start system event in compaction provenance without treating it as teacher facts', () => {
    const events: any[] = [
      { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '原始任务：缴费2600元，按实际日期登记五次。' }] } },
      { seq: 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '姓名候选尚未确认。' }] } } },
      { seq: 2, type: 'system/message', data: { message: { role: 'system', source: { kind: 'plugin', plugin: 'system-prompt' },
        content: [{ type: 'text', text: '当轮教师平台系统提示。' }] } } },
    ];
    const bySeq = new Map(events.map(event => [event.seq, event]));
    const derive = (event: any) => event.type === 'user/message' ? { role: 'user', ...event.data } : event.data.message;
    const coldSession = { surface: { nodes: [0, 1, 2] }, snapshotEvents: () => events,
      eventAt: (seq: number) => bySeq.get(seq), deriveEventMessage: derive };
    const selected = [0, 1, 2].map(seq => derive(bySeq.get(seq)));
    const firstSources = deriveCompactionSources(coldSession, { start: 0, end: 2 }, { messages: selected });
    expect(firstSources.map(source => source.seq)).toEqual([0, 1]);
    const firstDigest = compactionSourceDigest(events, [0, 1, 2]);
    expect(firstDigest).toMatch(/^[a-f0-9]{64}$/);
    const firstSummary = [{ type: 'text', text: `[source-sha256=${firstDigest}] 已提取任务事实。` }];
    events.push(
      { seq: 3, type: 'compaction/start', data: { compactionId: 'compact:cold', turn: null } },
      { seq: 4, type: 'compaction/summary', data: { compactionId: 'compact:cold', summary: firstSummary,
        shadowedRange: { start: 0, end: 2 }, shadowedSeqs: [0, 1, 2], shadowedTokenCount: 700 } },
      { seq: 5, type: 'user/message', surfaceOp: { op: 'replace', startSeq: 0, endSeq: 2 }, sourceEventSeqs: [3, 4, 0, 1, 2],
        data: { source: { kind: 'plugin', plugin: 'compact', compactionId: 'compact:cold' }, content: [
          { type: 'text', text: '<compacted-summary>' }, ...firstSummary, { type: 'text', text: '</compacted-summary>' },
        ] } },
      { seq: 6, type: 'compaction/end', data: { compactionId: 'compact:cold', turn: null } },
      { seq: 7, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '继续核对上一任务。' }] } },
    );
    const secondDigest = compactionSourceDigest(events, [5, 7])!;
    const secondSummary = [{ type: 'text', text: `[source-sha256=${secondDigest}] 继续核对。` }];
    events.push(
      { seq: 8, type: 'compaction/start', data: { compactionId: 'compact:cold-second', turn: null } },
      { seq: 9, type: 'compaction/summary', data: { compactionId: 'compact:cold-second', summary: secondSummary,
        shadowedRange: { start: 5, end: 7 }, shadowedSeqs: [5, 7], shadowedTokenCount: 900 } },
      { seq: 10, type: 'user/message', surfaceOp: { op: 'replace', startSeq: 5, endSeq: 7 }, sourceEventSeqs: [8, 9, 5, 7],
        data: { source: { kind: 'plugin', plugin: 'compact', compactionId: 'compact:cold-second' }, content: [
          { type: 'text', text: '<compacted-summary>' }, ...secondSummary, { type: 'text', text: '</compacted-summary>' },
        ] } },
      { seq: 11, type: 'compaction/end', data: { compactionId: 'compact:cold-second', turn: null } },
    );
    expect(hasVerifiedCompactionSources(events)).toBe(true);
    const session = { surface: { nodes: [5, 7] }, snapshotEvents: () => events,
      eventAt: (seq: number) => bySeq.get(seq), deriveEventMessage: derive };
    bySeq.set(3, events[3]); bySeq.set(4, events[4]); bySeq.set(5, events[5]);
    bySeq.set(6, events[6]); bySeq.set(7, events[7]);
    const secondMessages = [5, 7].map(seq => derive(bySeq.get(seq)));
    const restored = deriveCompactionSources(session, { start: 5, end: 7 }, { messages: secondMessages });
    expect(restored.map(source => source.seq)).toEqual([0, 1, 7]);
    expect(restored.map(source => source.text).join('\n')).not.toContain('当轮教师平台系统提示');
    expect(restored[0]!.text).toContain('原始任务：缴费2600元');
  });
  it('splits Unicode source text at exact UTF-8 boundaries without losing or duplicating bytes', () => {
    const value = '甲🙂乙丙🙂丁';
    const parts = splitUtf8Source(value, 5);
    expect(parts.map(part => part.text).join('')).toBe(value);
    const bytes = Buffer.from(value, 'utf8');
    expect(parts.map(part => bytes.subarray(part.start, part.end).toString('utf8')).join('')).toBe(value);
    expect(parts[0]!.start).toBe(0);
    expect(parts.at(-1)!.end).toBe(bytes.length);
    for (const part of parts) expect(Buffer.byteLength(part.text, 'utf8')).toBeLessThanOrEqual(5);
  });
  it('runs first-request preflight, budgeted source compaction, and one successful retry without network or database access', async () => {
    const runtimeRoot = resolve(process.cwd(), '..', '..', '..', 'teacher-platform-dsh-runtime');
    await expect(stat(join(runtimeRoot, 'vendor', 'cordis', 'src', 'index.ts'))).resolves.toBeDefined();
    await expect(stat(join(runtimeRoot, 'tsconfig.json'))).resolves.toBeDefined();
    const sessionRoot = await mkdtemp(join(tmpdir(), 'teacher-dsh-host-preflight-'));
    const providerErrorSessionRoot = await mkdtemp(join(tmpdir(), 'teacher-dsh-host-provider-overflow-'));
    const expandingSessionRoot = await mkdtemp(join(tmpdir(), 'teacher-dsh-host-expanding-'));
    const userTask = '原始教师任务：缴费2600元，每次260元；只登记第二人的五次出勤，明确排除同音写法甲和乙。'
      + '课堂材料🙂'.repeat(4_000);
    const integrationRequest: DshHostRunRequest = {
      ...request,
      sessionId: 'synthetic-first-overflow', executionId: 'synthetic-first-overflow-turn', sessionRoot,
      resume: false, model: 'synthetic-local-only', message: '继续核对并保留原任务。',
      history: [
        { role: 'user', content: userTask },
        { role: 'assistant', content: '助手猜测的姓名映射未确认。' },
        { role: 'user', content: '继续核对并保留原任务。' },
      ],
      budget: { model: 'synthetic-local-only', version: 1, maxInputTokens: 30_000, maxOutputTokens: 1_000 },
      tools: [],
    };
    const providerErrorRequest: DshHostRunRequest = {
      ...integrationRequest, sessionId: 'synthetic-provider-overflow', executionId: 'synthetic-provider-overflow-turn',
      sessionRoot: providerErrorSessionRoot,
      history: [
        { role: 'user', content: '原始教师任务：缴费2600元，每次260元；只登记第二人的五次出勤，明确排除同音写法甲和乙。' + '课堂材料🙂'.repeat(500) },
        { role: 'assistant', content: '助手猜测的姓名映射未确认。' },
        { role: 'user', content: '继续核对并保留原任务。' },
      ],
    };
    try {
      const testScript = `
        import { join } from 'node:path';
        import { pathToFileURL } from 'node:url';
        let input = '';
        for await (const chunk of process.stdin) input += chunk;
        const { hostPath, runtimeRoot, scenarios } = JSON.parse(input);
        const { runDshHost, createHostToolBridge } = await import(pathToFileURL(hostPath).href);
        const observedRequests = [];
        const moduleCache = new Map();
        let simulateProviderOverflow = false;
        let expandSummary = false;
        let providerMainCalls = 0;
        const load = async relativePath => {
          if (relativePath === 'packages/llm/llm-deepseek/src/index.ts') {
            const llm = await load('packages/llm/llm/src/index.ts');
            return { name: 'synthetic-deepseek-provider', inject: ['llm'], apply(ctx) {
              class OfflineAdapter extends llm.LlmAdapter {
                async *stream(options) {
                  observedRequests.push(options);
                  if (options.purpose !== 'compaction' && simulateProviderOverflow && providerMainCalls++ === 0) {
                    yield { type: 'finish', reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'synthetic provider context limit' } } };
                    return;
                  }
                  const text = options.purpose === 'compaction'
                    ? expandSummary ? options.messages.map(message => message.content.map(block => block.text ?? '').join('')).join('').repeat(2)
                      : '保留原始任务：2600元；每次260元；第二人五次；排除甲和乙；助手映射未确认。'
                    : '长任务已完成预算预检、上下文整理并安全重试。';
                  yield { type: 'block-start', index: 0, blockType: 'text' };
                  yield { type: 'text-delta', index: 0, text };
                  yield { type: 'block-end', index: 0, block: { type: 'text', text } };
                  yield { type: 'usage', usage: { inputTokens: 60, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 80 } };
                  yield { type: 'finish', reason: { kind: 'stop' } };
                }
              }
              ctx.llm.registerAdapter(['deepseek-official'], new OfflineAdapter());
            } };
          }
          if (!moduleCache.has(relativePath)) moduleCache.set(relativePath, import(pathToFileURL(join(runtimeRoot, relativePath)).href));
          return moduleCache.get(relativePath);
        };
        const outputs = [];
        for (const scenario of scenarios) {
          const request = scenario.request;
          const requestOffset = observedRequests.length;
          simulateProviderOverflow = scenario.simulateProviderOverflow;
          expandSummary = scenario.expandSummary ?? false;
          providerMainCalls = 0;
          const budgetFrames = [];
          let hostBridge;
          hostBridge = createHostToolBridge(request, frame => {
            budgetFrames.push(frame);
            if (frame.type === 'budget_reserve' || frame.type === 'budget_settle') queueMicrotask(() => hostBridge.receive({
              type: 'budget_result', phase: frame.type === 'budget_reserve' ? 'reserve' : 'settle',
              sessionId: frame.sessionId, executionId: frame.executionId, callId: frame.callId, ok: true,
            }));
          });
          try {
            const result = await runDshHost(runtimeRoot, request, hostBridge, load);
            const calls = observedRequests.slice(requestOffset);
            const compaction = calls.filter(options => options.purpose === 'compaction');
            const extractionInputs = compaction.flatMap(options => options.messages.flatMap(message =>
              message.content.flatMap(block => block.type === 'text' ? [block.text] : []))).join('\\n');
            outputs.push({ result, compactionCalls: compaction.length,
              mainCalls: calls.filter(options => options.purpose !== 'compaction').length, extractionInputs, budgetFrames });
          } catch (error) {
            outputs.push({ failure: { message: error.message, code: error.code },
              requestPurposes: observedRequests.slice(requestOffset).map(options => options.purpose), budgetFrames });
          } finally { hostBridge.close(); }
        }
        process.stdout.write(JSON.stringify(outputs));
      `;
      const hostPath = fileURLToPath(new URL('../../../../../scripts/dsh-teaching-host.ts', import.meta.url));
      const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', testScript], {
        cwd: runtimeRoot, input: JSON.stringify({ hostPath, runtimeRoot, scenarios: [
          { request: integrationRequest, simulateProviderOverflow: false },
          { request: providerErrorRequest, simulateProviderOverflow: true },
          { request: { ...providerErrorRequest, sessionRoot: expandingSessionRoot }, simulateProviderOverflow: true, expandSummary: true },
        ] }),
        encoding: 'utf8', timeout: 60_000, maxBuffer: 5 * 1024 * 1024,
      });
      expect(child.status, child.stderr || child.error?.message).toBe(0);
      const outputs = JSON.parse(child.stdout);
      expect(outputs[0]?.failure, `${JSON.stringify(outputs, null, 2)}\n${child.stderr}`).toBeUndefined();
      expect(outputs[1]?.failure, `${JSON.stringify(outputs, null, 2)}\n${child.stderr}`).toBeUndefined();
      for (const output of outputs.slice(0, 2)) {
        expect(output.result.outcome).toBe('completed');
        expect(output.result.reply).toContain('安全重试');
        expect(output.compactionCalls).toBeGreaterThan(0);
        expect(output.extractionInputs).toContain('2600元');
        expect(output.extractionInputs).toContain('第二人的五次出勤');
        expect(output.extractionInputs).toContain('排除同音写法甲和乙');
        expect(output.extractionInputs).toContain('助手猜测的姓名映射未确认');
        const reservations = output.budgetFrames.filter((frame: any) => frame.type === 'budget_reserve');
        const settlements = output.budgetFrames.filter((frame: any) => frame.type === 'budget_settle');
        expect(reservations.length).toBeGreaterThan(1);
        expect(settlements).toHaveLength(reservations.length);
      }
      expect(outputs[0]!.mainCalls).toBe(1);
      expect(outputs[0]!.budgetFrames.filter((frame: any) => frame.type === 'budget_settle')
        .every((frame: any) => frame.usage?.promptTokens === 60 && frame.usage?.completionTokens === 20)).toBe(true);
      expect(outputs[1]!.mainCalls).toBe(2);
      expect(outputs[1]!.compactionCalls).toBe(1);
      expect(outputs[2]!.failure?.code).toBe('DSH_BUDGET_INPUT_TOO_LARGE');
      expect(outputs[2]!.requestPurposes.filter((purpose: string) => purpose === 'compaction')).toHaveLength(1);
      expect(outputs[1]!.budgetFrames.filter((frame: any) => frame.type === 'budget_settle')
        .some((frame: any) => frame.usage === null)).toBe(true);
    } finally {
      await rm(sessionRoot, { recursive: true, force: true });
      await rm(providerErrorSessionRoot, { recursive: true, force: true });
      await rm(expandingSessionRoot, { recursive: true, force: true });
    }
  });
});
