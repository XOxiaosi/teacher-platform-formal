import { describe, expect, it, vi } from 'vitest';
import { createTeachingRegistry } from '../../../src/app/teaching-runtime/create-teaching-registry.js';
import type { TeacherServiceQueryDependencies } from '../../../src/app/teaching-runtime/teacher-service-query-tools.js';
import { registerTeachingProposals } from '../../../src/app/teaching-runtime/teaching-proposals.js';
import { createTeachingQueryTools } from '../../../src/app/teaching-runtime/teaching-query-tools.js';
import { TEACHING_CAPABILITIES, teachingProposalNames } from '../../../src/app/teaching-runtime/teaching-capabilities.js';
import { safeToolDefinitions } from '../../../src/app/teaching-runtime/real-dsh-runtime.js';
import { parseHostRequest } from '../../../../../scripts/dsh-teaching-host.js';
import { createToolRegistry } from '../../../src/shared/tool-registry/tool-registry.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/action-token-signer.js';
import { createFieldCipher } from '../../../src/shared/field-encryption/index.js';
import { registerOperationTools } from '../../../src/app/teaching-runtime/operation-tools.js';
import { resolve } from 'node:path';
import type { PrismaClient } from '@prisma/client';

const AUTOMATIC_DRAFT_WRITES = ['content.save', 'content.update', 'feedback.saveDraft', 'feedback.reviseDraft',
  'writes.undo', 'support.reportAnomaly', 'lessons.adjustBalance', 'lessons.correctAttendance', 'lessons.complete', 'payments.recordDebt'];
function expectOnlyProposalsAndDraftWrites(definitions: Array<{ name: string; sideEffect: string; confirmation?: string }>) {
  const writes = definitions.filter(tool => tool.sideEffect !== 'read');
  expect(writes.filter(tool => !tool.name.endsWith('.prepare')).map(tool => tool.name).sort()).toEqual([...AUTOMATIC_DRAFT_WRITES].sort());
  for (const tool of writes) expect(tool.name.endsWith('.prepare') || AUTOMATIC_DRAFT_WRITES.includes(tool.name)).toBe(true);
  for (const name of AUTOMATIC_DRAFT_WRITES) expect(definitions.find(tool => tool.name === name)?.confirmation ?? 'none').toBe('none');
}

function registeredTools() {
  const getClient = vi.fn(async () => { throw new Error('This test must not access a database'); });
  const teacherServiceQueries = { providerUsage: { summary: vi.fn(async () => null) } } as unknown as TeacherServiceQueryDependencies;
  const cipher = createFieldCipher(Buffer.alloc(32, 7));
  const registry = createTeachingRegistry(getClient, { teacherServiceQueries, cipher, writeGuard: async () => undefined, requestScope: 'synthetic-execution:synthetic-current-turn',
    memoryScope: { conversationId: 'synthetic-conversation', currentTurnId: 'synthetic-current-turn',
      currentSeq: 1, currentCreatedAtTs: new Date('2026-10-16T00:00:00Z'), cipher },
  });
  registerOperationTools(registry, { getClient, cipher, teacherId: 'synthetic-teacher', conversationId: 'synthetic-conversation',
    requestId: 'synthetic-request', writeGuard: async () => undefined,
    report: vi.fn(async () => ({ reportId: 'synthetic-report', saved: true, summary: '已登记' })) });
  registerTeachingProposals(registry, {
    getClient, teacherId: 'synthetic-teacher', conversationId: 'synthetic-conversation',
    signer: createActionTokenSigner({ secret: 'synthetic-capability-test-secret-32-bytes' }),
    cipher,
    taskId: 'synthetic-task', executionId: 'synthetic-execution',
    studentCreateAuthorization: { name: '合成新生', grade: '初二' },
    intakeAuthorization: { students: [{ name: '合成新生', grade: '初二' }], writes: ['students.create.prepare'] },
  });
  return { tools: createTeachingQueryTools(registry, 'synthetic-teacher', ['students.create']), registry, getClient };
}

