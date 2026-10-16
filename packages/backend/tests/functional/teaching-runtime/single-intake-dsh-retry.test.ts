import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { PassThrough } from 'node:stream';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { ok } from '@teacher-platform/contracts';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';
import { createFieldCipher, decryptFieldValue, decryptJsonFieldValue, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createTeachingTaskRuntimeRunner } from '../../../src/app/teaching-runtime/task-runtime-runner.js';
import { createRealDshTeachingRuntime, DSH_PINNED_COMMIT } from '../../../src/app/teaching-runtime/real-dsh-runtime.js';
import type { TeachingRuntimeDriver } from '../../../src/app/teaching-runtime/runtime-driver.js';
import type { DshBudgetService } from '../../../src/app/teaching-runtime/dsh-budget-bridge.js';
import type { DshHostRunRequest } from '../../../src/app/teaching-runtime/dsh-adapter-contract.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';
import { startHostProtocol } from '../../../../../scripts/dsh-teaching-host.js';
import { projectTeachingModelToolDefinitions } from '../../../../../scripts/dsh-teaching-system-prompt.js';

vi.mock('node:child_process', async importOriginal => ({ ...await importOriginal<typeof import('node:child_process')>(), spawn: vi.fn() }));
const messages = ['添加一个学生名字叫陈知行，每周天早上8点到10点上课', '年级先不写', '他是高三的，你帮我写入吧'];
const oldReply = '陈知行的年级已明确，但本轮没有建档排课准备能力，尚未写入。';
const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: 'synthetic-dsh-intake-retry-at-least-32-characters' });
const roots: string[] = [];
let database: IsolatedPostgres;
let prisma: PrismaClient;
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });
afterEach(async () => {
  vi.mocked(spawn).mockReset(); vi.unstubAllEnvs();
  for (const root of roots.splice(0)) {
    if (!relative(tmpdir(), root).startsWith('synthetic-dsh-intake-retry-')) throw new Error('Unowned fixture directory');
    await rm(root, { recursive: true, force: true });
  }
});

async function serializedDriver(proposal: unknown = {
  students: [{ key: 'first', name: '陈知行', grade: '高三' }],
  weeklySchedule: { weekdays: [7], start: '08:00', end: '10:00', participants: ['first'], format: '一对一' },
}, toolName = 'students.intake.prepare', repeat = false) {
  const root = await mkdtemp(join(tmpdir(), 'synthetic-dsh-intake-retry-')); roots.push(root);
  await mkdir(join(root, 'packages/core/agent-loop/src'), { recursive: true });
  await mkdir(join(root, 'node_modules/tsx'), { recursive: true });
  await writeFile(join(root, 'packages/core/agent-loop/src/index.ts'), '');
  await writeFile(join(root, 'node_modules/tsx/package.json'), '{}');
  await writeFile(join(root, 'host.ts'), '');
  vi.stubEnv('DEEPSEEK_API_KEY', 'synthetic-no-provider');
  const observed: Array<{ request: DshHostRunRequest; body: Buffer; sha256: string }> = [];
  const admitted: Array<{ request: DshHostRunRequest; modelTools: string[] }> = [];
  const results: unknown[] = [];
  vi.mocked(spawn).mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
      kill: vi.fn(() => { queueMicrotask(() => child.emit('close', null)); return true; }) });
    const chunks: Buffer[] = [];
    let pendingLine = '';
    child.stdin.on('finish', () => queueMicrotask(() => child.emit('close', 0)));
    child.stdin.on('data', value => {
      pendingLine += String(value);
      let newline = pendingLine.indexOf('\n');
      while (newline >= 0) {
        const line = pendingLine.slice(0, newline); pendingLine = pendingLine.slice(newline + 1);
        if (line.trim()) {
          const frame = JSON.parse(line) as Record<string, unknown>;
          if (frame.type === 'request_chunk') chunks.push(Buffer.from(String(frame.data), 'base64'));
          if (frame.type === 'request_end') {
            const body = Buffer.concat(chunks); const request = JSON.parse(body.toString('utf8')) as DshHostRunRequest;
            observed.push({ request, body, sha256: String(frame.sha256) });
          }
          if (frame.type === 'tool_result') {
            results.push(frame.result);
          }
        }
        newline = pendingLine.indexOf('\n');
      }
    });
    // Only process creation/model decisions are synthetic. Production host
    // framing, checksum/parser, projected tool directory and bridge stay real.
    startHostProtocol(root, { input: child.stdin, output: child.stdout }, async (_root, request, bridge) => {
      const modelTools = projectTeachingModelToolDefinitions(request.message, request.tools).map(tool => tool.name);
      admitted.push({ request, modelTools });
      const toolCalls = modelTools.includes(toolName) ? repeat ? 2 : 1 : 0;
      for (let index = 0; index < toolCalls; index++) await bridge.execute(toolName, proposal);
      return { sessionId: request.sessionId, lastEventSeq: 1, outcome: 'waiting_input',
        reply: toolCalls ? '已整理好，请核对完整安排后确认。' : '尚未生成完整确认卡。',
        replayed: false, modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls };
    });
    return child as unknown as ChildProcessWithoutNullStreams;
  });
  const budget = { policy: async () => ({ model: 'synthetic-only', version: 1, maxInputTokens: 50000, maxOutputTokens: 1000 }),
    reserve: vi.fn(), settle: vi.fn() } as unknown as DshBudgetService;
  const driver = createRealDshTeachingRuntime({ runtimeRoot: root, hostScript: join(root, 'host.ts'), sessionRoot: join(root, 'sessions'),
    gitHeadReader: () => DSH_PINNED_COMMIT, model: 'synthetic-only', budget, onUsage: vi.fn(async () => {}), timeoutMs: 5000 });
  expect(driver.availability).toBe('ready');
  return { driver, observed, admitted, results };
}

