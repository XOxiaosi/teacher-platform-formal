import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { conversationTurnSourceVersion, sourceRefsCurrent, sourceRefsFromQuery } from '../../../src/features/teaching-tasks/teaching-task-sources.js';
import { createFieldCipher, loadEncryptionKey, decryptJsonFieldValue } from '../../../src/shared/field-encryption/index.js';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import type { CommonError, Result } from '@teacher-platform/contracts';

let database: IsolatedPostgres;
let prisma: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });
function value<T>(result: Result<T, CommonError>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}
async function fixture() {
  const teacherId = randomUUID();
  const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
  const conversation = value(await tasks.createConversation({ teacherId }));
  const source = await prisma.conversationTurn.create({ data: { teacherId, conversationId: conversation.id,
    role: 'user', content: cipher.encrypt('synthetic private source'), seq: 0 } });
  const received = value(await tasks.receiveMessage({ teacherId, conversationId: conversation.id,
    clientRequestId: randomUUID(), message: 'retrieve synthetic history' }));
  const claimed = value(await tasks.claim({ teacherId, taskId: received.task.id }));
  if ('unavailable' in claimed) throw new Error('test runtime unavailable');
  const lease = { ...claimed.lease, executionId: received.receipt.executionId };
  const query = { ...lease, stepKey: `query:${lease.executionId}:conversation.memory.search:fixture`,
    kind: 'query' as const, inputFingerprint: 'fixture' };
  const result = { source: 'historical_conversation', items: [{ id: source.id,
    content: 'synthetic private source', sourceVersion: conversationTurnSourceVersion(source) }] };
  const refs = sourceRefsFromQuery('conversation.memory.search', {}, result);
  value(await tasks.prepareStep(query));
  value(await tasks.completeStep({ ...query, result, sourceRefs: refs }));
  await prisma.taskRuntime.update({ where: { id: lease.taskId }, data: { dshSessionRef: `synthetic-session-${randomUUID()}`,
    dshCheckpoint: { synthetic: 'private checkpoint' } } });
  return { teacherId, tasks, source, received, lease, query, refs, conversation };
}

describe('retrieved memory source invalidation', () => {
  it('extracts only turn provenance and checks ciphertext version and both ownership boundaries', async () => {
    const s = await fixture();
    expect(s.refs).toEqual([{ type: 'ConversationTurn', id: s.source.id, version: conversationTurnSourceVersion(s.source) }]);
    expect(await sourceRefsCurrent(prisma, s.teacherId, s.refs)).toBe(true);
    expect(await sourceRefsCurrent(prisma, 'other-teacher', s.refs)).toBe(false);
    await prisma.conversationTurn.update({ where: { id: s.source.id }, data: { content: cipher.encrypt('edited source') } });
    expect(await sourceRefsCurrent(prisma, s.teacherId, s.refs)).toBe(false);
    const changed = await prisma.conversationTurn.findUniqueOrThrow({ where: { id: s.source.id } });
    await prisma.conversation.update({ where: { id: s.conversation.id }, data: { teacherId: 'different-owner' } });
    expect(await sourceRefsCurrent(prisma, s.teacherId, [{ ...s.refs[0]!, version: conversationTurnSourceVersion(changed) }])).toBe(false);
  });

  it('blocks cached result reuse and clears its plaintext envelope plus DSH checkpoint', async () => {
    const s = await fixture();
    await prisma.conversationTurn.update({ where: { id: s.source.id }, data: { redactedAtTs: new Date() } });
    expect((await s.tasks.prepareStep(s.query)).ok).toBe(false);
    expect(await prisma.stepReceipt.findFirst({ where: { executionId: s.lease.executionId } })).toMatchObject({ status: 'invalidated', resultRef: null });
    expect(await prisma.taskRuntime.findUnique({ where: { id: s.lease.taskId } })).toMatchObject({ dshSessionRef: null, dshCheckpoint: null, contextEpoch: 1, leaseToken: null, status: 'failed' });
    const execution = await prisma.agentExecution.findUniqueOrThrow({ where: { id: s.lease.executionId } });
    expect(execution).toMatchObject({ status: 'failed', finishedAtTs: expect.any(Date) });
    expect(decryptJsonFieldValue(cipher, execution.error)).toMatchObject({ code: 'QUERY_SOURCE_CHANGED', retryable: false });
    expect((await s.tasks.finish({ ...s.lease, status: 'succeeded', reply: 'must not publish' })).ok).toBe(false);
  });

  it('checks memory before checkpoint recovery and lease heartbeat without a repeated tool call', async () => {
    const s = await fixture();
    await prisma.conversationTurn.update({ where: { id: s.source.id }, data: { invalidatedAtTs: new Date() } });
    expect(await s.tasks.heartbeat(s.lease)).toMatchObject({ ok: false, error: { field: 'memorySource' } });
    expect(await prisma.taskRuntime.findUnique({ where: { id: s.lease.taskId } })).toMatchObject({
      status: 'failed', dshSessionRef: null, dshCheckpoint: null, leaseToken: null });
    await prisma.taskRuntime.update({ where: { id: s.lease.taskId }, data: { leaseExpiresAtTs: new Date(0) } });
    expect(await s.tasks.claim({ teacherId: s.teacherId, taskId: s.lease.taskId })).toMatchObject({ ok: false, error: { field: 'memorySource' } });
    expect(await prisma.conversationTurn.count({ where: { executionId: s.lease.executionId, role: 'assistant' } })).toBe(0);
  });

  it('blocks resumed execution after deletion but preserves valid recovery', async () => {
    const s = await fixture();
    const finished = value(await s.tasks.finish({ ...s.lease, status: 'partial', reply: 'synthetic derived answer' }));
    value(await s.tasks.resume({ ...s.lease, expectedVersion: finished.version }));
    const claimed = value(await s.tasks.claim({ teacherId: s.teacherId, taskId: s.lease.taskId }));
    if ('unavailable' in claimed) throw new Error('test runtime unavailable');
    const second = value(await s.tasks.finish({ ...claimed.lease, executionId: s.lease.executionId, status: 'partial' }));
    await prisma.conversationTurn.update({ where: { id: s.source.id }, data: { redactedAtTs: new Date() } });
    expect(await s.tasks.resume({ ...s.lease, expectedVersion: second.version })).toMatchObject({ ok: false, error: { field: 'memorySource' } });
  });

  it('invalidates derived assistant memory transitively while keeping independent user text', async () => {
    const s = await fixture();
    value(await s.tasks.finish({ ...s.lease, status: 'succeeded', reply: 'derived from retrieved source' }));
    const derived = await prisma.conversationTurn.findFirstOrThrow({ where: { executionId: s.lease.executionId, role: 'assistant' } });
    const derivedRef = [{ type: 'ConversationTurn', id: derived.id, version: conversationTurnSourceVersion(derived) }];
    expect(await sourceRefsCurrent(prisma, s.teacherId, derivedRef)).toBe(true);
    await prisma.conversationTurn.update({ where: { id: s.source.id }, data: { redactedAtTs: new Date() } });
    expect(await sourceRefsCurrent(prisma, s.teacherId, derivedRef)).toBe(false);
    const independent = await prisma.conversationTurn.findFirstOrThrow({ where: { executionId: s.lease.executionId, role: 'user' } });
    expect(await sourceRefsCurrent(prisma, s.teacherId, [{ type: 'ConversationTurn', id: independent.id,
      version: conversationTurnSourceVersion(independent) }])).toBe(true);
  });
});
