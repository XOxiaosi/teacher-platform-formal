import { Prisma } from '@prisma/client';
import { decryptJsonFieldValue, encryptFieldValue, encryptJsonFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';

const REDACTED = '教学记录已删除，相关意图内容已移除。';
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const RECORD_ACTIONS: Record<string, string> = {
  'students.records.capture.prepare': 'students.records.capture',
  'communications.create.prepare': 'communications.create',
  'materials.candidates.archive.prepare': 'materials.candidate.update',
};

interface IntentSource { conversationId: string; taskId: string; executionId: string; sourceTurnId: string }

async function redactIntentSource(tx: Prisma.TransactionClient, teacherId: string, source: IntentSource,
  cipher: FieldCipher | undefined, at: Date) {
  await tx.conversationTurn.updateMany({ where: { teacherId, conversationId: source.conversationId,
    OR: [{ id: source.sourceTurnId }, { executionId: source.executionId,
      OR: [{ eventKind: null }, { eventKind: { not: 'pending_action_confirmation_result' } }] }] },
    data: { content: encryptFieldValue(cipher, REDACTED), toolCalls: Prisma.DbNull, toolResults: Prisma.DbNull,
      audioFileRef: null, mediaAssetIds: [], redactedAtTs: at, invalidatedAtTs: at } });
  await tx.agentExecution.updateMany({ where: { id: source.executionId, teacherId, conversationId: source.conversationId },
    data: { reply: encryptFieldValue(cipher, REDACTED), error: Prisma.DbNull, updatedAtTs: at } });
  await tx.stepReceipt.updateMany({ where: { teacherId, taskId: source.taskId, executionId: source.executionId },
    data: { resultRef: Prisma.DbNull, error: Prisma.DbNull, sourceRefs: [], status: 'invalidated', updatedAtTs: at } });
  await tx.taskRuntime.updateMany({ where: { id: source.taskId, teacherId, conversationId: source.conversationId },
    data: { title: encryptFieldValue(cipher, REDACTED), dshSessionRef: null, dshCheckpoint: Prisma.DbNull,
      lastError: Prisma.DbNull, contextEpoch: { increment: 1 }, version: { increment: 1 }, updatedAtTs: at } });
  await tx.taskRuntime.updateMany({ where: { id: source.taskId, teacherId, currentExecutionId: source.executionId,
    status: { in: ['queued', 'running', 'waiting_input'] } }, data: { status: 'cancelled',
    leaseToken: null, leaseExpiresAtTs: null, leaseEpoch: { increment: 1 }, updatedAtTs: at } });
  // This derived cache may quote the erased turn; independent turns stay intact.
  await tx.conversation.updateMany({ where: { id: source.conversationId, teacherId }, data: { summary: null } });
}

/** The formal receipt binds a record to its exact intent; names and free text never establish this link. */
export async function redactDeferredIntentReceipts(tx: Prisma.TransactionClient, teacherId: string,
  recordIds: ReadonlySet<string>, cipher: FieldCipher | undefined, at: Date): Promise<void> {
  if (!recordIds.size) return;
  const receipts = await tx.conversationTurn.findMany({ where: { teacherId, eventKind: 'pending_action_confirmation_result' },
    select: { id: true, conversationId: true, eventKey: true, toolResults: true } });
  for (const receipt of receipts) {
    const payload = decryptJsonFieldValue(cipher, receipt.toolResults);
    if (!object(payload) || typeof payload.pendingActionId !== 'string' || !object(payload.result)
      || !Array.isArray(payload.result.references) || receipt.eventKey !== `pending-action-result:${payload.pendingActionId}`) continue;
    const linkedIds = payload.result.references.flatMap(ref => object(ref) && ref.type === 'StudentRecord'
      && typeof ref.id === 'string' && recordIds.has(ref.id) ? [ref.id] : []);
    if (!linkedIds.length) continue;
    const parent = await tx.pendingAction.findFirst({ where: { id: payload.pendingActionId, teacherId,
      conversationId: receipt.conversationId, actionName: 'assistant.intent', status: 'consumed' } });
    if (!parent) continue;
    const plan = decryptJsonFieldValue(cipher, parent.parameters);
    if (!object(plan) || typeof plan.toolName !== 'string' || !Object.hasOwn(RECORD_ACTIONS, plan.toolName) || !object(plan.args)
      || typeof plan.args.studentId !== 'string' || typeof plan.sourceTurnId !== 'string'
      || typeof plan.executionId !== 'string' || typeof plan.taskId !== 'string') continue;
    const studentId = plan.args.studentId;
    const records = await tx.studentRecord.findMany({ where: { teacherId, id: { in: linkedIds }, studentId }, select: { id: true } });
    if (records.length !== linkedIds.length) throw new Error('Record intent deletion ownership mismatch');
    const children = await tx.pendingAction.findMany({ where: { teacherId, conversationId: parent.conversationId,
      batchParentId: parent.id, actionName: RECORD_ACTIONS[plan.toolName],
      status: 'consumed' }, select: { id: true } });
    const execution = await tx.agentExecution.findFirst({ where: { id: plan.executionId, teacherId,
      taskId: plan.taskId, conversationId: parent.conversationId, userTurnId: plan.sourceTurnId }, select: { id: true } });
    if (!execution) throw new Error('Record intent deletion source mismatch');

    // Lock the same conversation/task boundary as the runner before invalidating
    // its source and checkpoint. No late model result can restore erased content.
    await tx.$queryRaw`SELECT id FROM "Conversation" WHERE id = ${parent.conversationId} AND "teacherId" = ${teacherId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "TaskRuntime" WHERE id = ${plan.taskId} AND "teacherId" = ${teacherId} FOR UPDATE`;
    const related = await tx.pendingAction.findMany({ where: { teacherId, conversationId: parent.conversationId,
      actionName: 'assistant.intent' }, select: { id: true, parameters: true, status: true } });
    const revisions = related.filter(row => {
      const previous = decryptJsonFieldValue(cipher, row.parameters);
      return row.status !== 'consumed' && object(previous) && previous.toolName === plan.toolName && previous.sourceTurnId === plan.sourceTurnId
        && previous.taskId === plan.taskId && object(previous.args) && previous.args.studentId === studentId;
    });
    const actionIds = [parent.id, ...children.map(row => row.id), ...revisions.map(row => row.id)];
    await tx.pendingAction.updateMany({ where: { teacherId, id: { in: actionIds } }, data: {
      parameters: encryptJsonFieldValue(cipher, { redacted: true, reason: 'record_deleted' }) as Prisma.InputJsonValue,
      beforeSummary: null, afterSummary: encryptFieldValue(cipher, REDACTED), updatedAtTs: at,
    } });
    await tx.pendingAction.updateMany({ where: { teacherId, id: { in: actionIds }, status: 'pending' },
      data: { status: 'cancelled', cancelledAtTs: at } });
    await redactIntentSource(tx, teacherId, { conversationId: parent.conversationId, taskId: plan.taskId,
      executionId: execution.id, sourceTurnId: plan.sourceTurnId }, cipher, at);
    await tx.conversationTurn.update({ where: { id: receipt.id }, data: { content: encryptFieldValue(cipher, REDACTED),
      toolResults: encryptJsonFieldValue(cipher, { ...payload, result: { summary: REDACTED, references: [] } }) as Prisma.InputJsonValue } });
  }

  // An unconfirmed feedback proposal is a duplicate draft, not durable feedback
  // history. Its explicit recordIds, never similarity of names/text, bind it.
  const drafts = await tx.pendingAction.findMany({ where: { teacherId, actionName: 'assistant.intent',
    status: { in: ['pending', 'cancelled', 'expired'] } }, select: { id: true, conversationId: true, parameters: true } });
  for (const draft of drafts) {
    const plan = decryptJsonFieldValue(cipher, draft.parameters);
    if (!object(plan) || plan.toolName !== 'feedback.draft.create.prepare' || !object(plan.args)
      || !Array.isArray(plan.args.recordIds) || typeof plan.args.studentId !== 'string'
      || typeof plan.taskId !== 'string' || typeof plan.executionId !== 'string' || typeof plan.sourceTurnId !== 'string') continue;
    const linkedIds = [...new Set(plan.args.recordIds.filter((id): id is string => typeof id === 'string' && recordIds.has(id)))];
    if (!linkedIds.length) continue;
    const owned = await tx.studentRecord.count({ where: { teacherId, studentId: plan.args.studentId, id: { in: linkedIds } } });
    if (owned !== linkedIds.length) continue;
    await tx.$queryRaw`SELECT id FROM "Conversation" WHERE id = ${draft.conversationId} AND "teacherId" = ${teacherId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "TaskRuntime" WHERE id = ${plan.taskId} AND "teacherId" = ${teacherId} FOR UPDATE`;
    const execution = await tx.agentExecution.findFirst({ where: { id: plan.executionId, teacherId,
      conversationId: draft.conversationId, taskId: plan.taskId, userTurnId: plan.sourceTurnId }, select: { id: true } });
    if (!execution) throw new Error('Feedback intent deletion source mismatch');
    const changed = await tx.pendingAction.updateMany({ where: { id: draft.id, teacherId, conversationId: draft.conversationId,
      status: { in: ['pending', 'cancelled', 'expired'] } }, data: { status: 'cancelled', cancelledAtTs: at, updatedAtTs: at,
      parameters: encryptJsonFieldValue(cipher, { redacted: true, reason: 'record_deleted' }) as Prisma.InputJsonValue,
      beforeSummary: null, afterSummary: encryptFieldValue(cipher, REDACTED) } });
    if (changed.count !== 1) continue;
    await redactIntentSource(tx, teacherId, { conversationId: draft.conversationId, taskId: plan.taskId,
      executionId: execution.id, sourceTurnId: plan.sourceTurnId }, cipher, at);
  }
}
