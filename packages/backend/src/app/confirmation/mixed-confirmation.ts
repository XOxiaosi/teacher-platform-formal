import { Prisma, type PrismaClient } from '@prisma/client';
import { err, internalError, notFound, ok, validationError, type CommonError, type Result } from '@teacher-platform/contracts';
import { encryptFieldValue, encryptJsonFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { toPendingActionData } from '../../features/pending-action/pending-action-mapper.js';
import type { ConfirmableActionExecutor, ConfirmableActionRegistry, ConfirmationObjectReference } from './types.js';
import { hasMixedProposalCoverage } from './mixed-confirmation-coverage.js';

interface AssemblyOptions {
  getClient: () => Promise<PrismaClient>; cipher?: FieldCipher;
  teacherId: string; conversationId: string; taskId: string; executionId: string;
  leaseToken: string; leaseEpoch: number;
  requestedWrites: readonly string[];
}
interface AssemblyResult { pendingActionId: string; toolCallId: string; summary: string; status: 'pending_confirmation'; saved: false }
class AssemblyFailure extends Error { constructor(readonly result: Result<never, CommonError>) { super('mixed proposal assembly failed'); } }
const invalid = (message: string) => err(validationError(message, 'mixedConfirmation'));

/** Publishes exactly the proposals prepared by this execution, never inferred missing work. */
export async function assembleMixedConfirmation(options: AssemblyOptions): Promise<Result<AssemblyResult | null, CommonError>> {
  try {
    return await (await options.getClient()).$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "Conversation" WHERE id = ${options.conversationId} AND "teacherId" = ${options.teacherId} FOR UPDATE`);
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "TaskRuntime" WHERE id = ${options.taskId} AND "teacherId" = ${options.teacherId} FOR UPDATE`);
      const [{ now }] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
      const task = await tx.taskRuntime.findFirst({ where: { id: options.taskId, teacherId: options.teacherId,
        conversationId: options.conversationId, currentExecutionId: options.executionId, status: 'running',
        leaseToken: options.leaseToken, leaseEpoch: options.leaseEpoch, leaseExpiresAtTs: { gt: now } } });
      const conversation = await tx.conversation.findFirst({ where: { id: options.conversationId, teacherId: options.teacherId, status: 'active' } });
      if (!task || !conversation) throw new AssemblyFailure(err(notFound('当前组合任务已结束')));
      const toolCallId = `mixed:${options.executionId}`;
      const existing = await tx.pendingAction.findUnique({ where: { teacherId_toolCallId: { teacherId: options.teacherId, toolCallId } } });
      if (existing) {
        const action = toPendingActionData(existing, options.cipher);
        return ok({ pendingActionId: action.id, toolCallId, summary: action.afterSummary, status: 'pending_confirmation' as const, saved: false as const });
      }
      const children = await tx.pendingAction.findMany({ where: { teacherId: options.teacherId, conversationId: options.conversationId,
        batchTaskId: options.taskId, batchExecutionId: options.executionId, autoSaveOnly: false }, orderBy: [{ createdAtTs: 'asc' }, { id: 'asc' }], take: 33 });
      if (!children.length) return ok(null);
      if (children.length > 32 || children.some(child => child.status !== 'pending' || child.batchParentId || child.expiresAtTs <= now || child.actionName === 'assistant.batch'))
        throw new AssemblyFailure(invalid('组合提案已变化或过期，请重新整理'));
      const actions = children.map(child => toPendingActionData(child, options.cipher));
      if (!hasMixedProposalCoverage(actions, options.requestedWrites)) return ok(null);
      const summary = `本次安排（${actions.length}项）\n\n`
        + actions.map((action, index) => `${index + 1}. ${action.beforeSummary ? `原内容：${action.beforeSummary}\n变更后：` : ''}${action.afterSummary}`).join('\n\n');
      if (summary.length > 32_000) throw new AssemblyFailure(invalid('组合内容过长，请缩小本次范围'));
      const parent = await tx.pendingAction.create({ data: { teacherId: options.teacherId, conversationId: options.conversationId,
        toolCallId, actionName: 'assistant.batch', targetType: 'TeacherPreference', targetId: options.teacherId,
        parameters: encryptJsonFieldValue(options.cipher, { taskId: options.taskId, executionId: options.executionId, childIds: children.map(child => child.id) }),
        beforeSummary: null, afterSummary: encryptFieldValue(options.cipher, summary),
        expiresAtTs: new Date(Math.min(...children.map(child => child.expiresAtTs.getTime()))), createdAtTs: now, updatedAtTs: now } });
      const linked = await tx.pendingAction.updateMany({ where: { id: { in: children.map(child => child.id) }, teacherId: options.teacherId,
        batchTaskId: options.taskId, batchExecutionId: options.executionId, batchParentId: null, status: 'pending' }, data: { batchParentId: parent.id } });
      if (linked.count !== children.length) throw new AssemblyFailure(invalid('组合提案已变化'));
      const advanced = await tx.conversation.update({ where: { id: options.conversationId }, data: { nextEventSeq: { increment: 1 }, updatedAtTs: now } });
      await tx.conversationTurn.create({ data: { teacherId: options.teacherId, conversationId: options.conversationId,
        taskId: options.taskId, executionId: options.executionId, role: 'tool', seq: advanced.nextEventSeq,
        eventKey: `mixed-confirmation:${options.executionId}`, eventKind: 'mixed_confirmation_prepared',
        content: encryptFieldValue(options.cipher, summary), toolResults: encryptJsonFieldValue(options.cipher, { toolCallId }), createdAtTs: now } });
      return ok({ pendingActionId: parent.id, toolCallId, summary, status: 'pending_confirmation' as const, saved: false as const });
    });
  } catch (cause) { return cause instanceof AssemblyFailure ? cause.result : err(internalError('组合提案未能保存，请重新整理')); }
}

