import type { Prisma, PrismaClient } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { err, internalError, notFound, ok, validationError } from '@teacher-platform/contracts';
import { createActionTokenSigner } from '../../features/pending-action/index.js';
import { toPendingActionData } from '../../features/pending-action/pending-action-mapper.js';
import { decryptFieldValue, decryptJsonFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { createToolRegistry } from '../../shared/tool-registry/index.js';
import type { ConfirmableActionExecutor, ConfirmableActionRegistry, ConfirmableActionExecutionResult } from '../confirmation/types.js';
import { isTeachingProposal, requiresMaterialCandidateReview } from './teaching-capabilities.js';
import { memorySourcesCurrent } from '../../features/teaching-tasks/teaching-task-sources.js';
import { registerTeachingProposals } from './teaching-proposals.js';
import { canonicalIntent, intentHash, INTENT_ACTION, jsonArguments, object } from './deferred-intent-format.js';
import { legacyIntentAction, type DeferredIntentPlan } from './deferred-intent.js';
import type { TeachingSourceAccess } from '../../features/teaching-tasks/types.js';
import { parseCompletedScheduleVoid, previewCompletedScheduleVoid } from '../confirmation/completed-schedule-void.js';
import { intakeAuthorizationFromSource } from './source-intake-authorization.js';
import { explicitReviewRequested } from './source-write-scope.js';
import { SHARED_HISTORICAL_COMPLETION_TOOL } from './shared-historical-completion-proposal.js';

const invalid = (message: string) => err(validationError(message, 'intentConfirmation'));
const VERIFIED_COMPLETION_READBACKS = new Set(['lessons.complete.prepare', 'lessons.backfillComplete.prepare',
  'lessons.backfillGroupComplete.prepare', 'lessons.backfillMemberZero.prepare']);
function readPlan(value: unknown): DeferredIntentPlan | null {
  if (!object(value) || value.version !== 1 || typeof value.toolName !== 'string' || !isTeachingProposal(value.toolName)
    || !jsonArguments(value.args) || typeof value.intent !== 'string' || typeof value.taskId !== 'string'
    || typeof value.executionId !== 'string' || typeof value.sourceTurnId !== 'string' || typeof value.sourceHash !== 'string'
    || !Number.isSafeInteger(value.sourceSeq)
    || (value.attendanceCorrectionHash !== undefined && (typeof value.attendanceCorrectionHash !== 'string' || !/^[a-f0-9]{64}$/u.test(value.attendanceCorrectionHash)))
    || (value.sharedHistoryHash !== undefined && (value.toolName !== SHARED_HISTORICAL_COMPLETION_TOOL
      || typeof value.sharedHistoryHash !== 'string' || !/^[a-f0-9]{64}$/u.test(value.sharedHistoryHash)))
    || typeof value.referenceTime !== 'string' || !Number.isInteger(value.contextEpoch) || typeof value.planHash !== 'string') return null;
  const { planHash, ...body } = value;
  return intentHash(body) === planHash ? value as unknown as DeferredIntentPlan : null;
}

/** Executes a frozen request in the owning direct-execution or confirmation transaction. */
export function createDeferredIntentExecutor(tx: Prisma.TransactionClient, cipher: FieldCipher | undefined,
  registry: () => ConfirmableActionRegistry, sourceAccess?: TeachingSourceAccess): ConfirmableActionExecutor {
  return { async execute(input) {
    if (!cipher) return err(internalError('意图确认所需加密配置不可用'));
    const plan = readPlan(input.parameters);
    if (!plan || input.target.type !== 'TeacherPreference' || input.target.id !== input.teacherId) return invalid('意图确认内容无效');
    if (input.executionSource === 'agent-autosave' && plan.intentResolution !== 'clear') return invalid('语义尚未明确，不能直接执行');
    if (input.executionSource === 'agent-autosave' && plan.sharedHistoryHash) return invalid('请先核对小班补录确认卡');
    if (input.executionSource !== 'agent-autosave' && plan.toolName === SHARED_HISTORICAL_COMPLETION_TOOL && !plan.sharedHistoryHash)
      return invalid('旧补录卡缺少课次和余额的核对记录，请重新生成小班补录卡');
    if (input.executionSource === 'agent-autosave' && requiresMaterialCandidateReview(plan.toolName)) return invalid('请先核对材料候选并确认');
    if (plan.toolName === 'lessons.statusCorrection.prepare') {
      if (input.executionSource === 'agent-autosave' && plan.attendanceCorrectionHash) return invalid('请先核对出勤更正确认卡');
      if (input.executionSource !== 'agent-autosave' && !plan.attendanceCorrectionHash) return invalid('确认卡缺少课时影响，请重新核对出勤更正');
    }
    const parent = await tx.pendingAction.findFirst({ where: { id: input.pendingActionId, teacherId: input.teacherId,
      actionName: INTENT_ACTION, status: 'executing' } });
    if (!parent || canonicalIntent(decryptJsonFieldValue(cipher, parent.parameters)) !== canonicalIntent(plan)) return invalid('确认内容与保存的意图不一致');
    const conversation = await tx.conversation.findFirst({ where: { id: parent.conversationId, teacherId: input.teacherId, status: 'active' } });
    const task = await tx.taskRuntime.findFirst({ where: { id: plan.taskId, teacherId: input.teacherId, conversationId: parent.conversationId,
      currentExecutionId: plan.executionId, contextEpoch: plan.contextEpoch, status: { not: 'cancelled' } } });
    const execution = await tx.agentExecution.findFirst({ where: { id: plan.executionId, teacherId: input.teacherId, taskId: plan.taskId,
      conversationId: parent.conversationId, userTurnId: plan.sourceTurnId } });
    const source = await tx.conversationTurn.findFirst({ where: { id: plan.sourceTurnId, teacherId: input.teacherId, conversationId: parent.conversationId,
      role: 'user', redactedAtTs: null, invalidatedAtTs: null } });
    const sourceText = source ? decryptFieldValue(cipher, source.content) : undefined;
    if (!conversation || !task || !execution || source?.seq !== plan.sourceSeq || sourceText === undefined || intentHash(sourceText) !== plan.sourceHash)
      return err(notFound('原意图已变化或任务已失效，请重新确认'));
    if (input.executionSource === 'agent-autosave' && explicitReviewRequested(sourceText))
      return invalid('老师要求先核对，请先确认操作卡');
    if (plan.sharedHistoryHash) {
      if (plan.intentResolution !== 'clear' || !explicitReviewRequested(sourceText))
        return invalid('这张旧补录卡已停用，请直接在聊天里说明要补录的范围');
      const later = await tx.conversationTurn.findMany({ where: { teacherId: input.teacherId, conversationId: parent.conversationId,
        role: 'user', seq: { gt: plan.sourceSeq } }, select: { content: true, redactedAtTs: true, invalidatedAtTs: true }, take: 17 });
      const assent = /^(?:对|对的|是|是的|是这样|好的?|就这样|确认(?:补录)?|同意|可以|没问题|谢谢)[\s。！!]*$/u;
      if (later.length >= 17 || later.some(turn => turn.redactedAtTs || turn.invalidatedAtTs || !assent.test(decryptFieldValue(cipher, turn.content).trim())))
        return invalid('老师已更新补录范围，请核对新的补录卡');
    }
    if (!await memorySourcesCurrent(tx, input.teacherId, plan.executionId, sourceAccess))
      return invalid('历史记忆来源已删除或更改，请发送新消息重新整理意图');
    if (plan.toolName === 'scheduling.cancel.prepare' && typeof plan.args.scheduleId === 'string') {
      const row = await tx.schedule.findFirst({ where: { id: plan.args.scheduleId, teacherId: input.teacherId },
        select: { status: true, lessons: { where: { OR: [{ status: { not: 'pending' } }, { lessonLedgerEntries: { some: {} } }] }, select: { id: true }, take: 1 } } });
      if (input.executionSource === 'agent-autosave' && (!row || row.status === 'completed' || row.lessons.length > 0))
        return invalid('课程状态或出勤记录已变化，请重新核对删除影响');
      if (row?.status === 'completed') {
        const expected = parseCompletedScheduleVoid(plan.completedVoid, plan.args.scheduleId);
        if (!expected) return invalid('旧确认卡没有退课时明细，请重新发起删除并核对');
        const current = await previewCompletedScheduleVoid(tx, input.teacherId, plan.args.scheduleId, cipher);
        if (!current.ok) return current;
        if (canonicalIntent(current.value) !== canonicalIntent(expected)) return invalid('课程或课时余额已变化，请重新核对删除影响');
      } else if (plan.completedVoid) return invalid('课程状态已变化，请重新核对删除影响');
    }
    // The client is the existing transaction, never a new connection. Original
    // prepare handlers can read current versions and create a child snapshot;
    // any returned error rolls both that snapshot and business writes back.
    const proposals = createToolRegistry();
    registerTeachingProposals(proposals, { getClient: async () => tx as unknown as PrismaClient, teacherId: input.teacherId,
      conversationId: parent.conversationId, cipher, signer: createActionTokenSigner({ secret: randomBytes(32) }),
      intakeAuthorization: plan.toolName === 'students.intake.prepare'
        ? intakeAuthorizationFromSource(sourceText) : undefined,
      confirmedIntent: { toolName: plan.toolName, args: plan.args } });
    const prepared = await proposals.execute(plan.toolName, plan.args, { teacherId: input.teacherId });
    if (!prepared.ok) return prepared;
    // These existing handlers independently compare the formal lesson/ledger
    // state and intentionally return without creating another pending action.
    if (VERIFIED_COMPLETION_READBACKS.has(plan.toolName) && object(prepared.value) && prepared.value.status === 'already_saved'
      && prepared.value.saved === true && typeof prepared.value.summary === 'string' && prepared.value.pendingActionId === undefined)
      return ok({ summary: prepared.value.summary, references: [] });
    if (!object(prepared.value) || typeof prepared.value.pendingActionId !== 'string') return invalid('该意图未生成可执行的操作');
    const child = await tx.pendingAction.findFirst({ where: { id: prepared.value.pendingActionId, teacherId: input.teacherId,
      conversationId: parent.conversationId, actionName: legacyIntentAction(plan.toolName) } });
    if (!child || child.id === parent.id) return invalid('意图操作归属不一致');
    if (plan.attendanceCorrectionHash && intentHash(decryptJsonFieldValue(cipher, child.parameters)) !== plan.attendanceCorrectionHash)
      return invalid('出勤或课时余额已变化，请重新核对出勤更正');
    if (plan.sharedHistoryHash) {
      const snapshot = decryptJsonFieldValue(cipher, child.parameters);
      if (!object(snapshot) || !object(snapshot.candidate) || intentHash(snapshot.candidate) !== plan.sharedHistoryHash)
        return invalid('课程、出勤或余额已变化，请重新核对小班补录');
    }
    if (child.status === 'consumed') {
      const receiptOwner = child.batchParentId ? await tx.pendingAction.findFirst({ where: { id: child.batchParentId, teacherId: input.teacherId,
        conversationId: parent.conversationId, actionName: INTENT_ACTION, status: 'consumed' }, select: { id: true } }) : child;
      if (!receiptOwner) return invalid('相同操作的确认回执不可用，未重复保存');
      const receipt = await tx.conversationTurn.findFirst({ where: { teacherId: input.teacherId, conversationId: parent.conversationId,
        eventKey: `pending-action-result:${receiptOwner.id}`, eventKind: 'pending_action_confirmation_result' } });
      let payload = receipt ? decryptJsonFieldValue(cipher, receipt.toolResults) : null;
      if (!payload) {
        const direct = await tx.conversationTurn.findFirst({ where: { teacherId: input.teacherId, conversationId: parent.conversationId,
          eventKey: `agent-autosave:${receiptOwner.id}`, eventKind: 'agent_auto_save_receipt' } });
        const saved = direct ? decryptJsonFieldValue(cipher, direct.toolResults) : null;
        if (object(saved) && saved.saved === true && saved.executionSource === 'agent-autosave' && saved.pendingActionId === receiptOwner.id)
          payload = { pendingActionId: receiptOwner.id, result: { summary: saved.summary, references: saved.references } };
      }
      if (!object(payload) || payload.pendingActionId !== receiptOwner.id || !object(payload.result) || typeof payload.result.summary !== 'string'
        || !Array.isArray(payload.result.references) || !payload.result.references.every(ref => object(ref) && typeof ref.type === 'string' && typeof ref.id === 'string'))
        return invalid('相同操作已执行，未重复保存；请查询正式结果');
      return ok(payload.result as unknown as ConfirmableActionExecutionResult);
    }
    if (child.batchParentId && child.batchParentId !== parent.id) return invalid('意图操作属于另一个未完成确认');
    const [{ now }] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
    const claimed = await tx.pendingAction.updateMany({ where: { id: child.id, teacherId: input.teacherId, status: 'pending',
      batchTaskId: null, batchParentId: null, expiresAtTs: { gt: now } }, data: { status: 'executing',
      batchParentId: parent.id, batchTaskId: plan.taskId, batchExecutionId: plan.executionId, updatedAtTs: now } });
    if (claimed.count !== 1) return invalid('意图操作已失效，未保存任何内容');
    const action = toPendingActionData(child, cipher);
    const executor = registry().get(action.actionName);
    if (!executor.ok) return executor;
    const result = await executor.value.execute({ pendingActionId: child.id, teacherId: input.teacherId,
      target: { type: action.targetType, id: action.targetId }, parameters: action.parameters, executionSource: input.executionSource });
    if (!result.ok) return result;
    await tx.pendingAction.update({ where: { id: child.id }, data: { status: 'consumed', consumedAtTs: now, updatedAtTs: now } });
    return result;
  } };
}
