import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeToolDefinitions } from '../../../src/app/teaching-runtime/real-dsh-runtime.js';
import { createTeachingRegistry } from '../../../src/app/teaching-runtime/create-teaching-registry.js';
import { registerTeachingProposals } from '../../../src/app/teaching-runtime/teaching-proposals.js';
import { deferredDefinition } from '../../../src/app/teaching-runtime/deferred-intent-format.js';
import { isTeachingProposal } from '../../../src/app/teaching-runtime/teaching-capabilities.js';
import { createTeachingQueryTools } from '../../../src/app/teaching-runtime/teaching-query-tools.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';
import { createFieldCipher } from '../../../src/shared/field-encryption/index.js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DSH_PINNED_COMMIT, type DshHostRunRequest } from '../../../src/app/teaching-runtime/dsh-adapter-contract.js';

const DSH_ROOT = resolve(process.env.DSH_RUNTIME_ROOT ?? 'D:/xiaosi/teacher-platform-dsh-runtime');
const FORMAL_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
const FAKE_MODEL = 'scripted-test-only';
const FACTS = [
  '2600元',
  '260元/节',
  '9月20日缴费',
  '已上五次',
  '9月第二个和第四个周六',
  '10月1日、3日、5日10:00–12:00',
  '排除两名学生',
  '同音姓名对应未确认',
];
const FACT_LINE = `高一物理：${FACTS.join('；')}。`;
const FINAL_REPLY = '已根据来源整理完成。';
const liveTempRoots: string[] = [];

type CapturedBudgetCall = {
  type: 'budget_reserve' | 'budget_settle';
  callId: number;
  usage?: { promptTokens: number; completionTokens: number } | null;
};
type CapturedMeasurement = { purpose?: string; upperBound: number; fits: boolean };

async function newSessionRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'teacher-platform-dsh-budget-'));
  await mkdir(root, { recursive: true });
  liveTempRoots.push(root);
  return root;
}

function requestFor(sessionRoot: string, patch: Partial<DshHostRunRequest> = {}): DshHostRunRequest {
  const model = patch.model ?? FAKE_MODEL;
  const budget = patch.budget ?? { model, version: 1, maxInputTokens: 40_000, maxOutputTokens: 800 };
  return {
    sessionId: patch.sessionId ?? `synthetic-budget-${Math.random().toString(36).slice(2)}`,
    sessionRoot,
    executionId: patch.executionId ?? 'synthetic-budget-execution',
    resume: false,
    message: patch.message ?? '继续整理上述合成资料，保留全部明确数字和排除项。',
    model,
    history: patch.history ?? [],
    tools: patch.tools ?? [],
    budget,
  };
}

