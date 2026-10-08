import { expect } from 'vitest';
import { AUTO_SAVE_ACTIONS } from '../../../src/app/teaching-runtime/teaching-write-policy.js';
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
    // These legacy executor tests explicitly exercise a mixed request's confirmation branch.
    // Pure low-risk autosave is covered independently in teaching-auto-save.test.ts.
    if (Object.hasOwn(AUTO_SAVE_ACTIONS, name)) {
      const intent: Record<string, string> = { 'memos.prepare': '添加备忘', 'students.records.capture.prepare': '记录学生教学记录', 'students.updateProfile.prepare': '修改学生资料', 'students.updateStatus.prepare': '暂停学生', 'memos.updateStatus.prepare': '完成备忘', 'feedback.draft.create.prepare': '生成家长反馈', 'feedback.updateContent.prepare': '修改家长反馈', 'feedback.updateStatus.prepare': '家长反馈标记已发送', 'memos.update.prepare': '修改备忘', 'lessons.updateRecord.prepare': '修改课后记录' };
      message = (intent[name] ?? message) + '；另外安排一节课程';
    }
    const received = await tasks.receiveMessage({ teacherId, conversationId, clientRequestId: randomUUID(), message });
    if (!received.ok) throw new Error('receipt');
    const driver: TeachingRuntimeDriver = { availability: 'test', runtimeVersion: 'dsh-v1', async run(input) {
      const prepared = await input.tools.execute(name, args);
      if (!prepared.ok) return { ok: false, error: { ...prepared.error, retryable: false } };
      if (Object.hasOwn(AUTO_SAVE_ACTIONS, name)) {
        const schedule = await input.tools.execute('scheduling.prepare', { day: '2095-09-23', start: '10:00', end: '12:00',
          participants: [students[3].id], format: '一对一', location: '合成教室', recurrence: 'once' });
        if (!schedule.ok) return { ok: false, error: { ...schedule.error, retryable: false } };
      }
      return { ok: true, value: { reply: '请逐项核对确认卡，尚未保存。', sessionRef: `synthetic:${input.taskId}`,
        status: 'succeeded', checkpoint: null,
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
    const preparedActions = action.pendingAction.actionName === 'assistant.batch'
      ? (await prisma.pendingAction.findMany({ where: { teacherId, conversationId, batchParentId: action.pendingAction.id }, orderBy: { createdAtTs: 'asc' } }))
        .map(row => toPendingActionData(row, cipher)) : [action.pendingAction];
    return { action, preparedActions, input: { teacherId, pendingActionId: action.pendingAction.id, actionToken: action.actionToken } };
  }
  return { teacherId, students, prepare, card, confirm, transaction, pending, conversationId, conversations };
}

