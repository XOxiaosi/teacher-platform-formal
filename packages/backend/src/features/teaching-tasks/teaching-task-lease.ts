import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient, type TaskRuntime } from '@prisma/client';
import { err, internalError, notFound, ok, validationError, versionConflict, type CommonError, type Result } from '@teacher-platform/contracts';
import { decryptJsonFieldValue, encryptFieldValue, encryptJsonFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { memorySourcesCurrent } from './teaching-task-sources.js';
import { taskDto } from './teaching-task-reader.js';
import type { RuntimeAvailability, TaskError, TeachingTaskLease, TeachingTaskService, TeachingSourceAccess } from './types.js';

type Options = { getClient: () => Promise<PrismaClient>; cipher?: FieldCipher; availability: RuntimeAvailability; leaseMs: number; sourceAccess?: TeachingSourceAccess };
type Locked = { task: TaskRuntime; at: Date; uncertain: boolean };
class TaskFailure extends Error {
  constructor(readonly detail: CommonError) { super(detail.message); }
}
class MemorySourceFailure extends TaskFailure {
  constructor(readonly task: TaskRuntime, readonly at: Date) {
    super(validationError('历史记忆来源已删除或更改，请发送新消息重新处理', 'memorySource'));
  }
}
const conflict = (field: string): never => { throw new TaskFailure({ ...versionConflict(), field }); };

async function lockOwned(tx: Prisma.TransactionClient, input: { taskId: string; teacherId: string }, sourceAccess?: TeachingSourceAccess): Promise<Locked> {
  const target = await tx.taskRuntime.findFirst({ where: { id: input.taskId, teacherId: input.teacherId } });
  if (!target) throw new TaskFailure(notFound('教学任务不存在'));
  await tx.$queryRaw(Prisma.sql`SELECT id FROM "Conversation" WHERE id = ${target.conversationId} AND "teacherId" = ${input.teacherId} FOR UPDATE`);
  await tx.$queryRaw(Prisma.sql`SELECT id FROM "TaskRuntime" WHERE id = ${input.taskId} AND "teacherId" = ${input.teacherId} FOR UPDATE`);
  const rows = await tx.$queryRaw<Array<{ now: Date }>>(Prisma.sql`SELECT clock_timestamp() AS "now"`);
  const at = rows[0]?.now;
  if (!(at instanceof Date) || !Number.isFinite(at.getTime())) throw new TaskFailure(internalError('数据库可信时间不可用'));
  const conversation = await tx.conversation.findFirst({ where: { id: target.conversationId, teacherId: input.teacherId, status: 'active', runtimeOwner: 'dsh-v1' } });
  if (!conversation) conflict('conversationId');
  const task = await tx.taskRuntime.findFirst({ where: { id: input.taskId, teacherId: input.teacherId, conversationId: target.conversationId } });
  if (!task) throw new TaskFailure(notFound('教学任务不存在'));
  if (task.currentExecutionId && !(await memorySourcesCurrent(tx, input.teacherId, task.currentExecutionId, sourceAccess))) {
    throw new MemorySourceFailure(task, at);
  }
  const uncertain = await tx.stepReceipt.count({ where: { taskId: task.id, teacherId: input.teacherId, status: 'uncertain' } }) > 0;
  return { task, at, uncertain };
}

function assertLease({ task, at }: Locked, input: TeachingTaskLease): void {
  if (task.status !== 'running' || task.leaseToken !== input.leaseToken || task.leaseEpoch !== input.leaseEpoch
    || !task.leaseExpiresAtTs || task.leaseExpiresAtTs <= at) conflict('lease');
}

async function assertExecution(tx: Prisma.TransactionClient, task: TaskRuntime, executionId: string): Promise<void> {
  if (task.currentExecutionId !== executionId) conflict('executionId');
  const execution = await tx.agentExecution.findFirst({ where: { id: executionId, taskId: task.id, teacherId: task.teacherId, conversationId: task.conversationId } });
  if (!execution) conflict('executionId');
}

function cleanError(error: TaskError): TaskError {
  return { code: error.code, message: error.message, retryable: error.retryable };
}

function budgetDisplayError(error: TaskError): TaskError | null {
  const messages: Record<string, string> = {
    DSH_BUDGET_INPUT_TOO_LARGE: '本次教学资料超出单次 AI 输入范围，请缩小范围后重试；原文未被截断',
    DSH_BUDGET_TEXT_ONLY: '本次 AI 调用的内容或模型配置无法核验，已停止调用',
    DSH_BUDGET_UNCONFIGURED: '教学 AI 额度尚未配置，已保存资料仍可使用',
    DSH_BUDGET_CHANGED: '教学 AI 配置已更新，请重新发起任务',
    DSH_BUDGET_UNAVAILABLE: '教学 AI 额度当前无法用于新调用，请核对额度与待结算用量；已保存资料仍可使用',
    DSH_EXECUTION_LIMIT: '本次执行已达到模型调用上限。已保存的成果可继续使用。',
  };
  const message = Object.hasOwn(messages, error.code) ? messages[error.code] : undefined;
  return message ? { code: error.code, message, retryable: false } : null;
}

export function createTeachingTaskLeaseMethods({ getClient, cipher, availability, leaseMs, sourceAccess }: Options):
  Pick<TeachingTaskService, 'claim' | 'heartbeat' | 'resume' | 'finish' | 'recoverInterrupted'> {
  const encrypted = (value: unknown) => encryptJsonFieldValue(cipher, value) as Prisma.InputJsonValue;
  async function run<T>(action: (tx: Prisma.TransactionClient) => Promise<T>): Promise<Result<T, CommonError>> {
    if (!cipher) return err(internalError('SAFETY_BLOCK: 缺少 ENCRYPTION_KEY，拒绝教学任务写入'));
    try { return ok(await (await getClient()).$transaction(action)); }
    catch (error) {
      if (error instanceof MemorySourceFailure) {
        // The failed lease transaction rolled back. Persist invalidation separately,
        // fenced to the exact execution/version so a newer message is untouched.
        try {
          await (await getClient()).$transaction(async tx => {
            const task = error.task;
            const changed = await tx.taskRuntime.updateMany({ where: { id: task.id, teacherId: task.teacherId,
              currentExecutionId: task.currentExecutionId, version: task.version }, data: {
              status: 'failed', dshSessionRef: null, dshCheckpoint: Prisma.DbNull, contextEpoch: { increment: 1 },
              leaseToken: null, leaseExpiresAtTs: null, leaseEpoch: { increment: 1 }, version: { increment: 1 },
              lastError: encrypted({ code: 'MEMORY_SOURCE_CHANGED', message: error.detail.message, retryable: false }), updatedAtTs: error.at,
            } });
            if (changed.count !== 1) return;
            await tx.stepReceipt.updateMany({ where: { teacherId: task.teacherId, executionId: task.currentExecutionId!,
              OR: [{ stepKey: { contains: ':conversation.memory.search:' } }, { stepKey: { contains: ':content.' } }] },
            data: { status: 'invalidated', resultRef: Prisma.DbNull, error: Prisma.DbNull, updatedAtTs: error.at } });
            await tx.agentExecution.updateMany({ where: { id: task.currentExecutionId!, teacherId: task.teacherId }, data: {
              status: 'failed', error: encrypted({ code: 'MEMORY_SOURCE_CHANGED', message: error.detail.message, retryable: false }),
              finishedAtTs: error.at, updatedAtTs: error.at,
            } });
          });
        } catch { return err(internalError('历史来源已失效，任务状态保存失败；请发送新消息重新处理')); }
      }
      return err(error instanceof TaskFailure ? error.detail : internalError('教学任务事务失败'));
    }
  }
  async function event(tx: Prisma.TransactionClient, task: TaskRuntime, at: Date,
    kind: 'task_state' | 'task_error' | 'assistant_message', content: string, displayError?: TaskError): Promise<void> {
    const conversation = await tx.conversation.update({ where: { id: task.conversationId }, data: { nextEventSeq: { increment: 1 }, updatedAtTs: at } });
    await tx.conversationTurn.create({ data: {
      teacherId: task.teacherId, conversationId: task.conversationId, taskId: task.id,
      executionId: task.currentExecutionId, seq: conversation.nextEventSeq,
      eventKey: `task:${task.id}:${kind}:${task.version}`, eventKind: kind,
      role: kind === 'assistant_message' ? 'assistant' : kind === 'task_error' ? 'error' : 'tool',
      content: encryptFieldValue(cipher, content),
      ...(displayError ? { toolResults: encrypted({ stage: 'model', error: {
        code: 'INTERNAL_ERROR', field: displayError.code, message: displayError.message,
      }, retryable: displayError.retryable }) } : {}),
      createdAtTs: at,
    } });
  }
  return {
    recoverInterrupted(input) {
      return run(async tx => {
        const { task, at } = await lockOwned(tx, input, sourceAccess);
        const expired = task.status === 'running' && task.leaseExpiresAtTs && task.leaseExpiresAtTs <= at;
        if (task.status !== 'queued' && !expired) return null;
        const unsettled = await tx.stepReceipt.count({ where: { taskId: task.id, teacherId: task.teacherId,
          OR: [{ status: { not: 'succeeded' } }, { kind: { not: 'query' } }] } });
        const latest = await tx.conversationTurn.findFirst({
          where: { conversationId: task.conversationId, teacherId: task.teacherId,
            role: 'user', redactedAtTs: null, invalidatedAtTs: null, seq: { not: null } },
          orderBy: { seq: 'desc' }, select: { executionId: true },
        });
        const superseded = latest?.executionId !== task.currentExecutionId;
        if (!superseded && !unsettled) return null;
        await assertExecution(tx, task, task.currentExecutionId ?? '');
        const unknownSteps = await tx.stepReceipt.count({ where: { taskId: task.id, teacherId: task.teacherId,
          OR: [{ kind: { not: 'query' } }, { status: { notIn: ['succeeded', 'superseded', 'failed'] } }] } });
        // A manual retry may have been durably queued just before shutdown.
        // `query` also labels proposal tools, so do not blindly replay failed
        // receipts. Preserve the accepted execution and its explicit retry path.
        const retryable = !superseded && task.status === 'queued' && unknownSteps === 0;
        const status = unsettled ? 'partial' : 'failed';
        const error = retryable
          ? { code: 'TASK_RETRY_INTERRUPTED', message: '继续执行请求已保存，但失败步骤尚未重新执行。请查看已有结果后继续此任务。', retryable: true }
          : unsettled
          ? { code: 'TASK_INTERRUPTED', message: '任务执行中断，部分操作结果需要核对。请先查看已保存结果，再提出后续操作。', retryable: false }
          : { code: 'TASK_SUPERSEDED', message: '任务已被后续消息替代，不会自动继续。已保存的结果仍可查看。', retryable: false };
        await tx.stepReceipt.updateMany({ where: { taskId: task.id, teacherId: task.teacherId,
          status: { in: ['prepared', 'running'] } }, data: { status: 'uncertain', error: encrypted(error), updatedAtTs: at } });
        const updated = await tx.taskRuntime.update({ where: { id: task.id }, data: {
          status, leaseToken: null, leaseExpiresAtTs: null, leaseEpoch: { increment: 1 },
          version: { increment: 1 }, lastError: encrypted(error), updatedAtTs: at,
        } });
        await tx.agentExecution.update({ where: { id: task.currentExecutionId! }, data: {
          status, stage: 'persistence', error: encrypted(error), finishedAtTs: at, updatedAtTs: at,
        } });
        await event(tx, updated, at, 'task_error', error.message);
        return taskDto(updated, cipher, availability, unknownSteps > 0);
      });
    },
    claim(input) {
      return run(async (tx) => {
        const locked = await lockOwned(tx, input, sourceAccess);
        const { task, at, uncertain } = locked;
        if (availability === 'unavailable') return { task: taskDto(task, cipher, availability, uncertain), unavailable: true as const };
        if (uncertain) conflict('stepStatus');
        if (!(task.status === 'queued' || (task.status === 'running' && task.leaseExpiresAtTs && task.leaseExpiresAtTs <= at))) conflict('taskStatus');
        await assertExecution(tx, task, task.currentExecutionId ?? '');
        if (input.recovery) {
          // Discovery is only a hint. Recheck under the same conversation/task
          // locks as lease acquisition: newer input or an interrupted tool may
          // have arrived while this worker was waiting for its turn.
          const latest = await tx.conversationTurn.findFirst({
            where: { conversationId: task.conversationId, teacherId: task.teacherId,
              role: 'user', redactedAtTs: null, invalidatedAtTs: null, seq: { not: null } },
            orderBy: { seq: 'desc' }, select: { executionId: true },
          });
          if (latest?.executionId !== task.currentExecutionId) conflict('currentRequest');
          const unsettled = await tx.stepReceipt.count({ where: { taskId: task.id, teacherId: task.teacherId,
            OR: [{ status: { not: 'succeeded' } }, { kind: { not: 'query' } }] } });
          if (unsettled > 0) conflict('stepStatus');
        }
        const token = randomUUID();
        const updated = await tx.taskRuntime.update({ where: { id: task.id }, data: {
          status: 'running', leaseToken: token, leaseEpoch: { increment: 1 },
          leaseExpiresAtTs: new Date(at.getTime() + leaseMs), attemptCount: { increment: 1 },
          version: { increment: 1 }, updatedAtTs: at,
        } });
        await tx.agentExecution.update({ where: { id: updated.currentExecutionId! }, data: { status: 'running', stage: 'model', finishedAtTs: null, updatedAtTs: at } });
        await event(tx, updated, at, 'task_state', '任务开始执行');
        return { task: taskDto(updated, cipher, availability), interrupted: task.status === 'running', lease: {
          taskId: task.id, teacherId: task.teacherId, leaseToken: token, leaseEpoch: updated.leaseEpoch,
        } };
      });
    },
    heartbeat(input) {
      return run(async (tx) => {
        const locked = await lockOwned(tx, input, sourceAccess);
        assertLease(locked, input);
        const updated = await tx.taskRuntime.update({ where: { id: locked.task.id }, data: {
          leaseExpiresAtTs: new Date(locked.at.getTime() + leaseMs), updatedAtTs: locked.at,
        } });
        return taskDto(updated, cipher, availability, locked.uncertain);
      });
    },
    resume(input) {
      if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) return Promise.resolve(err(validationError('expectedVersion 必须是非负整数', 'expectedVersion')));
      return run(async (tx) => {
        const { task, at, uncertain } = await lockOwned(tx, input, sourceAccess);
        await assertExecution(tx, task, input.executionId);
        if (task.resumeFromVersion === input.expectedVersion && task.resumeExecutionId === input.executionId) {
          return { task: taskDto(task, cipher, availability, uncertain), replayed: true };
        }
        if (task.version !== input.expectedVersion) conflict('expectedVersion');
        if (uncertain) conflict('stepStatus');
        const previousError = decryptJsonFieldValue(cipher, task.lastError);
        if (previousError && typeof previousError === 'object'
          && (previousError as { retryable?: unknown }).retryable === false) conflict('retryable');
        if (!['partial', 'failed', 'unavailable'].includes(task.status)) conflict('taskStatus');
        if (task.leaseToken && task.leaseExpiresAtTs && task.leaseExpiresAtTs > at) conflict('lease');
        const nextStatus = availability === 'unavailable' ? 'unavailable' : 'queued';
        const updated = await tx.taskRuntime.update({ where: { id: task.id }, data: {
          status: nextStatus, leaseToken: null, leaseExpiresAtTs: null, version: { increment: 1 },
          resumeFromVersion: input.expectedVersion, resumeExecutionId: input.executionId,
          lastError: nextStatus === 'unavailable' ? encrypted({ code: 'RUNTIME_UNAVAILABLE', message: '教学任务运行能力当前不可用', retryable: true }) : Prisma.DbNull, updatedAtTs: at,
        } });
        await tx.agentExecution.update({ where: { id: input.executionId }, data: { status: nextStatus, stage: 'conversation', finishedAtTs: null, updatedAtTs: at } });
        await event(tx, updated, at, 'task_state', nextStatus === 'unavailable' ? '运行能力暂不可用，任务已保存' : '任务已排队继续');
        return { task: taskDto(updated, cipher, availability), replayed: false };
      });
    },
    finish(input) {
      if (!['succeeded', 'partial', 'failed', 'waiting_input'].includes(input.status)) return Promise.resolve(err(validationError('任务结束状态无效', 'status')));
      if (input.reply !== undefined && (typeof input.reply !== 'string' || !input.reply.trim())) return Promise.resolve(err(validationError('回复不能为空', 'reply')));
      if (input.error && (typeof input.error.code !== 'string' || typeof input.error.message !== 'string' || typeof input.error.retryable !== 'boolean')) return Promise.resolve(err(validationError('错误回执无效', 'error')));
      return run(async (tx) => {
        const locked = await lockOwned(tx, input, sourceAccess);
        assertLease(locked, input);
        const { task, at, uncertain } = locked;
        await assertExecution(tx, task, input.executionId);
        if (input.status === 'succeeded' && await tx.stepReceipt.count({ where: { teacherId: task.teacherId, taskId: task.id, executionId: input.executionId,
          status: { notIn: ['succeeded', 'superseded'] } } }) > 0) conflict('stepStatus');
        const updated = await tx.taskRuntime.update({ where: { id: task.id }, data: {
          status: input.status, leaseToken: null, leaseExpiresAtTs: null,
          version: { increment: 1 }, lastError: input.error ? encrypted(cleanError(input.error)) : Prisma.DbNull, updatedAtTs: at,
        } });
        await tx.agentExecution.update({ where: { id: input.executionId }, data: {
          status: input.status, stage: 'persistence', reply: input.reply === undefined ? undefined : encryptFieldValue(cipher, input.reply),
          error: input.error ? encrypted(cleanError(input.error)) : Prisma.DbNull,
          finishedAtTs: input.status === 'waiting_input' ? null : at, updatedAtTs: at,
        } });
        if (input.reply !== undefined) await event(tx, updated, at, 'assistant_message', input.reply);
        const displayError = input.error ? budgetDisplayError(input.error) : null;
        await event(tx, updated, at, input.error ? 'task_error' : 'task_state',
          displayError?.message ?? (input.error ? '任务执行失败' : '任务状态已更新'), displayError ?? undefined);
        return taskDto(updated, cipher, availability, uncertain);
      });
    },
  };
}
