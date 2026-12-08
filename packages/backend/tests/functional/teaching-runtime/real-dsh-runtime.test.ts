import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRealDshTeachingRuntime, DSH_PINNED_COMMIT, safeToolDefinitions } from '../../../src/app/teaching-runtime/real-dsh-runtime.js';
import type { DshBudgetService } from '../../../src/app/teaching-runtime/dsh-budget-bridge.js';
import { AiBudgetError } from '../../../src/features/provider-usage/ai-budget-policy.js';
import type { DshHostRunRequest } from '../../../src/app/teaching-runtime/dsh-adapter-contract.js';
import { DSH_HOST_FRAME_MAX_BYTES, DSH_HOST_REQUEST_CHUNK_BYTES } from '../../../src/app/teaching-runtime/dsh-adapter-contract.js';

vi.mock('node:child_process', async importOriginal => ({ ...await importOriginal<typeof import('node:child_process')>(), spawn: vi.fn() }));
const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers(); vi.mocked(spawn).mockReset();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function usageFixture(timeoutMs = 5000) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-usage-boundary-')); roots.push(root);
  await mkdir(join(root, 'packages/core/agent-loop/src'), { recursive: true });
  await mkdir(join(root, 'node_modules/tsx'), { recursive: true });
  await writeFile(join(root, 'packages/core/agent-loop/src/index.ts'), '');
  await writeFile(join(root, 'node_modules/tsx/package.json'), '{}');
  await writeFile(join(root, 'host.ts'), '');
  vi.stubEnv('DEEPSEEK_API_KEY', 'synthetic-no-provider');
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    kill: vi.fn(() => { queueMicrotask(() => child.emit('close', null)); return true; }) });
  const writes: Array<Record<string, unknown>> = [];
  const requestFrames: Array<Record<string, unknown>> = [];
  let request: DshHostRunRequest | undefined;
  let pendingLine = '';
  child.stdin.on('data', value => {
    pendingLine += String(value);
    let newline = pendingLine.indexOf('\n');
    while (newline >= 0) {
      const line = pendingLine.slice(0, newline);
      pendingLine = pendingLine.slice(newline + 1);
      if (line.trim()) {
        const frame = JSON.parse(line) as Record<string, unknown>;
        if (['request_start', 'request_chunk', 'request_end'].includes(String(frame.type))) {
          requestFrames.push(frame);
          if (frame.type === 'request_end') {
            const body = Buffer.concat(requestFrames.filter(item => item.type === 'request_chunk')
              .map(item => Buffer.from(String(item.data), 'base64')));
            request = JSON.parse(body.toString('utf8')) as DshHostRunRequest;
          }
        } else writes.push(frame);
      }
      newline = pendingLine.indexOf('\n');
    }
  });
  vi.mocked(spawn).mockReturnValue(child as unknown as ChildProcessWithoutNullStreams);
  const reserve = vi.fn(async () => ({}));
  const settle = vi.fn(async () => ({ state: 'reported' }));
  const budget = { policy: async () => ({ model: 'synthetic', version: 1, maxInputTokens: 100, maxOutputTokens: 50 }), reserve, settle } as unknown as DshBudgetService;
  const onUsage = vi.fn(async () => {});
  const controller = new AbortController();
  const input = { teacherId: 'teacher', taskId: 'task', executionId: 'execution', message: '查询学生',
    sessionRef: null, contextEpoch: 0, checkpoint: null, history: [], tools: { definitions: [], execute: vi.fn() }, signal: controller.signal };
  const driver = createRealDshTeachingRuntime({ runtimeRoot: root, hostScript: join(root, 'host.ts'), sessionRoot: join(root, 'sessions'),
    gitHeadReader: () => DSH_PINNED_COMMIT, model: 'synthetic', budget, onUsage, timeoutMs });
  const send = (type: string, usage?: unknown, callId = 1) => child.stdout.write(`${JSON.stringify({ type, sessionId: request?.sessionId,
    executionId: request?.executionId, callId, ...(type === 'budget_settle' ? { usage } : {}) })}\n`);
  const requestSent = () => vi.waitFor(() => expect(requestFrames.some(frame => frame.type === 'request_end')).toBe(true));
  const budgetAcknowledged = (count: number) => vi.waitFor(() => expect(writes.filter(frame => frame.type === 'budget_result')).toHaveLength(count));
  return { child, writes, requestFrames, get request() { return request; }, reserve, settle, onUsage, input, controller, driver, send, requestSent, budgetAcknowledged };
}

