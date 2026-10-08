import { createHash } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { err, internalError, notFound, ok, validationError, type CommonError, type Result } from '@teacher-platform/contracts';
import type { ToolRegistry } from '../../shared/tool-registry/types.js';
import { decryptJsonFieldValue, encryptJsonFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { createChangelogService } from '../../shared/changelog/index.js';
import { toPendingActionData } from '../../features/pending-action/pending-action-mapper.js';
import { createDatabaseConfirmableActionRegistry } from '../confirmation/database-confirmable-action-registry.js';
import { AUTO_SAVE_ACTIONS, autoSaveTools } from './teaching-write-policy.js';
import { runWithMixedProposalScope } from '../../features/pending-action/mixed-proposal-scope.js';
import { isMixedWriteRequest } from './teaching-write-policy.js';
import type { TeachingRequestPolicy } from './teaching-request-policy.js';

interface Options {
  getClient: () => Promise<PrismaClient>; cipher: FieldCipher;
  teacherId: string; conversationId: string; taskId: string; executionId: string;
  policy: TeachingRequestPolicy;
  leaseToken?: string; leaseEpoch?: number;
  recordIntent?: { studentId: string; originalText: string };
}
class Rollback extends Error {
  constructor(readonly result: Result<unknown, CommonError>) { super('auto-save rollback'); }
}
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** Reuses validated snapshots and domain executors, without manufacturing a user confirmation. */
export function createTeachingAutoSave(options: Options) {
  const allowed = new Set(options.policy.requiresConfirmation ? [] : autoSaveTools(options.policy.autoSaveWrites ?? []));
  async function save(toolName: string, proposal: Record<string, unknown>, inputFingerprint?: string): Promise<Result<unknown, CommonError>> {
    if (!allowed.has(toolName) || typeof proposal.pendingActionId !== 'string' || typeof proposal.toolCallId !== 'string') {
      return err(validationError('本轮输入未授权自动保存', 'authorization'));
    }
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        return await (await options.getClient()).$transaction(async tx => {
          // Same fence order as lease transitions: a replacement worker cannot take
          // ownership between our lease check and the business commit.
          await tx.$queryRaw`SELECT "id" FROM "Conversation" WHERE "id" = ${options.conversationId} AND "teacherId" = ${options.teacherId} FOR UPDATE`;
          await tx.$queryRaw`SELECT "id" FROM "TaskRuntime" WHERE "id" = ${options.taskId} AND "teacherId" = ${options.teacherId} FOR UPDATE`;
          const clock = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS "now"`;
          const now = clock[0]!.now;
          const owner = await tx.conversation.findFirst({ where: { id: options.conversationId, teacherId: options.teacherId, status: 'active' } });
          const task = await tx.taskRuntime.findFirst({ where: { id: options.taskId, teacherId: options.teacherId,
            conversationId: options.conversationId, currentExecutionId: options.executionId, status: 'running', leaseExpiresAtTs: { gt: now }, ...(options.leaseToken ? { leaseToken: options.leaseToken, leaseEpoch: options.leaseEpoch } : {}) } });
          if (!owner || !task) throw new Rollback(err(notFound('当前保存任务已结束')));
          if (options.recordIntent && toolName === 'students.records.capture.prepare') {
            const prior = await tx.conversationTurn.findFirst({ where: { teacherId: options.teacherId,
              conversationId: options.conversationId, taskId: options.taskId, eventKind: 'agent_auto_save_receipt' } });
            if (prior) {
              const replay = decryptJsonFieldValue(options.cipher, prior.toolResults);
              if (!object(replay) || replay.saved !== true || replay.toolName !== toolName) throw new Error('invalid record receipt');
              await tx.pendingAction.updateMany({ where: { id: proposal.pendingActionId as string, teacherId: options.teacherId,
                conversationId: options.conversationId, batchTaskId: options.taskId, autoSaveOnly: true, toolCallId: proposal.toolCallId as string, status: 'pending', actionName: 'students.records.capture' },
                data: { status: 'cancelled', cancelledAtTs: now, updatedAtTs: now } });
              return ok(replay);
            }
          }
          const row = await tx.pendingAction.findFirst({ where: { id: proposal.pendingActionId as string,
            teacherId: options.teacherId, conversationId: options.conversationId, toolCallId: proposal.toolCallId as string } });
          if (!row || row.batchTaskId !== options.taskId || !row.autoSaveOnly
            || row.status !== 'consumed' && row.batchExecutionId !== options.executionId || row.actionName !== AUTO_SAVE_ACTIONS[toolName]) throw new Rollback(err(notFound('保存操作不存在')));
          const eventKey = `agent-autosave:${row.id}`;
          const receipt = await tx.conversationTurn.findFirst({ where: { conversationId: options.conversationId,
            teacherId: options.teacherId, eventKey, eventKind: 'agent_auto_save_receipt' } });
          if (row.status === 'consumed' && receipt) {
            const result = decryptJsonFieldValue(options.cipher, receipt.toolResults);
            if (!object(result) || result.saved !== true) throw new Error('invalid auto-save receipt');
            return ok(result);
          }
          const claimed = await tx.pendingAction.updateMany({ where: { id: row.id, teacherId: options.teacherId,
            status: 'pending', expiresAtTs: { gt: now } }, data: { status: 'executing', updatedAtTs: now } });
          if (claimed.count !== 1) throw new Rollback(err(validationError('保存操作已失效，请重新提交', 'pendingActionId')));
          const action = toPendingActionData(row, options.cipher);
          const executor = createDatabaseConfirmableActionRegistry(tx, { cipher: options.cipher }).get(action.actionName);
          if (!executor.ok) throw new Rollback(executor);
          const result = await executor.value.execute({ pendingActionId: row.id, teacherId: options.teacherId,
            target: { type: action.targetType, id: action.targetId }, parameters: action.parameters, executionSource: 'agent-autosave' });
          if (!result.ok) throw new Rollback(result);
          const audit = await createChangelogService(tx, options.cipher).recordChange({ teacherId: options.teacherId,
            module: 'assistant-auto-save', action: 'create', targetType: action.targetType, targetId: action.targetId,
            before: null, after: { actionName: row.actionName, taskId: options.taskId, executionId: options.executionId,
              pendingActionId: row.id, references: result.value.references }, source: 'agent-autosave' });
          if (!audit.ok) throw new Rollback(audit);
          const saved = { pendingActionId: row.id, toolCallId: row.toolCallId, toolName, status: 'saved', saved: true,
            summary: result.value.summary, references: result.value.references, executionSource: 'agent-autosave', inputFingerprint };
          await tx.pendingAction.update({ where: { id: row.id }, data: { status: 'consumed', consumedAtTs: now, updatedAtTs: now } });
          await tx.conversationTurn.create({ data: { conversationId: options.conversationId, teacherId: options.teacherId,
            taskId: options.taskId, executionId: options.executionId, role: 'tool', eventKey,
            eventKind: 'agent_auto_save_receipt', content: '', toolResults: encryptJsonFieldValue(options.cipher, saved), createdAtTs: now } });
          return ok(saved);
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      } catch (caught) {
        if (caught instanceof Rollback) return caught.result;
        if (caught instanceof Prisma.PrismaClientKnownRequestError && caught.code === 'P2034' && attempt < 3) continue;
        return err(internalError('本次内容未能保存，请稍后重试'));
      }
    }
    return err(internalError('本次内容未能保存'));
  }
  return { allowed, save };
}

export function autoSavingRegistry(registry: ToolRegistry, options: Options): ToolRegistry {
  const auto = createTeachingAutoSave(options);
  return { ...registry,
    list: () => registry.list().filter(definition => !options.recordIntent || ['students.get', 'students.list', 'students.records.capture.prepare'].includes(definition.name)),
    execute: async (name, args, context) => {
      if (options.recordIntent && !['students.get', 'students.list', 'students.records.capture.prepare'].includes(name)) return err(validationError('本次只允许保存所选学生教学记录', 'authorization'));
      return registry.execute(name, args, context);
    }, register(definition, handler) {
    const automatic = auto.allowed.has(definition.name);
    const lowRisk = Object.hasOwn(AUTO_SAVE_ACTIONS, definition.name);
    return registry.register({ ...definition,
      ...(automatic ? { description: definition.name === 'students.records.capture.prepare'
        ? '读取教师原文，自动选择平台固定类别并直接保存可用的教学记录；sourceText保留原文，不杜撰事实。无法适配用general_note，默认仅内部可见。'
        : `按本轮教师明确指令直接保存${definition.name}，返回真实保存回执，不再弹确认卡。先查询准确对象ID与当前版本；只填写已知字段，不编造事实。反馈sent仅记录教师已发送的事实，不对外发送。` } : {}),
    }, async (args, context) => {
      // Discovery may expose schemas for clarification; it is never write consent.
      if (lowRisk && !options.policy.writes.includes(definition.name)) return err(validationError('本轮未提出这项保存要求', 'authorization'));
      if (lowRisk && !automatic && !(options.policy.autoSaveWrites ?? []).includes(definition.name)
        && !isMixedWriteRequest(options.policy.explicitWrites ?? [])) return err(validationError('请明确要保存的内容', 'authorization'));
      if (options.recordIntent && definition.name !== 'students.list' && definition.name !== 'students.get') {
        if (definition.name !== 'students.records.capture.prepare' || !object(args) || args.studentId !== options.recordIntent.studentId)
          return err(validationError('教学记录只能保存到所选学生', 'studentId'));
        args = { ...args, sourceText: options.recordIntent.originalText, visibility: 'internal_only' };
      }
      const inputFingerprint = createHash('sha256').update(JSON.stringify(args)).digest('hex');
      if (automatic) {
        const receipts = await (await options.getClient()).conversationTurn.findMany({ where: { teacherId: options.teacherId,
          conversationId: options.conversationId, taskId: options.taskId, eventKind: 'agent_auto_save_receipt' } });
        for (const receipt of receipts) {
          const prior = decryptJsonFieldValue(options.cipher, receipt.toolResults);
          if (object(prior) && prior.toolName === definition.name && prior.inputFingerprint === inputFingerprint)
            return auto.save(definition.name, prior, inputFingerprint);
        }
      }
      const prepared = await ((automatic || isMixedWriteRequest(options.policy.explicitWrites ?? []) && options.policy.writes.includes(definition.name))
        ? runWithMixedProposalScope({ ...options, autoSaveOnly: automatic }, () => handler(args, context)) : handler(args, context));
      const changesMoney = definition.name === 'students.updateProfile.prepare' && object(args) && object(args.changes) && Object.hasOwn(args.changes, 'unitPriceCents');
      if (!prepared.ok || !automatic || changesMoney) return prepared;
      return object(prepared.value) ? auto.save(definition.name, prepared.value, inputFingerprint) : err(internalError('保存快照缺失'));
    });
  } };
}
