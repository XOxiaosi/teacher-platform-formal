import { expect } from 'vitest';
import { AUTO_SAVE_ACTIONS } from '../../../src/app/teaching-runtime/teaching-write-policy.js';
import { createHash, randomUUID } from 'node:crypto';
import { ok } from '@teacher-platform/contracts';
import type { PrismaClient } from '@prisma/client';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createToolRegistry } from '../../../src/shared/tool-registry/tool-registry.js';
import { registerTeachingProposals } from '../../../src/app/teaching-runtime/teaching-proposals.js';
import { runWithMixedProposalScope } from '../../../src/features/pending-action/mixed-proposal-scope.js';
import { assembleMixedConfirmation } from '../../../src/app/confirmation/mixed-confirmation.js';
import { createActionTokenSigner, createPendingActionService } from '../../../src/features/pending-action/index.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';
import { createConversationService } from '../../../src/features/conversation/index.js';
import { extractToolCallIds, toAgentTurnDtos } from '../../../src/app/routes/conversation-response.js';
import { toPendingActionData } from '../../../src/features/pending-action/pending-action-mapper.js';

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
    participants: [students[0].id], format: '一对一', location: '合成教室', recurrence: 'once' }, message = '准备已明确日期的课程') {
    // These are domain prepare/executor compatibility tests. The production
    // runner's deferred-intent boundary has its own actual-protocol PG tests.
    if (Object.hasOwn(AUTO_SAVE_ACTIONS, name)) {
      const intent: Record<string, string> = { 'memos.prepare': '添加备忘', 'students.records.capture.prepare': '记录学生教学记录', 'students.updateProfile.prepare': '修改学生资料', 'students.updateStatus.prepare': '暂停学生', 'memos.updateStatus.prepare': '完成备忘', 'feedback.draft.create.prepare': '生成家长反馈', 'feedback.updateContent.prepare': '修改家长反馈', 'feedback.updateStatus.prepare': '家长反馈标记已发送', 'memos.update.prepare': '修改备忘', 'lessons.updateRecord.prepare': '修改课后记录' };
      message = (intent[name] ?? message) + '；另外安排一节课程';
    }
    const received = await tasks.receiveMessage({ teacherId, conversationId, clientRequestId: randomUUID(), message });
    if (!received.ok) throw new Error('receipt');
    const taskId = received.value.task.id;
    const claimed = await tasks.claim({ teacherId, taskId });
    if (!claimed.ok || 'unavailable' in claimed.value) throw new Error('domain fixture lease');
    const executionId = received.value.receipt.executionId;
    const scope = { ...claimed.value.lease, teacherId, conversationId, taskId, executionId, cipher, getClient: async () => prisma };
    const registry = createToolRegistry();
    registerTeachingProposals(registry, { getClient: async () => prisma, teacherId, conversationId, cipher, signer });
    const mixed = Object.hasOwn(AUTO_SAVE_ACTIONS, name);
    const execute = async (toolName: string, input: unknown) => {
      const fingerprint = createHash('sha256').update(JSON.stringify({ toolName, input })).digest('hex');
      const step = { ...claimed.value.lease, executionId, stepKey: `domain:${executionId}:${toolName}:${fingerprint}`, inputFingerprint: fingerprint };
      const opened = await tasks.prepareStep({ ...step, kind: 'query', sourceRefs: [] });
      if (!opened.ok) return opened;
      const work = () => registry.execute(toolName, input, { teacherId });
      const result = await (mixed ? runWithMixedProposalScope(scope, work) : work());
      if (!result.ok) return result;
      const completed = await tasks.completeStep({ ...step, result: result.value, sourceRefs: [] });
      return completed.ok ? result : completed;
    };
    const prepared = await execute(name, args);
    if (!prepared.ok) return { result: prepared, taskId };
    if (mixed) {
      const schedule = await execute('scheduling.prepare', { day: '2095-09-23', start: '10:00', end: '12:00',
        participants: [students[3].id], format: '一对一', location: '合成教室', recurrence: 'once' });
      if (!schedule.ok) return { result: schedule, taskId };
      const combined = await assembleMixedConfirmation({ ...scope, requestedWrites: [name, 'scheduling.prepare'] });
      if (!combined.ok) return { result: combined, taskId };
      if (!combined.value) throw new Error('domain fixture did not assemble its complete pair');
    }
    const finished = await tasks.finish({ ...claimed.value.lease, executionId, status: 'succeeded', reply: '领域确认草稿已准备，尚未保存。' });
    return { result: finished.ok ? ok({ status: 'succeeded', executionId }) : finished, taskId };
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
    const preparedActions = action.pendingAction.actionName === 'assistant.batch'
      ? (await prisma.pendingAction.findMany({ where: { teacherId, conversationId, batchParentId: action.pendingAction.id }, orderBy: { createdAtTs: 'asc' } }))
        .map(row => toPendingActionData(row, cipher)) : [action.pendingAction];
    return { action, preparedActions, input: { teacherId, pendingActionId: action.pendingAction.id, actionToken: action.actionToken } };
  }
  return { teacherId, students, prepare, card, confirm, transaction, pending, conversationId, conversations };
}

