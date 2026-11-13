import { captureBusiness, writeReversibleReceipt } from './reversible-write.js';
import type { Prisma } from '@prisma/client';
import { err, internalError, ok } from '@teacher-platform/contracts';
import type { PendingActionData } from '../../features/pending-action/index.js';
import { createChangelogService, runWithAutomaticChangelogSuppressed } from '../../shared/changelog/index.js';
import { decryptJsonFieldValue, encryptFieldValue, encryptJsonFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { createDatabaseConfirmableActionRegistry } from '../confirmation/database-confirmable-action-registry.js';
import type { DeferredIntentOptions, DeferredIntentPlan } from './deferred-intent.js';
import { object } from './deferred-intent-format.js';

/** The request transaction owns the claim, business writes, audit and durable receipt. */
export function executeDirectIntent(tx: Prisma.TransactionClient, options: DeferredIntentOptions,
  action: PendingActionData, plan: DeferredIntentPlan, now: Date) {
  // Single-database deployments can supply a client with an automatic audit
  // extension. Only the explicit audits on this transaction may commit here.
  return runWithAutomaticChangelogSuppressed(async () => {
    await tx.pendingAction.update({ where: { id: action.id }, data: { status: 'executing',
      batchTaskId: options.taskId, batchExecutionId: options.executionId, autoSaveOnly: true, updatedAtTs: now } });
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${options.teacherId}))::text`;
    const before = await captureBusiness(tx, options.teacherId);
    const executor = createDatabaseConfirmableActionRegistry(tx, { cipher: options.cipher, sourceAccess: options.sourceAccess }).get('assistant.intent');
    if (!executor.ok) return executor;
    const result = await executor.value.execute({ pendingActionId: action.id, teacherId: options.teacherId,
      target: { type: action.targetType, id: action.targetId }, parameters: plan, executionSource: 'agent-autosave' });
    if (!result.ok) return result;
    const audit = await createChangelogService(tx, options.cipher).recordChange({ teacherId: options.teacherId,
      module: 'assistant-auto-save', action: 'create', targetType: action.targetType, targetId: action.targetId,
      before: null, after: { toolName: plan.toolName, sourceTurnId: plan.sourceTurnId, taskId: plan.taskId,
        pendingActionId: action.id, references: result.value.references }, source: 'agent-autosave' });
    if (!audit.ok) return audit;
    const receipt = await writeReversibleReceipt(tx, options.cipher, { teacherId: options.teacherId, requestKey: action.id, summary: result.value.summary, before, now });
    result.value.summary = receipt.summary;
    const saved = { writeId: receipt.writeId, pendingActionId: action.id, toolCallId: action.toolCallId, toolName: plan.toolName,
      status: 'saved', saved: true, executionSource: 'agent-autosave', ...result.value };
    await tx.pendingAction.update({ where: { id: action.id }, data: { status: 'consumed', consumedAtTs: now,
      updatedAtTs: now, afterSummary: encryptFieldValue(options.cipher, result.value.summary) } });
    await tx.conversationTurn.create({ data: { conversationId: options.conversationId, teacherId: options.teacherId,
      taskId: options.taskId, executionId: options.executionId, role: 'tool', eventKey: `agent-autosave:${action.id}`,
      eventKind: 'agent_auto_save_receipt', content: encryptFieldValue(options.cipher, result.value.summary),
      toolResults: encryptJsonFieldValue(options.cipher, saved), createdAtTs: now } });
    return ok(saved);
  });
}

export async function readDirectIntentReceipt(tx: Prisma.TransactionClient, cipher: FieldCipher, action: PendingActionData) {
  const write = await tx.aiWriteReceipt.findUnique({ where: { teacherId_requestKey: { teacherId: action.teacherId, requestKey: action.id } } });
  if (write?.undoneAtTs) return ok({ saved: false, status: 'undone', summary: '这次写入已撤回，未重复执行', writeId: write.id });
  const receipt = await tx.conversationTurn.findFirst({ where: { teacherId: action.teacherId,
    conversationId: action.conversationId, eventKey: `agent-autosave:${action.id}`, eventKind: 'agent_auto_save_receipt' } });
  const saved = receipt && decryptJsonFieldValue(cipher, receipt.toolResults);
  return object(saved) && saved.saved === true && saved.pendingActionId === action.id
    && saved.executionSource === 'agent-autosave' && typeof saved.summary === 'string' && Array.isArray(saved.references)
    ? ok(saved) : err(internalError('已执行操作的保存回执暂不可回读，请查询正式资料；未重复执行'));
}
