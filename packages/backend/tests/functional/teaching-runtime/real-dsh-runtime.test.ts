import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRealDshTeachingRuntime, DSH_PINNED_COMMIT, safeToolDefinitions } from '../../../src/app/teaching-runtime/real-dsh-runtime.js';
import type { DshBudgetService } from '../../../src/app/teaching-runtime/dsh-budget-bridge.js';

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
  child.stdin.on('data', value => writes.push(JSON.parse(String(value).trim())));
  vi.mocked(spawn).mockReturnValue(child as unknown as ChildProcessWithoutNullStreams);
  const reserve = vi.fn(async () => ({}));
  const settle = vi.fn(async () => ({ state: 'reported' }));
  const budget = { policy: async () => ({ model: 'synthetic', version: 1, maxInputTokens: 100, maxOutputTokens: 50 }), reserve, settle } as unknown as DshBudgetService;
  const onUsage = vi.fn(async () => {});
  const input = { teacherId: 'teacher', taskId: 'task', executionId: 'execution', message: '查询学生',
    sessionRef: null, contextEpoch: 0, checkpoint: null, history: [], tools: { definitions: [], execute: vi.fn() }, signal: new AbortController().signal };
  const driver = createRealDshTeachingRuntime({ runtimeRoot: root, hostScript: join(root, 'host.ts'), sessionRoot: join(root, 'sessions'),
    gitHeadReader: () => DSH_PINNED_COMMIT, model: 'synthetic', budget, onUsage, timeoutMs });
  const send = (type: string, usage?: unknown) => child.stdout.write(`${JSON.stringify({ type, sessionId: writes[0].sessionId,
    executionId: 'execution', callId: 1, ...(type === 'budget_settle' ? { usage } : {}) })}\n`);
  return { child, writes, reserve, settle, onUsage, input, driver, send };
}