/** Runs inside the ordinary confirmation transaction; any child error rolls back all claims and writes. */
export function createMixedConfirmationExecutor(tx: Prisma.TransactionClient, cipher: FieldCipher | undefined,
  registry: () => ConfirmableActionRegistry): ConfirmableActionExecutor {
  return { async execute(input) {
    const value = input.parameters as { taskId?: unknown; executionId?: unknown; childIds?: unknown } | null;
    if (!value || typeof value.taskId !== 'string' || typeof value.executionId !== 'string' || !Array.isArray(value.childIds)
      || value.childIds.length < 1 || value.childIds.length > 32 || value.childIds.some(id => typeof id !== 'string')
      || new Set(value.childIds).size !== value.childIds.length || input.target.type !== 'TeacherPreference' || input.target.id !== input.teacherId)
      return invalid('组合确认内容无效');
    const parent = await tx.pendingAction.findFirst({ where: { id: input.pendingActionId, teacherId: input.teacherId, actionName: 'assistant.batch', status: 'executing' } });
    if (!parent) return err(notFound('组合确认不存在'));
    const task = await tx.taskRuntime.findFirst({ where: { id: value.taskId, teacherId: input.teacherId, conversationId: parent.conversationId } });
    const execution = await tx.agentExecution.findFirst({ where: { id: value.executionId, teacherId: input.teacherId, taskId: value.taskId, conversationId: parent.conversationId } });
    if (!task || !execution) return err(notFound('组合任务不存在'));
    const childIds = value.childIds as string[];
    const rows = await tx.pendingAction.findMany({ where: { batchParentId: parent.id, teacherId: input.teacherId, conversationId: parent.conversationId,
      batchTaskId: value.taskId, batchExecutionId: value.executionId } });
    if (rows.length !== childIds.length || rows.some(row => !childIds.includes(row.id) || row.actionName === 'assistant.batch')) return invalid('组合操作不完整');
    const [{ now }] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
    const summaries: string[] = []; const references: ConfirmationObjectReference[] = [];
    for (const id of childIds) {
      const row = rows.find(child => child.id === id)!;
      const claimed = await tx.pendingAction.updateMany({ where: { id, teacherId: input.teacherId, batchParentId: parent.id,
        status: 'pending', expiresAtTs: { gt: now } }, data: { status: 'executing', updatedAtTs: now } });
      if (claimed.count !== 1) return invalid('组合中的操作已过期或变化，未保存任何一项');
      const action = toPendingActionData(row, cipher);
      const executor = registry().get(action.actionName);
      if (!executor.ok) return executor;
      const result = await executor.value.execute({ pendingActionId: id, teacherId: input.teacherId,
        target: { type: action.targetType, id: action.targetId }, parameters: action.parameters });
      if (!result.ok) return result;
      summaries.push(result.value.summary); references.push(...result.value.references);
      await tx.pendingAction.update({ where: { id }, data: { status: 'consumed', consumedAtTs: now, updatedAtTs: now } });
    }
    return ok({ summary: `已一起保存 ${summaries.length} 项操作。\n${summaries.join('\n')}`, references });
  } };
}