describe('DSH failure usage follows durable budget state', () => {
  it('chunks a >1MiB request without loss and distinguishes a host model-input budget rejection', async () => {
    const f = await usageFixture();
    const running = f.driver.run({ ...f.input, message: '字'.repeat(360000) });
    await f.requestSent();
    const chunks = f.requestFrames.filter(frame => frame.type === 'request_chunk');
    const requestBody = Buffer.concat(chunks.map(frame => Buffer.from(String(frame.data), 'base64')));
    expect(requestBody.byteLength).toBeGreaterThan(1024 * 1024);
    expect(f.request?.message).toBe('字'.repeat(360000));
    const digest = createHash('sha256').update(requestBody).digest('hex');
    expect(f.requestFrames[0]).toMatchObject({ type: 'request_start', protocolVersion: 2,
      totalBytes: requestBody.byteLength, chunkCount: chunks.length, sha256: digest });
    expect(f.requestFrames.at(-1)).toMatchObject({ type: 'request_end', totalBytes: requestBody.byteLength,
      chunkCount: chunks.length, sha256: digest });
    expect(chunks.map(frame => frame.sequence)).toEqual(chunks.map((_, index) => index));
    expect(chunks.every(frame => Buffer.byteLength(JSON.stringify(frame)) < DSH_HOST_FRAME_MAX_BYTES
      && Buffer.from(String(frame.data), 'base64').byteLength <= DSH_HOST_REQUEST_CHUNK_BYTES)).toBe(true);
    f.send('budget_reserve'); await f.budgetAcknowledged(1);
    f.send('budget_settle', null); await f.budgetAcknowledged(2);
    f.child.stdout.write(`${JSON.stringify({ ok: false, error: 'DSH_BUDGET_INPUT_TOO_LARGE', mainRequestAttempted: false })}\n`);
    f.child.emit('close', 1);
    const result = await running;
    expect(result).toMatchObject({ ok: false, error: { field: 'DSH_BUDGET_INPUT_TOO_LARGE', message: expect.stringContaining('平台未能在当前预算内安全整理全部上下文；主请求未提交，原文未截断') } });
    if (!result.ok) {
      expect(result.error.message).toContain('缺失回执的用量记为未知');
      expect(result.error.message).not.toContain('上下文整理后仍超过');
    }
    if (!result.ok) expect(result.error.message).not.toMatch(/缩短|缩小|拆分/);
    expect(f.onUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: 'outcome_unknown',
      cost: expect.objectContaining({ modelCalls: null, inputTokens: null, usageStatus: 'unknown' }) }));
  });

  it('reports an attempted provider request honestly and preserves unknown usage after an empty receipt', async () => {
    const f = await usageFixture(); const running = f.driver.run(f.input);
    await f.requestSent();
    f.send('budget_reserve'); await f.budgetAcknowledged(1);
    f.send('budget_settle', null); await f.budgetAcknowledged(2);
    f.child.stdout.write(`${JSON.stringify({ ok: false, error: 'DSH_BUDGET_INPUT_TOO_LARGE', mainRequestAttempted: true })}\n`);
    f.child.emit('close', 1);
    const result = await running;
    expect(result).toMatchObject({ ok: false, error: { field: 'DSH_BUDGET_INPUT_TOO_LARGE', message: expect.stringContaining('主请求已提交') } });
    if (!result.ok) expect(result.error.message).not.toContain('收到服务端输入范围错误');
    expect(f.onUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: 'outcome_unknown',
      cost: expect.objectContaining({ modelCalls: null, inputTokens: null, usageStatus: 'unknown' }) }));
  });

  it('sends a large tool reply through ordered multipart frames before accepting the host result', async () => {
    const f = await usageFixture();
    const value = { note: '课程资料🌤️'.repeat(10_000) };
    const execute = vi.fn(async () => ({ ok: true as const, value }));
    const definitions = [{ name: 'teacher.preferences.get', description: '读取教学偏好',
      parameters: { type: 'object', properties: {}, additionalProperties: false }, sideEffect: 'read' as const }];
    const running = f.driver.run({ ...f.input, message: '查询我的教学偏好', tools: { definitions, execute } });
    await f.requestSent();
    f.child.stdout.write(`${JSON.stringify({ type: 'tool_call', sessionId: f.request?.sessionId,
      executionId: f.request?.executionId, callId: 1, name: 'teacher_preferences_get', args: {} })}\n`);
    await vi.waitFor(() => expect(f.writes.some(frame => frame.type === 'tool_result_end')).toBe(true));

    const frames = f.writes.filter(frame => String(frame.type).startsWith('tool_result_') || frame.type === 'tool_result');
    const start = frames[0]!;
    expect(start).toMatchObject({ type: 'tool_result_start', sessionId: f.request?.sessionId,
      executionId: f.request?.executionId, callId: 1 });
    const chunks = frames.filter(frame => frame.type === 'tool_result_chunk');
    expect(chunks.map(frame => frame.sequence)).toEqual(chunks.map((_, index) => index));
    expect(frames.every(frame => Buffer.byteLength(JSON.stringify(frame)) < DSH_HOST_FRAME_MAX_BYTES)).toBe(true);
    const payload = Buffer.concat(chunks.map(frame => Buffer.from(String(frame.data), 'base64')));
    expect(payload.toString('utf8')).toBe(JSON.stringify({ type: 'tool_result', sessionId: f.request?.sessionId,
      executionId: f.request?.executionId, callId: 1, result: { ok: true, value } }));
    expect(start.sha256).toBe(createHash('sha256').update(payload).digest('hex'));
    expect(frames.at(-1)).toMatchObject({ type: 'tool_result_end', totalBytes: payload.byteLength, sha256: start.sha256 });

    f.child.stdout.write(`${JSON.stringify({ ok: true, result: { sessionId: f.request?.sessionId, lastEventSeq: 0,
      outcome: 'completed', reply: '已读取', replayed: false, modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 1 } })}\n`);
    f.child.emit('close', 0);
    expect(await running).toMatchObject({ ok: true, value: { reply: '已读取', cost: { toolCalls: 1 } } });
  });

  it('does not guess whether the provider was reached when a legacy typed error lacks the attempt field', async () => {
    const f = await usageFixture(); const running = f.driver.run(f.input);
    await f.requestSent();
    f.child.stdout.write(`${JSON.stringify({ ok: false, error: 'DSH_BUDGET_INPUT_TOO_LARGE' })}\n`);
    f.child.emit('close', 1);
    const result = await running;
    expect(result).toMatchObject({ ok: false, error: { field: 'DSH_BUDGET_INPUT_TOO_LARGE', message: expect.stringContaining('无法确认主请求是否提交') } });
  });

  it('does not invent usage for a synchronous spawn failure', async () => {
    const f = await usageFixture();
    vi.mocked(spawn).mockImplementationOnce(() => { throw new Error('synthetic spawn failure'); });
    expect(await f.driver.run(f.input)).toMatchObject({ ok: false, error: { field: 'DSH_HOST_UNAVAILABLE' } });
    expect(f.reserve).not.toHaveBeenCalled(); expect(f.onUsage).not.toHaveBeenCalled();
  });
  it('cancels a request while a large frame is waiting for stdin backpressure to clear', async () => {
    const f = await usageFixture();
    const inputStream = f.child.stdin as unknown as { write: (...args: any[]) => boolean };
    const originalWrite = inputStream.write.bind(f.child.stdin);
    inputStream.write = (chunk: string | Uint8Array, ...args: any[]) => String(chunk).includes('"type":"request_chunk"')
      ? false : originalWrite(chunk, ...args);
    const running = f.driver.run({ ...f.input, message: '字'.repeat(360000) });
    await vi.waitFor(() => expect(f.requestFrames.some(frame => frame.type === 'request_start')).toBe(true));
    f.controller.abort(new Error('synthetic cancellation'));
    await expect(running).resolves.toMatchObject({ ok: false, error: { field: 'DSH_CANCELLED' } });
    expect(f.requestFrames.some(frame => frame.type === 'request_end')).toBe(false);
    expect(f.child.kill).toHaveBeenCalled();
    expect(f.reserve).not.toHaveBeenCalled();
  });
  it('does not invent usage for asynchronous spawn failure or rejected reserve', async () => {
    const f = await usageFixture(); const running = f.driver.run(f.input);
    await f.requestSent(); f.child.emit('error', new Error('synthetic start failure'));
    expect(await running).toMatchObject({ ok: false }); expect(f.onUsage).not.toHaveBeenCalled();
    const g = await usageFixture(); g.reserve.mockRejectedValueOnce(new Error('quota denied'));
    const rejected = g.driver.run(g.input); await g.requestSent(); g.send('budget_reserve');
    expect(await rejected).toMatchObject({ ok: false, error: { field: 'DSH_BUDGET_UNAVAILABLE' } });
    expect(g.onUsage).not.toHaveBeenCalled();
  });
  it('stops the host without acknowledging an exhausted execution and preserves settled usage', async () => {
    const f = await usageFixture();
    const running = f.driver.run(f.input);
    await f.requestSent();
    f.send('budget_reserve'); await f.budgetAcknowledged(1);
    f.send('budget_settle', { promptTokens: 10, completionTokens: 2 }); await f.budgetAcknowledged(2);
    f.reserve.mockRejectedValueOnce(new AiBudgetError('execution_limit', '本次执行已达到模型调用上限'));
    f.send('budget_reserve', undefined, 2);
    await expect(running).resolves.toMatchObject({ ok: false, error: { field: 'DSH_EXECUTION_LIMIT', retryable: false } });
    expect(f.writes.filter(frame => frame.type === 'budget_result')).toHaveLength(2);
    expect(f.child.kill).toHaveBeenCalled();
    expect(f.onUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: 'failed',
      cost: expect.objectContaining({ modelCalls: 1, inputTokens: 10, outputTokens: 2, usageStatus: 'reported' }) }));
  });
  it('records unknown after a committed reserve loses its host without settlement', async () => {
    const f = await usageFixture(); const running = f.driver.run(f.input);
    await f.requestSent(); f.send('budget_reserve');
    await f.budgetAcknowledged(1); f.child.emit('close', 1);
    expect(await running).toMatchObject({ ok: false });
    expect(f.onUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: 'outcome_unknown',
      cost: expect.objectContaining({ modelCalls: null, inputTokens: null, usageStatus: 'unknown' }) }));
  });
  it('records exact overrun usage even though the host is stopped', async () => {
    const f = await usageFixture(); f.settle.mockResolvedValueOnce({ state: 'overrun' });
    const running = f.driver.run(f.input); await f.requestSent();
    f.send('budget_reserve'); await f.budgetAcknowledged(1);
    f.send('budget_settle', { promptTokens: 101, completionTokens: 2 });
    expect(await running).toMatchObject({ ok: false });
    expect(f.onUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: 'failed',
      cost: expect.objectContaining({ modelCalls: 1, inputTokens: 101, outputTokens: 2, usageStatus: 'reported' }) }));
  });
  it.each(['committed', 'rejected'])('drains an asynchronous reserve at timeout: %s', async outcome => {
    const f = await usageFixture(500); vi.useFakeTimers();
    let commit!: () => void; let reject!: () => void;
    f.reserve.mockImplementationOnce(() => new Promise((resolve, rejectPromise) => { commit = () => resolve({}); reject = () => rejectPromise(new Error('quota denied')); }));
    const running = f.driver.run(f.input); await f.requestSent();
    f.send('budget_reserve'); await vi.waitFor(() => expect(f.reserve).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(500); expect(f.child.kill).toHaveBeenCalled(); expect(f.onUsage).not.toHaveBeenCalled();
    if (outcome === 'committed') commit(); else reject();
    expect(await running).toMatchObject({ ok: false }); expect(f.writes.filter(frame => frame.type === 'budget_result')).toHaveLength(0);
    if (outcome === 'committed') expect(f.onUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cost: expect.objectContaining({ modelCalls: null, usageStatus: 'unknown' }) }));
    else expect(f.onUsage).not.toHaveBeenCalled();
  });
  it('drains precise settlement after timeout without manufacturing unknown usage', async () => {
    const f = await usageFixture(500); vi.useFakeTimers(); let commit!: () => void;
    f.settle.mockImplementationOnce(() => new Promise(resolve => { commit = () => resolve({ state: 'reported' }); }));
    const running = f.driver.run(f.input); await f.requestSent();
    f.send('budget_reserve'); await f.budgetAcknowledged(1);
    f.send('budget_settle', { promptTokens: 10, completionTokens: 2 }); await vi.waitFor(() => expect(f.settle).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(500); commit(); expect(await running).toMatchObject({ ok: false });
    // finish() is already draining this durable settlement, so the killed host
    // must not receive a late acknowledgement.
    expect(f.writes.filter(frame => frame.type === 'budget_result')).toHaveLength(1);
    expect(f.onUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cost: expect.objectContaining({ inputTokens: 10, outputTokens: 2, usageStatus: 'reported' }) }));
  });
  it('keeps committed usage when a final host result is malformed', async () => {
    const f = await usageFixture(); const running = f.driver.run(f.input);
    await f.requestSent(); f.send('budget_reserve');
    await f.budgetAcknowledged(1); f.send('budget_settle', { promptTokens: 8, completionTokens: 3 });
    await f.budgetAcknowledged(2);
    f.child.stdout.write(`${JSON.stringify({ ok: true, result: { sessionId: 'wrong-session', lastEventSeq: 1, toolCalls: 0 } })}\n`);
    f.child.emit('close', 0);
    expect(await running).toMatchObject({ ok: false, error: { field: 'DSH_RESULT_INVALID' } });
    expect(f.onUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cost: expect.objectContaining({ inputTokens: 8, outputTokens: 3, usageStatus: 'reported' }) }));
  });
  it('includes every precisely settled host call in successful usage, including summary calls', async () => {
    const f = await usageFixture();
    const running = f.driver.run(f.input);
    await f.requestSent();
    f.send('budget_reserve', undefined, 1); await f.budgetAcknowledged(1);
    f.send('budget_settle', { promptTokens: 8, completionTokens: 3 }, 1); await f.budgetAcknowledged(2);
    f.send('budget_reserve', undefined, 2); await f.budgetAcknowledged(3);
    f.send('budget_settle', { promptTokens: 11, completionTokens: 4 }, 2); await f.budgetAcknowledged(4);
    f.child.stdout.write(`${JSON.stringify({ ok: true, result: { sessionId: f.request?.sessionId, lastEventSeq: 1,
      outcome: 'completed', reply: '完成', replayed: false, modelCalls: 1, inputTokens: 8, outputTokens: 3, toolCalls: 0 } })}\n`);
    f.child.emit('close', 0);
    await expect(running).resolves.toMatchObject({ ok: true, value: { cost: {
      modelCalls: 2, inputTokens: 19, outputTokens: 7, usageStatus: 'reported',
    } } });
    expect(f.onUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cost: expect.objectContaining({
      modelCalls: 2, inputTokens: 19, outputTokens: 7, usageStatus: 'reported',
    }) }));
  });
  it('timeout drains budget IO without waiting for a stuck unrelated tool', async () => {
    const f = await usageFixture(500); vi.useFakeTimers();
    const execute = vi.fn(() => new Promise<never>(() => {}));
    const running = f.driver.run({ ...f.input, tools: { definitions: [{ name: 'students.list', description: '查询', sideEffect: 'read', parameters: {} }], execute } });
    await f.requestSent(); f.send('budget_reserve');
    await f.budgetAcknowledged(1);
    f.child.stdout.write(`${JSON.stringify({ type: 'tool_call', sessionId: f.request?.sessionId, executionId: 'execution', callId: 1, name: 'students.list', args: {} })}\n`);
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1)); await vi.advanceTimersByTimeAsync(500);
    expect(await running).toMatchObject({ ok: false });
    expect(f.onUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cost: expect.objectContaining({ modelCalls: null, usageStatus: 'unknown' }) }));
  });
});

