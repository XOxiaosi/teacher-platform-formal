import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createToolRegistry } from '../../../src/shared/tool-registry/index.js';
import { deferredIntentRegistry } from '../../../src/app/teaching-runtime/deferred-intent.js';
import { registerTeachingProposals } from '../../../src/app/teaching-runtime/teaching-proposals.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';
import { conversationTurnSourceVersion } from '../../../src/features/teaching-tasks/teaching-task-sources.js';
import type { CommonError, Result } from '@teacher-platform/contracts';
let database: IsolatedPostgres;
let prisma: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: 'synthetic-memory-confirmation-at-least-32' });
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });
function value<T>(result: Result<T, CommonError>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}

it('refuses an already displayed intent after retrieved history was deleted, without business writes or model reruns', async () => {
  const teacherId = randomUUID();
  const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
  const conversation = value(await tasks.createConversation({ teacherId }));
  const historical = await prisma.conversationTurn.create({ data: { teacherId, conversationId: conversation.id,
    role: 'user', content: cipher.encrypt('合成记忆：下周备课'), seq: 0 } });
  const received = value(await tasks.receiveMessage({ teacherId, conversationId: conversation.id,
    clientRequestId: randomUUID(), message: '把刚才的内容记为备忘' }));
  const claimed = value(await tasks.claim({ teacherId, taskId: received.task.id }));
  if ('unavailable' in claimed) throw new Error('synthetic runtime unavailable');
  const executionId = received.receipt.executionId;
  const lease = { ...claimed.lease, executionId };
  const query = { ...lease, stepKey: `query:${executionId}:conversation.memory.search:fixture`, kind: 'query' as const, inputFingerprint: 'fixture' };
  value(await tasks.prepareStep(query));
  const ref = { type: 'ConversationTurn', id: historical.id, version: conversationTurnSourceVersion(historical) };
  value(await tasks.completeStep({ ...query, sourceRefs: [ref], result: { items: [{ id: historical.id,
    sourceVersion: ref.version, content: '合成记忆：下周备课' }] } }));
  const registry = createToolRegistry();
  const options = { ...lease, getClient: async () => prisma, conversationId: conversation.id, cipher, signer,
    sourceTurnId: received.receipt.userTurnId };
  registerTeachingProposals(deferredIntentRegistry(registry, options), { ...options, deferIntent: true });
  const card = value(await registry.execute('memos.prepare', { title: '下周备课', content: '合成记忆内容' }, { teacherId })) as { pendingActionId: string };
  value(await tasks.finish({ ...lease, status: 'succeeded', reply: '请确认备忘意图' }));
  await prisma.conversationTurn.update({ where: { id: historical.id }, data: { redactedAtTs: new Date() } });
  const actionToken = value(signer.sign(card.pendingActionId));
  const result = await createConfirmPendingActionUseCase({ actionTokenSigner: signer,
    transaction: createConfirmationTransactionPort({ rawPrisma: prisma, cipher }) }).confirm({ teacherId,
    pendingActionId: card.pendingActionId, actionToken });
  expect(result.ok).toBe(false);
  expect(await prisma.memo.count({ where: { teacherId } })).toBe(0);
  expect(await prisma.pendingAction.findUnique({ where: { id: card.pendingActionId } })).not.toMatchObject({ status: 'consumed' });
});
