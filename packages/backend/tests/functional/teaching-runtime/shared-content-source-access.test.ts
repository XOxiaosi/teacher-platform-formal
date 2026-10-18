import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CommonError, Result } from '@teacher-platform/contracts';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createTeachingTaskService, type TeachingSourceAccess } from '../../../src/features/teaching-tasks/index.js';
import { createTeachingContentService } from '../../../src/features/teaching-content/index.js';
import { conversationTurnSourceVersion, sourceRefsCurrent, sourceRefsFromQuery } from '../../../src/features/teaching-tasks/teaching-task-sources.js';
import { createFieldCipher, decryptJsonFieldValue, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { workspaceWriteGuard } from '../../../src/app/teaching-runtime/workspace-write-guard.js';
import { registerConversationMemoryTool } from '../../../src/app/teaching-runtime/conversation-memory-tool.js';
import { deferredIntentRegistry } from '../../../src/app/teaching-runtime/deferred-intent.js';
import { createDeferredIntentExecutor } from '../../../src/app/teaching-runtime/deferred-intent-executor.js';
import { createConfirmableActionRegistry } from '../../../src/app/confirmation/confirmable-action-registry.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';
import { createToolRegistry } from '../../../src/shared/tool-registry/index.js';

const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: 'synthetic-shared-content-confirmation-secret-32-characters' });
let registryDb: IsolatedPostgres; let ownerDb: IsolatedPostgres; let callerDb: IsolatedPostgres;
beforeAll(async () => {
  registryDb = await createIsolatedPostgres(); ownerDb = await createIsolatedPostgres(); callerDb = await createIsolatedPostgres();
});
afterAll(async () => { for (const database of [callerDb, ownerDb, registryDb]) await database?.cleanup(); });
function value<T>(result: Result<T, CommonError>): T { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; }

async function fixture() {
  const owner = randomUUID(); const caller = randomUUID(); const db = callerDb.prisma;
  for (const [index, id] of [owner, caller].entries()) await registryDb.prisma.teacherRegistry.create({ data: {
    id, email: `${id}@example.invalid`, displayName: '跨库合成教师', passwordHash: 'synthetic-no-login', databaseName: `synthetic_${index}`,
  } });
  const options = { cipher, registryClient: registryDb.prisma, getOwnerClient: async (id: string) => {
    if (id === owner) return ownerDb.prisma;
    if (id === caller) return db;
    throw new Error('Unroutable synthetic teacher');
  } };
  const ownerContent = createTeachingContentService({ ...options, getClient: async () => ownerDb.prisma });
  const content = createTeachingContentService({ ...options, getClient: async () => db });
  const document = value(await ownerContent.create({ teacherId: owner, kind: 'resource', visibility: 'shared', requestId: randomUUID(),
    payload: { title: '跨库电学资料', extractedText: '欧姆定律合成资料正文' } }));
  const grant = value(await ownerContent.grant({ teacherId: owner, collaboratorTeacherId: caller, scopes: ['resources'], studentIds: [], requestId: randomUUID() }));
  const sourceAccess: TeachingSourceAccess = { async contentVersion(teacherId, id) {
    const result = await content.get({ teacherId, id }); return result.ok && !result.value.deletedAt ? result.value.updatedAt : null;
  } };
  const refs = sourceRefsFromQuery('content.get', {}, value(await content.get({ teacherId: caller, id: document.id })));
  const tasks = createTeachingTaskService({ prisma: db, cipher, sourceAccess, runtimeAvailability: 'test_only' });
  const conversation = value(await tasks.createConversation({ teacherId: caller }));
  const received = value(await tasks.receiveMessage({ teacherId: caller, conversationId: conversation.id, clientRequestId: randomUUID(), message: '根据共享资料整理练习' }));
  const claimed = value(await tasks.claim({ teacherId: caller, taskId: received.task.id }));
  if ('unavailable' in claimed) throw new Error('synthetic runtime unavailable');
  const lease = { ...claimed.lease, executionId: received.receipt.executionId };
  const query = { ...lease, kind: 'query' as const, stepKey: `query:${lease.executionId}:content.get:shared`, inputFingerprint: randomUUID() };
  value(await tasks.prepareStep(query));
  value(await tasks.completeStep({ ...query, result: { id: document.id, text: '合成资料正文' }, sourceRefs: refs }));
  await db.taskRuntime.update({ where: { id: lease.taskId }, data: { dshSessionRef: `synthetic-private-session:${randomUUID()}`, dshCheckpoint: { derived: '合成资料' } } });
  const revoke = () => ownerContent.revoke({ teacherId: owner, id: grant.id, requestId: randomUUID() });
  return { owner, caller, db, content, ownerContent, document, sourceAccess, refs, tasks, conversation, received, lease, query, revoke };
}