describe('single intake retry through serialized real DSH requests', () => {
  it('admits a name-last student and Sunday afternoon range through the real host, then confirms exactly once', async () => {
    const teacherId = `dsh-name-last-${randomUUID()}`;
    const message = '新增一个学生，周日下午4-6，高三，林安';
    const proposal = { students: [{ key: 'first', name: '林安', grade: '高三' }],
      weeklySchedule: { weekdays: [7], start: '16:00', end: '18:00', participants: ['first'], format: '一对一' } };
    const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
    const conversation = await tasks.createConversation({ teacherId });
    if (!conversation.ok) throw new Error(conversation.error.message);
    const real = await serializedDriver(proposal, 'students.intake.prepare', true);
    const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks, driver: real.driver, actionTokenSigner: signer });
    const counts = () => {
      const where = { teacherId };
      return Promise.all([prisma.student.count({ where }), prisma.payment.count({ where }), prisma.recurrenceRule.count({ where }),
        prisma.schedule.count({ where }), prisma.lesson.count({ where }), prisma.lessonLedgerEntry.count({ where }),
        prisma.scheduleCompletionSnapshot.count({ where }), prisma.schedulingWebMutationReceipt.count({ where }),
        prisma.changeLog.count({ where }), prisma.conversationTurn.count({ where: { teacherId, eventKind: 'pending_action_confirmation_result' } })]);
    };
    expect(await counts()).toEqual(Array(10).fill(0));
    const submission = { teacherId, conversationId: conversation.value.id, clientRequestId: `synthetic:${randomUUID()}`, message };
    const received = await tasks.receiveMessage(submission);
    if (!received.ok) throw new Error(received.error.message);
    expect(await runner.run({ teacherId, taskId: received.value.task.id })).toMatchObject({ ok: true, value: { status: 'waiting_input' } });
    const observed = real.observed.at(-1)!;
    expect(observed.request.message).toBe(message);
    expect(observed.sha256).toBe(createHash('sha256').update(observed.body).digest('hex'));
    expect(observed.request.tools.map(tool => tool.name)).toContain('students.intake.prepare');
    expect(observed.request.tools.some(tool => tool.name === 'students.create')).toBe(false);
    expect(real.admitted.at(-1)!.request).toEqual(observed.request);
    expect(real.admitted.at(-1)!.modelTools).toContain('students.intake.prepare');
    expect(real.results).toHaveLength(2);
    expect(real.results[1]).toEqual(real.results[0]);
    expect(real.results.at(-1)).toMatchObject({ ok: true, value: { status: 'pending_confirmation', saved: false } });
    const pending = await prisma.pendingAction.findMany({ where: { teacherId } });
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ actionName: 'assistant.intent', status: 'pending' });
    const pendingActionId = pending[0]!.id;
    expect(decryptJsonFieldValue(cipher, pending[0]!.parameters)).toMatchObject({
      version: 1, toolName: 'students.intake.prepare', args: proposal,
    });
    const summary = decryptFieldValue(cipher, pending[0]!.afterSummary);
    for (const fact of ['林安', '高三', '16:00', '18:00']) expect(summary).toContain(fact);
    expect(await counts()).toEqual(Array(10).fill(0));
    expect(await tasks.receiveMessage(submission)).toMatchObject({ ok: true, value: { task: { id: received.value.task.id } } });
    expect(await prisma.pendingAction.count({ where: { teacherId } })).toBe(1);
    const token = signer.sign(pendingActionId);
    if (!token.ok) throw new Error('synthetic action token');
    const confirm = createConfirmPendingActionUseCase({ actionTokenSigner: signer,
      transaction: createConfirmationTransactionPort({ rawPrisma: prisma, cipher }) });
    const input = { teacherId, pendingActionId, actionToken: token.value };
    const saved = await confirm.confirm(input);
    expect(saved.ok, JSON.stringify(saved)).toBe(true);
    const students = await prisma.student.findMany({ where: { teacherId } });
    expect(students).toHaveLength(1); expect(students[0]).toMatchObject({ name: '林安', grade: '高三' });
    const rules = await prisma.recurrenceRule.findMany({ where: { teacherId }, include: { participants: true } });
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ weekdays: [7], startTime: '16:00', endTime: '18:00', classFormat: 'one_to_one' });
    expect(rules[0]!.participants.map(row => row.studentId)).toEqual([students[0]!.id]);
    const after = await counts();
    expect(await confirm.confirm(input)).toEqual(saved);
    expect(await counts()).toEqual(after);
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('keeps earlier failed conversation intact and defers every new retry proposal for confirmation', async () => {
    const teacherId = `dsh-intake-retry-${randomUUID()}`;
    const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
    const conversation = await tasks.createConversation({ teacherId });
    if (!conversation.ok) throw new Error(conversation.error.message);
    const send = async (message: string, driver: TeachingRuntimeDriver) => {
      const received = await tasks.receiveMessage({ teacherId, conversationId: conversation.value.id,
        clientRequestId: `synthetic:${randomUUID()}`, message });
      if (!received.ok) throw new Error(received.error.message);
      const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks, driver, actionTokenSigner: signer });
      expect(await runner.run({ teacherId, taskId: received.value.task.id })).toMatchObject({ ok: true, value: { status: 'waiting_input' } });
      return received.value;
    };
    const counts = () => {
      const where = { teacherId };
      return Promise.all([prisma.student.count({ where }), prisma.recurrenceRule.count({ where }), prisma.schedule.count({ where }),
        prisma.payment.count({ where }), prisma.lesson.count({ where }), prisma.lessonLedgerEntry.count({ where }), prisma.changeLog.count({ where })]);
    };
    // Preserve the failed third-turn reply that existed before this fix. Its
    // driver never prepares a card, even though current policy now could do so.
    const historical: TeachingRuntimeDriver = { availability: 'test', runtimeVersion: 'dsh-v1', run: vi.fn(async input => ok({
      reply: oldReply, sessionRef: `synthetic:${input.taskId}`, checkpoint: null, status: 'waiting_input',
      cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 0, synthetic: true },
    })) };
    for (const message of messages) await send(message, historical);
    expect(historical.run).toHaveBeenCalledTimes(3);
    expect(await prisma.pendingAction.count({ where: { teacherId } })).toBe(0);
    expect(await counts()).toEqual(Array(7).fill(0));
    const real = await serializedDriver();
    const pendingActionIds = new Set<string>();
    for (const message of ['写入一下', '帮我保存一下']) {
      const received = await send(message, real.driver);
      const observed = real.observed.at(-1)!;
      expect(observed.request.message).toBe(message);
      expect(observed.sha256).toBe(createHash('sha256').update(observed.body).digest('hex'));
      expect(observed.request.history).toEqual([{ role: 'user', content: message }]);
      expect(observed.request.resume).toBe(false);
      const preserved = await prisma.conversationTurn.findMany({ where: { teacherId, role: 'assistant' } });
      expect(preserved.some(turn => cipher.tryDecrypt(turn.content) === oldReply)).toBe(true);
      expect(observed.request.tools.map(tool => tool.name)).toContain('students.intake.prepare');
      expect(observed.request.tools.some(tool => tool.name === 'students.create')).toBe(false);
      expect(real.results.at(-1)).toMatchObject({ ok: true, value: { status: 'pending_confirmation', saved: false } });
      const result = real.results.at(-1) as { ok: true; value: { pendingActionId: string } };
      const pending = await prisma.pendingAction.findUniqueOrThrow({ where: { id: result.value.pendingActionId } });
      expect(pending).toMatchObject({ teacherId, actionName: 'assistant.intent', status: 'pending' });
      expect(pendingActionIds.has(pending.id)).toBe(false);
      pendingActionIds.add(pending.id);
      expect(decryptJsonFieldValue(cipher, pending.parameters)).toMatchObject({
        toolName: 'students.intake.prepare',
        args: { students: [{ key: 'first', name: '陈知行', grade: '高三' }],
          weeklySchedule: { weekdays: [7], start: '08:00', end: '10:00', participants: ['first'], format: '一对一' } },
      });
      expect(await prisma.stepReceipt.count({ where: { executionId: received.receipt.executionId, status: 'succeeded' } })).toBe(1);
      expect(await counts()).toEqual(Array(7).fill(0));
    }
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(real.observed).toHaveLength(2);
  });

  it('admits missing-grade arguments through the actual serialized tool schema without a field gate', async () => {
    const teacherId = `dsh-intent-incomplete-${randomUUID()}`;
    const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
    const conversation = await tasks.createConversation({ teacherId });
    if (!conversation.ok) throw new Error('synthetic conversation');
    const real = await serializedDriver({ name: '合成缺年级' }, 'students.create.prepare');
    const received = await tasks.receiveMessage({ teacherId, conversationId: conversation.value.id,
      clientRequestId: randomUUID(), message: '新增一个学生，合成缺年级' });
    if (!received.ok) throw new Error('synthetic message');
    const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks, driver: real.driver, actionTokenSigner: signer });
    expect(await runner.run({ teacherId, taskId: received.value.task.id })).toMatchObject({ ok: true });
    expect(real.observed).toHaveLength(1);
    expect(real.admitted[0]!.request).toEqual(real.observed[0]!.request);
    expect(real.observed[0]!.sha256).toBe(createHash('sha256').update(real.observed[0]!.body).digest('hex'));
    const definition = real.observed[0]!.request.tools.find(tool => tool.name === 'students.create.prepare');
    expect(definition).toBeDefined();
    expect((definition!.parameters as { required?: string[] }).required ?? []).not.toContain('grade');
    expect(real.results[0]).toMatchObject({ ok: true, value: { status: 'pending_confirmation', saved: false } });
    const pending = await prisma.pendingAction.findMany({ where: { teacherId } });
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ actionName: 'assistant.intent', status: 'pending' });
    expect(decryptJsonFieldValue(cipher, pending[0]!.parameters)).toMatchObject({ toolName: 'students.create.prepare', args: { name: '合成缺年级' } });
    expect(await prisma.student.count({ where: { teacherId } })).toBe(0);
    expect(spawn).toHaveBeenCalledTimes(1);
  });
});
