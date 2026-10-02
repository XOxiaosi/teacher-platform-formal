import { describe, expect, it, vi } from 'vitest';
import { createTeachingRegistry } from '../../../src/app/teaching-runtime/create-teaching-registry.js';
import { registerTeachingProposals } from '../../../src/app/teaching-runtime/teaching-proposals.js';
import { createTeachingQueryTools } from '../../../src/app/teaching-runtime/teaching-query-tools.js';
import { TEACHING_CAPABILITIES, teachingProposalNames } from '../../../src/app/teaching-runtime/teaching-capabilities.js';
import { safeToolDefinitions } from '../../../src/app/teaching-runtime/real-dsh-runtime.js';
import { parseHostRequest } from '../../../../../scripts/dsh-teaching-host.js';
import { createToolRegistry } from '../../../src/shared/tool-registry/tool-registry.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/action-token-signer.js';
import { createFieldCipherFromEnv } from '../../../src/shared/field-encryption/index.js';
import { resolve } from 'node:path';
import type { PrismaClient } from '@prisma/client';

function registeredTools() {
  const getClient = vi.fn(async () => { throw new Error('This test must not access a database'); });
  const registry = createTeachingRegistry(getClient);
  registerTeachingProposals(registry, {
    getClient, teacherId: 'synthetic-teacher', conversationId: 'synthetic-conversation',
    signer: createActionTokenSigner({ secret: 'synthetic-capability-test-secret-32-bytes' }),
    cipher: createFieldCipherFromEnv(),
  });
  return { tools: createTeachingQueryTools(registry, 'synthetic-teacher'), registry, getClient };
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
      history: [], tools: definitions });
    expect(request.tools.find(tool => tool.name === name)).toMatchObject({ sideEffect: 'create' });
    expect(request.tools.some(tool => tool.name === name.replace('.prepare', ''))).toBe(false);
    expect(request.tools.some(tool => tool.name.startsWith('memos.') && tool.sideEffect !== 'read') && message.includes('家长')).toBe(false);
    expect(getClient).not.toHaveBeenCalled();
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