describe('shared source authorization across registry and two teacher databases', () => {
  it('extracts only document envelopes from get/list/context and keeps immutable payload citation versions separate', async () => {
    const s = await fixture();
    const artifact = { ...s.document, payload: { ...s.document.payload, sourceDocuments: [{ id: 'snapshot-citation', version: 1 }],
      examSnapshot: { id: 'old-exam-snapshot', version: 2, updatedAt: '2020-01-01T00:00:00Z' } } };
    for (const name of ['content.get', 'content.list', 'content.context']) {
      const result = name === 'content.get' ? artifact : { items: [artifact], total: 1 };
      const refs = sourceRefsFromQuery(name, {}, result);
      expect(refs).toEqual([{ type: 'TeachingContentDocument', id: s.document.id, version: s.document.updatedAt }]);
      expect(await sourceRefsCurrent(s.db, s.caller, refs, s.sourceAccess)).toBe(true);
      const query = { ...s.lease, kind: 'query' as const, stepKey: `query:${s.lease.executionId}:${name}:nested-citations`, inputFingerprint: name };
      value(await s.tasks.prepareStep(query));
      value(await s.tasks.completeStep({ ...query, result, sourceRefs: refs }));
    }
  });

  it('binds an authorized historical snapshot to its readable current head without rewriting the snapshot timestamp', async () => {
    const s = await fixture();
    const updated = value(await s.ownerContent.update({ teacherId: s.owner, id: s.document.id, expectedVersion: 1,
      requestId: randomUUID(), payload: { title: '当前第二版', extractedText: '当前正文' } }));
    const historical = value(await s.ownerContent.get({ teacherId: s.owner, id: s.document.id, version: 1 }));
    expect(historical.version).toBe(1); expect(historical.updatedAt).toBe(s.document.updatedAt);
    expect(historical.headUpdatedAt).toBe(updated.updatedAt);
    const refs = sourceRefsFromQuery('content.get', { version: 1 }, historical);
    expect(refs).toEqual([{ type: 'TeachingContentDocument', id: s.document.id, version: updated.updatedAt }]);
    expect(await sourceRefsCurrent(ownerDb.prisma, s.owner, refs)).toBe(true);
    value(await s.ownerContent.update({ teacherId: s.owner, id: s.document.id, expectedVersion: 2,
      requestId: randomUUID(), payload: { title: '当前第三版', extractedText: '再次修订' } }));
    expect(await sourceRefsCurrent(ownerDb.prisma, s.owner, refs)).toBe(false);
  });

  it('accepts authorized sources through formal task steps and invalidates cached content plus checkpoints after revocation', async () => {
    const s = await fixture();
    expect(await s.db.teachingContentDocument.count({ where: { id: s.document.id } })).toBe(0);
    expect(await sourceRefsCurrent(s.db, s.caller, s.refs, s.sourceAccess)).toBe(true);
    expect(await s.tasks.prepareStep(s.query)).toMatchObject({ ok: true, value: { status: 'succeeded' } });
    value(await s.revoke());
    expect(await sourceRefsCurrent(s.db, s.caller, s.refs, s.sourceAccess)).toBe(false);
    expect(await s.tasks.prepareStep(s.query)).toMatchObject({ ok: false });
    expect(await s.db.taskRuntime.findUnique({ where: { id: s.lease.taskId } })).toMatchObject({ status: 'failed', dshSessionRef: null, dshCheckpoint: null });
    expect(await s.db.stepReceipt.findFirst({ where: { executionId: s.lease.executionId } })).toMatchObject({ status: 'invalidated', resultRef: null });
  });

  it('rechecks owner versions on lease heartbeat and revoked access before queued recovery without publishing an answer', async () => {
    const changed = await fixture();
    value(await changed.ownerContent.update({ teacherId: changed.owner, id: changed.document.id, expectedVersion: changed.document.version,
      requestId: randomUUID(), payload: { title: '修订资料', extractedText: '更正电学数据' } }));
    expect(await changed.tasks.heartbeat(changed.lease)).toMatchObject({ ok: false });
    expect(await changed.db.conversationTurn.count({ where: { executionId: changed.lease.executionId, role: 'assistant' } })).toBe(0);

    const revoked = await fixture();
    const finished = value(await revoked.tasks.finish({ ...revoked.lease, status: 'partial' }));
    value(await revoked.tasks.resume({ ...revoked.lease, expectedVersion: finished.version }));
    value(await revoked.revoke());
    expect(await revoked.tasks.claim({ teacherId: revoked.caller, taskId: revoked.lease.taskId, recovery: true })).toMatchObject({ ok: false });
    expect(await revoked.db.taskRuntime.findUnique({ where: { id: revoked.lease.taskId } })).toMatchObject({ status: 'failed', dshCheckpoint: null });
  });

  it('fences automatic content writes and filters derived assistant memory when the owner revokes access', async () => {
    const active = await fixture();
    const guard = workspaceWriteGuard({ ...active.lease, conversationId: active.conversation.id }, active.sourceAccess);
    await expect(active.db.$transaction(tx => guard(tx))).resolves.toBeUndefined();
    value(await active.revoke());
    const writes = createTeachingContentService({ getClient: async () => active.db, cipher, writeGuard: guard });
    expect(await writes.create({ teacherId: active.caller, kind: 'exercise', requestId: randomUUID(), payload: { title: '不应保存', markdown: '旧共享依据' } })).toMatchObject({ ok: false });
    expect(await active.db.teachingContentDocument.count({ where: { teacherId: active.caller } })).toBe(0);

    const remembered = await fixture();
    value(await remembered.tasks.finish({ ...remembered.lease, status: 'succeeded', reply: '根据共享资料形成的合成结论' }));
    const derived = await remembered.db.conversationTurn.findFirstOrThrow({ where: { executionId: remembered.lease.executionId, role: 'assistant' } });
    const registry = createToolRegistry();
    registerConversationMemoryTool(registry, async () => remembered.db, { conversationId: remembered.conversation.id,
      currentTurnId: randomUUID(), currentSeq: 10000, currentCreatedAtTs: new Date(Date.now() + 10000), cipher, sourceAccess: remembered.sourceAccess });
    const search = () => registry.execute('conversation.memory.search', { turnId: derived.id }, { teacherId: remembered.caller });
    expect(value(await search())).toMatchObject({ items: [expect.objectContaining({ id: derived.id })] });
    value(await remembered.revoke());
    expect(await sourceRefsCurrent(remembered.db, remembered.caller, [{ type: 'ConversationTurn', id: derived.id,
      version: conversationTurnSourceVersion(derived) }], remembered.sourceAccess)).toBe(false);
    expect(value(await search())).toMatchObject({ items: [] });
  });

  it('rejects both proposing and confirming business actions from revoked shared evidence', async () => {
    const s = await fixture();
    const proposals = deferredIntentRegistry(createToolRegistry(), { getClient: async () => s.db, cipher, signer,
      teacherId: s.caller, conversationId: s.conversation.id, taskId: s.lease.taskId, executionId: s.lease.executionId,
      sourceTurnId: s.received.receipt.userTurnId, leaseToken: s.lease.leaseToken, leaseEpoch: s.lease.leaseEpoch, sourceAccess: s.sourceAccess });
    proposals.register({ name: 'memos.prepare', sideEffect: 'create', description: '合成备忘', parameters: {} }, async () => { throw new Error('Deferred handler must not execute'); });
    const args = { title: '合成备忘', content: '共享资料结论', intent: '保存一条教学备忘' };
    value(await proposals.execute('memos.prepare', args, { teacherId: s.caller }));
    const action = await s.db.pendingAction.findFirstOrThrow({ where: { teacherId: s.caller, actionName: 'assistant.intent' } });
    value(await s.revoke());
    expect(await proposals.execute('memos.prepare', args, { teacherId: s.caller })).toMatchObject({ ok: false });
    const confirmed = await s.db.$transaction(async tx => {
      await tx.pendingAction.update({ where: { id: action.id }, data: { status: 'executing' } });
      return createDeferredIntentExecutor(tx, cipher, () => createConfirmableActionRegistry({}), s.sourceAccess).execute({
        pendingActionId: action.id, teacherId: s.caller, target: { type: 'TeacherPreference', id: s.caller }, parameters: decryptJsonFieldValue(cipher, action.parameters) });
    });
    expect(confirmed).toMatchObject({ ok: false });
    expect(await s.db.memo.count({ where: { teacherId: s.caller } })).toBe(0);
  });
});