function harnessSource(): string {
  return `
    import { pathToFileURL } from 'node:url';
    import { join } from 'node:path';
    import { readFile } from 'node:fs/promises';
    const dshRoot = ${JSON.stringify(DSH_ROOT)};
    const formalRoot = ${JSON.stringify(FORMAL_ROOT)};
    const facts = ${JSON.stringify(FACTS)};
    const finalReply = ${JSON.stringify(FINAL_REPLY)};
    const requestValue = JSON.parse(await readFile(process.argv[1], 'utf8'));
    globalThis.fetch = async () => { throw new Error('NETWORK_DISABLED_IN_TEST'); };
    const host = await import(pathToFileURL(join(formalRoot, 'scripts/dsh-teaching-host.ts')).href);
    const { createHostToolBridge, parseHostRequest, runDshHost } = host;
    const request = parseHostRequest(requestValue);
    const { MockAdapter, toolCallResponse } = await import(pathToFileURL(join(dshRoot, 'packages/core/agent-loop/tests/mock-adapter.ts')).href);
    const budgetCalls = [];
    const measurements = [];
    const providerMeasurements = [];
    const serializer = await import(pathToFileURL(join(dshRoot, 'packages/llm/llm-deepseek/src/serialize.ts')).href);
    const measureWire = (options) => {
      const serialized = serializer.serializeRequest(options);
      const upperBound = Buffer.byteLength(JSON.stringify(serialized), 'utf8') + 1024
        + 64 * ((serialized.messages?.length ?? 0) + (serialized.tools?.length ?? 0));
      return { purpose: options.purpose, upperBound, fits: upperBound <= request.budget.maxInputTokens };
    };
    const sourceFacts = [];
    let adapter;
    let mainCalls = 0;
    const toolFrames = [];
    let hostBridge;
    const response = (text) => [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text },
      { type: 'block-end', index: 0, block: { type: 'text', text } },
      { type: 'usage', usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 } },
      { type: 'finish', reason: { kind: 'stop' } },
    ];
    const load = async (relativePath) => {
      if (relativePath === 'packages/llm/llm-deepseek/src/index.ts') {
        adapter = new MockAdapter(Array.from({ length: 256 }, () => (options) => {
          providerMeasurements.push(measureWire(options));
          if (options.purpose === 'compaction') {
            const source = (options.messages ?? []).flatMap(message => message.content ?? [])
              .filter(block => block.type === 'text').map(block => block.text).join('\\n');
            const recovered = facts.filter(fact => source.includes(fact));
            sourceFacts.push(recovered);
            return response(recovered.length ? recovered.join('；') : '已检查该来源片段。');
          }
          if (request.sessionId === 'synthetic-fresh-full-directory') {
            mainCalls += 1;
            if (mainCalls === 1) return toolCallResponse('memory-1', 'conversation_memory_search', {});
            if (mainCalls === 2) return toolCallResponse('prepare-1', 'students_intake_prepare', {
              students: [{ key: 'first', name: '合成学生', grade: '高三' }],
            });
          }
          return response(finalReply);
        }));
        return { inject: ['llm'], apply(ctx) { ctx.llm.registerAdapter(['deepseek-official'], adapter); } };
      }
      if (relativePath === 'packages/llm/llm-deepseek/src/serialize.ts') {
        const serializer = await import(pathToFileURL(join(dshRoot, relativePath)).href);
        return { ...serializer, serializeRequest(options) {
          const serialized = serializer.serializeRequest(options);
          const upperBound = Buffer.byteLength(JSON.stringify(serialized), 'utf8') + 1024
            + 64 * ((serialized.messages?.length ?? 0) + (serialized.tools?.length ?? 0));
          measurements.push({ purpose: options.purpose, upperBound, fits: upperBound <= request.budget.maxInputTokens });
          return serialized;
        } };
      }
      return import(pathToFileURL(join(dshRoot, relativePath)).href);
    };
    hostBridge = createHostToolBridge(request, frame => {
      if (frame.type === 'tool_call') {
        toolFrames.push(frame.name);
        queueMicrotask(() => hostBridge.receive({ type: 'tool_result', sessionId: request.sessionId,
          executionId: request.executionId, callId: frame.callId, result: { ok: true, value: frame.name === 'conversation.memory.search'
            ? { items: [{ role: 'user', content: '合成学生，高三', businessSaveVerified: false }] }
            : { status: 'pending_confirmation', saved: false } } }));
        return;
      }
      if (frame.type !== 'budget_reserve' && frame.type !== 'budget_settle') return;
      budgetCalls.push(structuredClone(frame));
      const phase = frame.type === 'budget_reserve' ? 'reserve' : 'settle';
      queueMicrotask(() => hostBridge.receive({ type: 'budget_result', phase, sessionId: request.sessionId,
        executionId: request.executionId, callId: frame.callId, ok: true }));
    });
    try {
      const result = await runDshHost(dshRoot, request, hostBridge, load);
      const calls = adapter.requests.map(options => ({ purpose: options.purpose ?? null, text: options.purpose
        ? '' : (options.messages ?? []).flatMap(message => message.content ?? [])
          .filter(block => block.type === 'text').map(block => block.text).join('\\n') }));
      process.stdout.write('__DSH_BUDGET_TEST__' + JSON.stringify({ ok: true, result, calls, sourceFacts, budgetCalls, measurements, providerMeasurements, toolFrames }) + '\\n');
    } catch (error) {
      process.stdout.write('__DSH_BUDGET_TEST__' + JSON.stringify({ ok: false,
        error: { name: error?.name, code: error?.code, message: error?.message },
        calls: adapter?.requests?.map(options => ({ purpose: options.purpose ?? null })), sourceFacts, budgetCalls, measurements }) + '\\n');
    }
  `;
}

