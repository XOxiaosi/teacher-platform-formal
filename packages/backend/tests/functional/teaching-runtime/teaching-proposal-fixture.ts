import { expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createTeachingTaskRuntimeRunner } from '../../../src/app/teaching-runtime/task-runtime-runner.js';
import type { TeachingRuntimeDriver } from '../../../src/app/teaching-runtime/runtime-driver.js';
import { createActionTokenSigner, createPendingActionService } from '../../../src/features/pending-action/index.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';
import { createConversationService } from '../../../src/features/conversation/index.js';
import { extractToolCallIds, toAgentTurnDtos } from '../../../src/app/routes/conversation-response.js';

export const cipher = createFieldCipher(loadEncryptionKey().key);
export const signer = createActionTokenSigner({ secret: 'synthetic-proposal-secret-at-least-32-characters' });

export async function setupProposal(prisma: PrismaClient) {
  const teacherId = `proposal-${randomUUID()}`;
  const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
  const conversation = await tasks.createConversation({ teacherId }); if (!conversation.ok) throw new Error('conversation');
  const conversationId = conversation.value.id;
  const students = await Promise.all(['合成甲', '合成乙', '合成丙', '合成丁'].map(name => prisma.student.create({ data: { teacherId, name, grade: '高一' } })));
  const conversations = createConversationService({ prisma, cipher });
  const pending = createPendingActionService({ prisma, cipher, actionTokenSigner: signer,
    conversationOwner: { getOwnedConversation: input => conversations.getConversation(input) } });
  const transaction = createConfirmationTransactionPort({ rawPrisma: prisma });
  const confirm = createConfirmPendingActionUseCase({ actionTokenSigner: signer, transaction });
  async function prepare(name = 'scheduling.prepare', args: unknown = { day: '2090-09-23', start: '10:00', end: '12:00',
    participants: [students[0].id], format: '一对一', location: '合成教室', recurrence: 'once' }, message = '准备已明确日期的课程与备忘') {
    const received = await tasks.receiveMessage({ teacherId, conversationId, clientRequestId: randomUUID(), message });
    if (!received.ok) throw new Error('receipt');
    const driver: TeachingRuntimeDriver = { availability: 'test', runtimeVersion: 'dsh-v1', async run(input) {
      const prepared = await input.tools.execute(name, args);
      if (!prepared.ok) return { ok: false, error: { ...prepared.error, retryable: false } };
      return { ok: true, value: { reply: '请逐项核对确认卡，尚未保存。', sessionRef: `synthetic:${input.taskId}`,
        status: 'waiting_input', checkpoint: null,
        cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 1, synthetic: true } } };
    } };
    const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks, driver, actionTokenSigner: signer });
    const result = await runner.run({ teacherId, taskId: received.value.task.id });
    return { result, taskId: received.value.task.id };
  }
  async function card() {
    const rows = await conversations.listConversationTurnsPage({ teacherId, conversationId }); if (!rows.ok) throw new Error('turns');
    const actions = await pending.listForConversationToolCalls({ teacherId, conversationId, toolCallIds: extractToolCallIds(rows.value.items) });
    if (!actions.ok) throw new Error('pending');
    const latestToolCallId = extractToolCallIds(rows.value.items).at(-1);
    const action = actions.value.find(item => item.pendingAction.toolCallId === latestToolCallId);
    if (!action) throw new Error('no confirmation card');
    const dtos = toAgentTurnDtos(rows.value.items, actions.value);
    expect(dtos.some(turn => turn.kind === 'confirmation')).toBe(true);
    return { action, input: { teacherId, pendingActionId: action.pendingAction.id, actionToken: action.actionToken } };
  }
  return { teacherId, students, prepare, card, confirm, transaction, pending, conversationId, conversations };
}