describe('single teaching capability catalogue admission', () => {
  it('covers exactly the real teaching registrations and all host protocol definitions', () => {
    const { tools, registry, getClient } = registeredTools();
    const expected = TEACHING_CAPABILITIES.map(capability => capability.name).sort();
    expect(registry.list().map(tool => tool.name).sort()).toEqual(expected);
    expect(tools.definitions.map(tool => tool.name).sort()).toEqual(expected);
    expect(teachingProposalNames().every(name => name.endsWith('.prepare'))).toBe(true);
    const definitions = tools.definitions.map(definition => ({ ...definition,
      parameters: { type: 'object', properties: {}, ...definition.parameters } }));
    expect(parseHostRequest({ sessionId: 'synthetic-session', executionId: 'synthetic-execution',
      sessionRoot: resolve('.local/synthetic-session'), resume: false, message: '整理教学资料', model: 'synthetic-only',
      budget: { model: 'synthetic-only', version: 1, maxInputTokens: 50000, maxOutputTokens: 1000 },
      history: [], tools: definitions }).tools.map(tool => tool.name).sort()).toEqual(expected);
    expect(getClient).not.toHaveBeenCalled();
  });

  it.each([
    ['测试同学升初二了，帮我更新一下他的资料', 'students.updateProfile.prepare'],
    ['把测试同学这次课堂表现整理一段给家长的话', 'feedback.draft.create.prepare'],
    ['麻烦把这些信息处理妥当', 'students.updateProfile.prepare'],
  ])('retains real proposal capability across registry, current scope and host: %s', (message, name) => {
    const { tools, getClient } = registeredTools();
    const definitions = safeToolDefinitions({ tools, message, history: [
      { role: 'user', content: '补录两次课程并扣课' },
    ] });
    expect(definitions.map(tool => tool.name)).toContain(name);
    const request = parseHostRequest({ sessionId: 'synthetic-session', executionId: 'synthetic-execution',
      sessionRoot: resolve('.local/synthetic-session'), resume: false, message, model: 'synthetic-only',
      budget: { model: 'synthetic-only', version: 1, maxInputTokens: 50000, maxOutputTokens: 1000 },
      history: [], tools: definitions });
    expect(request.tools.find(tool => tool.name === name)).toMatchObject({ sideEffect: 'create' });
    expect(request.tools.some(tool => tool.name === name.replace('.prepare', ''))).toBe(false);
    expect(request.tools.filter(tool => teachingProposalNames().includes(tool.name)).map(tool => tool.name).sort())
      .toEqual(teachingProposalNames().sort());
    expect(request.tools.find(tool => tool.name === 'memos.prepare')).toMatchObject({ sideEffect: 'create' });
    expectOnlyProposalsAndDraftWrites(request.tools);
    expect(getClient).not.toHaveBeenCalled();
  });

  it('keeps the audited proposal catalogue constant across wording while every direct write remains unavailable', async () => {
    const { tools, getClient } = registeredTools();
    const expected = TEACHING_CAPABILITIES.map(capability => capability.name).sort();
    for (const message of ['这节课已经上完了', '这节课已经上完了吗？',
      '还有个学生小明要建档，加入已有历史小班补录出勤', '不要新增学生小明，年级高一',
      '朱翔之前已经上了两次课，请补录完课并核对扣课']) {
      const definitions = safeToolDefinitions({ tools, message, history: [] });
      expect(definitions.map(tool => tool.name).sort()).toEqual(expected);
      expectOnlyProposalsAndDraftWrites(definitions);
      for (const direct of ['students.create', 'lessons.backfillComplete', 'payments.create']) {
        expect(definitions.map(tool => tool.name)).not.toContain(direct);
        expect(await tools.execute(direct, {})).toMatchObject({ ok: false });
      }
    }
    expect(getClient).not.toHaveBeenCalled();
  });

  it('exposes student creation only as a proposal and never as a direct write', () => {
    const { tools } = registeredTools();
    const explicit = safeToolDefinitions({ tools, message: '新增学生合成新生，年级初二', history: [] }).map(tool => tool.name);
    expect(explicit).toContain('students.create.prepare');
    expect(explicit).not.toContain('students.create');
    for (const message of ['建议新增学生合成新生，年级初二', '更新合成新生的年级为初二']) {
      expect(safeToolDefinitions({ tools, message, history: [] }).map(tool => tool.name)).not.toContain('students.create');
    }
  });

  it.each(['students.create', 'payments.create', 'confirmation.confirm', 'arbitrary.read'])('rejects unlisted %s even if a plugin labels it read-only', async name => {
    const registry = createToolRegistry();
    const execute = vi.fn(async () => ({ ok: true as const, value: 'must not execute' }));
    registry.register({ name, description: 'untrusted', parameters: {}, sideEffect: 'read' }, execute);
    const tools = createTeachingQueryTools(registry, 'synthetic-teacher');
    expect(tools.definitions).toEqual([]);
    expect((await tools.execute(name, {})).ok).toBe(false);
    expect(safeToolDefinitions({ tools: { definitions: registry.list(), execute: tools.execute },
      message: '处理一下', history: [] })).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
  });

  it('reads memos using platform teacher identity and rejects identity forgery before querying', async () => {
    const findMany = vi.fn(async () => []);
    const count = vi.fn(async () => 0);
    const getClient = vi.fn(async () => ({ memo: { findMany, count } }) as unknown as PrismaClient);
    const tools = createTeachingQueryTools(createTeachingRegistry(getClient), 'synthetic-teacher');
    expect(await tools.execute('memos.list', { status: 'active', page: 2, pageSize: 5 }))
      .toEqual({ ok: true, value: { items: [], total: 0 } });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { teacherId: 'synthetic-teacher', status: 'active' }, skip: 5, take: 5,
    }));
    expect(count).toHaveBeenCalledWith({ where: { teacherId: 'synthetic-teacher', status: 'active' } });
    getClient.mockClear();
    expect((await tools.execute('memos.list', { teacherId: 'another-teacher' })).ok).toBe(false);
    expect((await tools.execute('memos.list', { status: 'invalid' })).ok).toBe(false);
    expect(getClient).not.toHaveBeenCalled();
  });
});