afterEach(() => vi.unstubAllEnvs());

describe('real DSH teaching runtime configuration gate', () => {
  it('hands the reported follow-up the group proposal instead of a read-only tool list', () => {
    const definitions = [
      { name: 'students.list', sideEffect: 'read' as const, description: '学生', parameters: {} },
      { name: 'students.create.prepare', sideEffect: 'create' as const, description: '建档', parameters: { type: 'object', properties: {} } },
      { name: 'lessons.backfillMemberZero.prepare', sideEffect: 'create' as const, description: '小班补录', parameters: { type: 'object', properties: {} } },
    ];
    const tools = { definitions, execute: async () => ({ ok: true as const, value: null }) };
    const history = [
      { role: 'user' as const, content: '还有个学生周璐冰，高一，加入朱翔的三次历史小班，只记出勤不扣课' },
      { role: 'assistant' as const, content: '目前没有建档和补录工具。' },
      { role: 'user' as const, content: '9月第一周、第二周、第四周周六上午10点到12点' },
    ];
    const message = '这节课的原定日期是每周六的上午十点到12点，周璐冰同学他9月的第一周就已经来了，朱翔是第二周才来的，你直接加学生、加课、补录';
    expect(safeToolDefinitions({ tools, history, message }).map(tool => tool.name))
      .toEqual(['students.list', 'students.create.prepare', 'lessons.backfillMemberZero.prepare']);
  });
  it('keeps query and draft capabilities stable without interpreting the user sentence', () => {
    const definitions = [
      { name: 'communications.list', sideEffect: 'read' as const, description: '查询家长沟通记录', parameters: {} },
      { name: 'communications.create.prepare', sideEffect: 'create' as const, description: '记录沟通', parameters: {} },
    ];
    const tools = { definitions, execute: async () => ({ ok: true as const, value: null }) };
    for (const message of ['查一下家长沟通记录', '看看家长沟通记录', '查询家长沟通记录']) {
      const names = safeToolDefinitions({ tools, history: [], message }).map(tool => tool.name);
      expect(names).toContain('communications.list');
      expect(names).toContain('communications.create.prepare');
    }
    const writeNames = safeToolDefinitions({ tools, history: [], message: '记录昨晚和家长电话沟通的情况' })
      .map(tool => tool.name);
    expect(writeNames).toContain('communications.create.prepare');
  });
  it('stays unavailable when the fixed source tree or credential is absent', () => {
    vi.stubEnv('DEEPSEEK_API_KEY', '');
    const driver = createRealDshTeachingRuntime({ runtimeRoot: '/tmp/missing-dsh-runtime', apiKeyFile: '/tmp/missing-deepseek.env' });
    expect(driver.availability).toBe('unavailable');
  });

  it('reports ready only when the DSH AgentLoop source, host bridge, and key file exist', async () => {
    vi.stubEnv('DEEPSEEK_API_KEY', '');
    const root = await mkdtemp(join(tmpdir(), 'teacher-platform-dsh-'));
    const keyFile = join(root, 'deepseek.env');
    const hostScript = join(root, 'host.ts');
    const sessionRoot = join(root, 'sessions');
    try {
      await mkdir(join(root, 'packages/core/agent-loop/src'), { recursive: true });
      await mkdir(join(root, 'node_modules/tsx'), { recursive: true });
      await writeFile(join(root, 'packages/core/agent-loop/src/index.ts'), 'export default {}\n');
      await writeFile(join(root, 'node_modules/tsx/package.json'), '{"name":"tsx"}\n');
      await writeFile(hostScript, '');
      await writeFile(keyFile, 'DEEPSEEK_API_KEY=sk-test-value\n');
      const options = { runtimeRoot: root, apiKeyFile: keyFile, hostScript, sessionRoot };
      const driver = createRealDshTeachingRuntime({ ...options, gitHeadReader: () => DSH_PINNED_COMMIT });
      expect(driver.availability).toBe('ready');
      expect(driver.runtimeVersion).toBe('dsh-v1');
      const input = { teacherId: 'synthetic-teacher', taskId: 'synthetic-task', executionId: 'synthetic-execution',
        message: '查询学生', sessionRef: null, contextEpoch: 0, checkpoint: null, history: [],
        tools: { definitions: [], execute: vi.fn() }, signal: new AbortController().signal };
      expect(await driver.run(input)).toMatchObject({ ok: false, error: { field: 'DSH_BUDGET_UNCONFIGURED', message: '教学 AI 额度尚未配置，已保存资料仍可使用' } });
      const mismatched = createRealDshTeachingRuntime({ ...options, gitHeadReader: () => DSH_PINNED_COMMIT,
        budget: { policy: async () => ({ model: 'different-model' }) } as never });
      expect(await mismatched.run(input)).toMatchObject({ ok: false, error: { field: 'DSH_BUDGET_CHANGED' } });
      expect(createRealDshTeachingRuntime({ ...options, gitHeadReader: () => 'changed-commit' }).availability).toBe('unavailable');
      expect(createRealDshTeachingRuntime({ ...options, gitHeadReader: () => { throw new Error('no git'); } }).availability).toBe('unavailable');
      // The default reader actually invokes Git; a source-shaped directory
      // without repository metadata cannot pretend to be the pinned checkout.
      expect(createRealDshTeachingRuntime(options).availability).toBe('unavailable');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
