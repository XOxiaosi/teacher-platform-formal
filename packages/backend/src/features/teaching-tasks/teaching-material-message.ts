import { createHash } from 'node:crypto';
import { err, internalError, notFound, ok, validationError, versionConflict } from '@teacher-platform/contracts';
import { taskDto } from './teaching-task-reader.js';
import { REQUEST_ID, type createTaskContext } from './teaching-task-context.js';
import type { TeachingTaskService } from './types.js';

/** Stores unrecognized media and a truthful platform notice without scheduling a model call. */
export function createMaterialMessageRecorder(context: ReturnType<typeof createTaskContext>): TeachingTaskService['recordMaterialMessage'] {
  return async input => {
    const blocked = context.writable();
    if (blocked) return blocked;
    if (!REQUEST_ID.test(input.clientRequestId) || !input.message.trim() || !input.reply.trim()
      || !Array.isArray(input.assetIds) || input.assetIds.some(id => typeof id !== 'string' || !id.trim())) {
      return err(validationError('材料消息、说明和提交标识不合法', 'message'));
    }
    const assetIds = [...new Set(input.assetIds)].sort();
    const requestFingerprint = createHash('sha256').update(JSON.stringify([
      'teaching-material-v1', input.conversationId, input.message, input.reply, assetIds,
    ])).digest('hex');
    const db = await context.getClient();
    try {
      return await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`teaching-material:${input.teacherId}:${input.clientRequestId}`}, 0))`;
        await context.lockConversation(tx, input.conversationId);
        const conversation = await tx.conversation.findFirst({ where: {
          id: input.conversationId, teacherId: input.teacherId, status: 'active', runtimeOwner: 'dsh-v1',
        } });
        if (!conversation) return err(notFound('可继续的教学会话不存在'));
        const existing = await tx.agentExecution.findUnique({ where: {
          teacherId_clientRequestId: { teacherId: input.teacherId, clientRequestId: input.clientRequestId },
        }, include: { task: true } });
        if (existing) {
          if (existing.requestFingerprint !== requestFingerprint || !existing.task || !existing.userTurnId) return err(versionConflict());
          return ok({ task: taskDto(existing.task, context.cipher, context.availability), replayed: true,
            receipt: { executionId: existing.id, userTurnId: existing.userTurnId,
              clientRequestId: existing.clientRequestId, receivedAt: existing.createdAtTs.toISOString() } });
        }
        await tx.$queryRaw`SELECT "id" FROM "MediaAsset" WHERE "teacherId" = ${input.teacherId} AND "id" = ANY(${assetIds}) ORDER BY "id" FOR UPDATE`;
        const owned = await tx.mediaAsset.count({ where: { id: { in: assetIds }, teacherId: input.teacherId,
          scanStatus: { not: 'infected' }, orphanStatus: { not: 'redacted' } } });
        if (owned !== assetIds.length) return err(notFound('材料不存在或不可读取'));
        const clock = await context.now(tx);
        if (!clock.ok) return clock;
        const at = clock.value;
        const execution = await tx.agentExecution.create({ data: {
          teacherId: input.teacherId, conversationId: input.conversationId, clientRequestId: input.clientRequestId,
          requestFingerprint, status: 'waiting_input', stage: 'conversation', completedToolCallIds: [],
          startedAtTs: at, createdAtTs: at, updatedAtTs: at,
        } });
        const task = await tx.taskRuntime.create({ data: {
          teacherId: input.teacherId, conversationId: input.conversationId, originExecutionId: execution.id,
          currentExecutionId: execution.id, status: 'waiting_input', runtimeVersion: context.runtimeVersion,
          contextEpoch: 0, version: 1, leaseEpoch: 0, attemptCount: 0, createdAtTs: at, updatedAtTs: at,
        } });
        const userTurn = await context.event(tx, input.conversationId, input.teacherId, task.id, execution.id,
          'message_received', `execution:${execution.id}:received`, 'user', input.message, { materialAssetIds: assetIds }, at);
        await tx.conversationTurn.update({ where: { id: userTurn.id }, data: { mediaAssetIds: assetIds } });
        await tx.agentExecution.update({ where: { id: execution.id }, data: { taskId: task.id, userTurnId: userTurn.id } });
        await context.event(tx, input.conversationId, input.teacherId, task.id, execution.id,
          'assistant_message', `execution:${execution.id}:material-notice`, 'assistant', input.reply, null, at);
        return ok({ task: taskDto(task, context.cipher, context.availability), replayed: false,
          receipt: { executionId: execution.id, userTurnId: userTurn.id,
            clientRequestId: input.clientRequestId, receivedAt: at.toISOString() } });
      });
    } catch {
      return err(internalError('材料消息尚未保存，请使用相同提交标识重试'));
    }
  };
}