describe('DSH failure usage follows durable budget state', () => {
  it('does not invent usage for local oversized input or synchronous spawn failure', async () => {
    const f = await usageFixture();
    expect(await f.driver.run({ ...f.input, message: '字'.repeat(360000) })).toMatchObject({ ok: false, error: { field: 'DSH_BUDGET_INPUT_TOO_LARGE' } });
    expect(spawn).not.toHaveBeenCalled(); expect(f.onUsage).not.toHaveBeenCalled();
    vi.mocked(spawn).mockImplementationOnce(() => { throw new Error('synthetic spawn failure'); });
    expect(await f.driver.run(f.input)).toMatchObject({ ok: false, error: { field: 'DSH_HOST_UNAVAILABLE' } });
    expect(f.reserve).not.toHaveBeenCalled(); expect(f.onUsage).not.toHaveBeenCalled();
  });
  it('does not invent usage for asynchronous spawn failure or rejected reserve', async () => {
    const f = await usageFixture(); const running = f.driver.run(f.input);
    await vi.waitFor(() => expect(f.writes).toHaveLength(1)); f.child.emit('error', new Error('synthetic start failure'));
    expect(await running).toMatchObject({ ok: false }); expect(f.onUsage).not.toHaveBeenCalled();
    const g = await usageFixture(); g.reserve.mockRejectedValueOnce(new Error('quota denied'));
    const rejected = g.driver.run(g.input); await vi.waitFor(() => expect(g.writes).toHaveLength(1)); g.send('budget_reserve');
    expect(await rejected).toMatchObject({ ok: false, error: { field: 'DSH_BUDGET_UNAVAILABLE' } });
    expect(g.onUsage).not.toHaveBeenCalled();
  });
  it('records unknown after a committed reserve loses its host without settlement', async () => {
    const f = await usageFixture(); const running = f.driver.run(f.input);
    await vi.waitFor(() => expect(f.writes).toHaveLength(1)); f.send('budget_reserve');
    await vi.waitFor(() => expect(f.writes).toHaveLength(2)); f.child.emit('close', 1);
    expect(await running).toMatchObject({ ok: false });
    expect(f.onUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: 'outcome_unknown',
      cost: expect.objectContaining({ modelCalls: null, inputTokens: null, usageStatus: 'unknown' }) }));
  });
  it('records exact overrun usage even though the host is stopped', async () => {
    const f = await usageFixture(); f.settle.mockResolvedValueOnce({ state: 'overrun' });
    const running = f.driver.run(f.input); await vi.waitFor(() => expect(f.writes).toHaveLength(1));
    f.send('budget_reserve'); await vi.waitFor(() => expect(f.writes).toHaveLength(2));
    f.send('budget_settle', { promptTokens: 101, completionTokens: 2 });
    expect(await running).toMatchObject({ ok: false });
    expect(f.onUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: 'failed',
      cost: expect.objectContaining({ modelCalls: 1, inputTokens: 101, outputTokens: 2, usageStatus: 'reported' }) }));
  });
  it.each(['committed', 'rejected'])('drains an asynchronous reserve at timeout: %s', async outcome => {
    const f = await usageFixture(500); vi.useFakeTimers();
    let commit!: () => void; let reject!: () => void;
    f.reserve.mockImplementationOnce(() => new Promise((resolve, rejectPromise) => { commit = () => resolve({}); reject = () => rejectPromise(new Error('quota denied')); }));
    const running = f.driver.run(f.input); await vi.waitFor(() => expect(f.writes).toHaveLength(1));
    f.send('budget_reserve'); await vi.waitFor(() => expect(f.reserve).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(500); expect(f.child.kill).toHaveBeenCalled(); expect(f.onUsage).not.toHaveBeenCalled();
    if (outcome === 'committed') commit(); else reject();
    expect(await running).toMatchObject({ ok: false }); expect(f.writes).toHaveLength(1);
    if (outcome === 'committed') expect(f.onUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cost: expect.objectContaining({ modelCalls: null, usageStatus: 'unknown' }) }));
    else expect(f.onUsage).not.toHaveBeenCalled();
  });
  it('drains precise settlement after timeout without manufacturing unknown usage', async () => {
    const f = await usageFixture(500); vi.useFakeTimers(); let commit!: () => void;
    f.settle.mockImplementationOnce(() => new Promise(resolve => { commit = () => resolve({ state: 'reported' }); }));
    const running = f.driver.run(f.input); await vi.waitFor(() => expect(f.writes).toHaveLength(1));
    f.send('budget_reserve'); await vi.waitFor(() => expect(f.writes).toHaveLength(2));
    f.send('budget_settle', { promptTokens: 10, completionTokens: 2 }); await vi.waitFor(() => expect(f.settle).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(500); commit(); expect(await running).toMatchObject({ ok: false });
    expect(f.writes).toHaveLength(2);
    expect(f.onUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cost: expect.objectContaining({ inputTokens: 10, outputTokens: 2, usageStatus: 'reported' }) }));
  });
  it('keeps committed usage when a final host result is malformed', async () => {
    const f = await usageFixture(); const running = f.driver.run(f.input);
    await vi.waitFor(() => expect(f.writes).toHaveLength(1)); f.send('budget_reserve');
    await vi.waitFor(() => expect(f.writes).toHaveLength(2)); f.send('budget_settle', { promptTokens: 8, completionTokens: 3 });
    await vi.waitFor(() => expect(f.writes).toHaveLength(3));
    f.child.stdout.write(`${JSON.stringify({ ok: true, result: { sessionId: 'wrong-session', lastEventSeq: 1, toolCalls: 0 } })}\n`);
    f.child.emit('close', 0);
    expect(await running).toMatchObject({ ok: false, error: { field: 'DSH_RESULT_INVALID' } });
    expect(f.onUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cost: expect.objectContaining({ inputTokens: 8, outputTokens: 3, usageStatus: 'reported' }) }));
  });
  it('timeout drains budget IO without waiting for a stuck unrelated tool', async () => {
    const f = await usageFixture(500); vi.useFakeTimers();
    const execute = vi.fn(() => new Promise<never>(() => {}));
    const running = f.driver.run({ ...f.input, tools: { definitions: [{ name: 'students.list', description: '查询', sideEffect: 'read', parameters: {} }], execute } });
    await vi.waitFor(() => expect(f.writes).toHaveLength(1)); f.send('budget_reserve');
    await vi.waitFor(() => expect(f.writes).toHaveLength(2));
    f.child.stdout.write(`${JSON.stringify({ type: 'tool_call', sessionId: f.writes[0].sessionId, executionId: 'execution', callId: 1, name: 'students.list', args: {} })}\n`);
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
      .toEqual(['students.list', 'lessons.backfillMemberZero.prepare']);
  });
  it('keeps communication history queryable without exposing a write proposal for read requests', () => {
    const definitions = [
      { name: 'communications.list', sideEffect: 'read' as const, description: '查询家长沟通记录', parameters: {} },
      { name: 'communications.create.prepare', sideEffect: 'create' as const, description: '记录沟通', parameters: {} },
    ];
    const tools = { definitions, execute: async () => ({ ok: true as const, value: null }) };
    for (const message of ['查一下家长沟通记录', '看看家长沟通记录', '查询家长沟通记录']) {
      const names = safeToolDefinitions({ tools, history: [], message }).map(tool => tool.name);
      expect(names).toContain('communications.list');
      expect(names).not.toContain('communications.create.prepare');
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