async function runWithFakeProvider(request: DshHostRunRequest) {
  const requestPath = join(request.sessionRoot, 'synthetic-test-request.json');
  await writeFile(requestPath, JSON.stringify(request), 'utf8');
  const subprocess = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', harnessSource(), requestPath], {
    cwd: DSH_ROOT,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
    env: {
      PATH: process.env.PATH ?? '',
      SystemRoot: process.env.SystemRoot ?? '',
      WINDIR: process.env.WINDIR ?? '',
      TEMP: process.env.TEMP ?? '',
      TMP: process.env.TMP ?? '',
    },
  });
  if (subprocess.error) throw subprocess.error;
  const marker = subprocess.stdout.split(/\r?\n/).findLast(line => line.startsWith('__DSH_BUDGET_TEST__'));
  if (subprocess.status !== 0 || !marker) throw new Error(`offline DSH harness failed (exit ${subprocess.status}): ${subprocess.stderr}`);
  return JSON.parse(marker.slice('__DSH_BUDGET_TEST__'.length));
}

describe('pinned DSH input-budget recovery integration', () => {
  beforeAll(() => {
    const commit = execFileSync('git', ['-C', DSH_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    expect(commit).toBe(DSH_PINNED_COMMIT);
    vi.stubGlobal('fetch', async () => { throw new Error('NETWORK_DISABLED_IN_TEST'); });
  });

  afterEach(async () => {
    while (liveTempRoots.length) await rm(liveTempRoots.pop()!, { recursive: true, force: true });
  });

  afterAll(() => vi.unstubAllGlobals());

  it('fits the full production directory on a fresh request and lets the agent retrieve memory before preparing', async () => {
    const sessionRoot = await newSessionRoot();
    const cipher = createFieldCipher(Buffer.alloc(32, 7));
    const getClient = async (): Promise<never> => { throw new Error('NO_DATABASE_CALLS_FOR_DEFINITIONS'); };
    const registry = createTeachingRegistry(getClient, {
      memoryScope: { conversationId: 'synthetic-conversation', currentTurnId: 'synthetic-turn', currentSeq: 1, currentCreatedAtTs: new Date(), cipher },
      teacherServiceQueries: { providerUsage: { summary: async () => { throw new Error('NO_SERVICE_CALLS'); } } },
    });
    registerTeachingProposals(registry, { getClient, teacherId: 'synthetic-teacher', conversationId: 'synthetic-conversation',
      signer: createActionTokenSigner({ secret: 'synthetic-budget-test-at-least-32-characters' }), cipher, deferIntent: true });
    const queryTools = createTeachingQueryTools(registry, 'synthetic-teacher');
    const definitions = queryTools.definitions.map(definition => isTeachingProposal(definition.name) ? deferredDefinition(definition) : definition);
    const tools = safeToolDefinitions({ message: '合成请求', history: [], tools: { ...queryTools, definitions } });
    expect(tools.length).toBeGreaterThanOrEqual(53);
    const message = '给他安排周五晚上7点到9点，高三一对一，每节550元。';
    const outcome = await runWithFakeProvider(requestFor(sessionRoot, {
      sessionId: 'synthetic-fresh-full-directory', message, history: [{ role: 'user', content: message }], tools,
      budget: { model: FAKE_MODEL, version: 1, maxInputTokens: 65_536, maxOutputTokens: 4096 },
    }));
    expect(outcome.ok, JSON.stringify(outcome)).toBe(true);
    expect(outcome.calls).toHaveLength(3);
    expect(outcome.calls.every((call: { purpose: string | null }) => call.purpose !== 'compaction')).toBe(true);
    expect(outcome.measurements.every((measurement: CapturedMeasurement) => measurement.fits)).toBe(true);
    expect(outcome.toolFrames).toEqual(['conversation.memory.search', 'students.intake.prepare']);
    expect(outcome.result.reply).toBe(FINAL_REPLY);
    console.info('fresh production context budget', JSON.stringify({ tools: tools.length, modelCalls: outcome.calls.length,
      upperBounds: outcome.measurements.map((measurement: CapturedMeasurement) => measurement.upperBound) }));
  }, 30_000);

  it('preflights the first request, source-compacts and settles summary calls, then retries with all key facts', async () => {
    const sessionRoot = await newSessionRoot();
    const oldTask = `${FACT_LINE}\n背景资料：${'synthetic context '.repeat(4_000)}`;
    const request = requestFor(sessionRoot, {
      sessionId: 'synthetic-budget-compaction',
      executionId: 'synthetic-budget-compaction-exec',
      history: [
        { role: 'user', content: oldTask },
        { role: 'assistant', content: '收到，已记录原始安排。' },
        { role: 'user', content: '补充：排除条件和姓名映射状态都按教师原文保留。' },
        { role: 'assistant', content: '已记录补充信息。' },
      ],
    });

    const { ok, result, error, calls, sourceFacts, budgetCalls, measurements, providerMeasurements } = await runWithFakeProvider(request);
    expect(ok, JSON.stringify({ result, error, calls, sourceFacts, budgetCalls, measurements })).toBe(true);
    const summaryRequests = calls.filter((entry: any) => entry.purpose === 'compaction');
    const conversationRequests = calls.filter((entry: any) => entry.purpose === null);
    const settled = budgetCalls.filter((call: CapturedBudgetCall) => call.type === 'budget_settle');
    const mainText = conversationRequests.map((entry: any) => entry.text).join('\n');

    expect(result.outcome).toBe('completed');
    expect(result.reply).toBe(FINAL_REPLY);
    expect(summaryRequests.length).toBeGreaterThan(0);
    expect(conversationRequests).toHaveLength(1);
    expect(calls.at(-1).purpose).toBeNull();
    expect(calls.slice(0, -1).every((entry: any) => entry.purpose === 'compaction')).toBe(true);
    expect(sourceFacts.flat()).toEqual(expect.arrayContaining(FACTS));
    expect(measurements.find((entry: CapturedMeasurement) => entry.purpose === undefined)?.fits).toBe(false);
    // A whole-span probe may exceed the budget and fall back to complete source
    // fragments. Probes must not be confused with paid adapter dispatches.
    expect(measurements.some((entry: CapturedMeasurement) => entry.purpose === 'compaction' && !entry.fits)).toBe(true);
    expect(providerMeasurements).toHaveLength(calls.length);
    expect(providerMeasurements.every((entry: CapturedMeasurement) => entry.fits)).toBe(true);
    expect(measurements.filter((entry: CapturedMeasurement) => entry.purpose === undefined).at(-1)?.fits).toBe(true);
    expect(mainText).toContain('<compacted-summary>');
    for (const fact of FACTS) expect(mainText).toContain(fact);
    expect(mainText).toContain(request.message);

    expect(budgetCalls.filter((call: CapturedBudgetCall) => call.type === 'budget_reserve')).toHaveLength(calls.length);
    expect(settled).toHaveLength(calls.length);
    expect(settled.every((call: CapturedBudgetCall) => call.usage?.promptTokens === 100 && call.usage.completionTokens === 20)).toBe(true);
    expect(budgetCalls.map((call: CapturedBudgetCall) => call.type)).toEqual(calls.flatMap(() => ['budget_reserve', 'budget_settle']));
  });

  it('returns a typed failure without a provider call when configured capacity cannot fit even the extraction protocol', async () => {
    const sessionRoot = await newSessionRoot();
    const request = requestFor(sessionRoot, {
      sessionId: 'synthetic-budget-below-extraction-floor',
      executionId: 'synthetic-budget-below-extraction-floor-exec',
      message: '普通短任务',
      budget: { model: FAKE_MODEL, version: 1, maxInputTokens: 1, maxOutputTokens: 800 },
    });

    const output = await runWithFakeProvider(request);
    expect(output.ok).toBe(false);
    expect(output.error).toMatchObject({ code: 'DSH_BUDGET_INPUT_TOO_LARGE' });
    expect(output.calls).toHaveLength(0);
    expect(output.budgetCalls).toHaveLength(0);
  });
});
