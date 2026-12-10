import { historicalGroupWriteExcluded, naturalHistoricalGroupRequest, explicitReviewRequested, SOURCE_WRITE_NOT_AUTHORIZED, validateSourceWriteScope } from './source-write-scope.js';
import { paymentIntentDefaults } from './payment-intent-defaults.js';
import { operationSource, sourceOperationTarget } from './source-operation-target.js';
import { resolveStudentCreation } from './student-name-decision.js';
import { Prisma, type PrismaClient } from '@prisma/client';
import { err, internalError, notFound, ok, validationError, type CommonError, type Result } from '@teacher-platform/contracts';
import { createPendingActionService, type ActionTokenSigner } from '../../features/pending-action/index.js';
import { toPendingActionData } from '../../features/pending-action/pending-action-mapper.js';
import { decryptFieldValue, decryptJsonFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import type { ToolRegistry } from '../../shared/tool-registry/types.js';
import { isTeachingProposal, requiresMaterialCandidateReview } from './teaching-capabilities.js';
import { createCaptureService } from '../../features/capture/index.js';
import { previewMaterialCandidate } from './material-candidate-assistant.js';
import { memorySourcesCurrent } from '../../features/teaching-tasks/teaching-task-sources.js';
import { deferredDefinition, intentHash, intentSummary, INTENT_ACTION, jsonArguments, MAX_INTENT_SUMMARY, object } from './deferred-intent-format.js';
import { intentStudentNames } from './deferred-intent-student-names.js';
import type { TeachingSourceAccess } from '../../features/teaching-tasks/types.js';
import { previewCompletedScheduleVoid, type CompletedScheduleVoidPreview } from '../confirmation/completed-schedule-void.js';
import { executeDirectIntent, readDirectIntentReceipt } from './direct-intent-execution.js';
import { parseCreateCandidate, STUDENT_CREATE_REPLY_HINT } from '../confirmation/teaching-create-actions.js';
import { previewLessonStatusCorrectionProposal } from './lesson-status-correction-proposal.js';
import { buildSharedHistoryCandidate, groupBackfillFactQuestion, invalidSharedHistory, isSharedHistoryReference, parseSharedHistory, sharedHistoryScope, validateSharedHistoryScope } from './shared-historical-completion-snapshot.js';
import { SHARED_HISTORICAL_COMPLETION_TOOL, sharedHistorySummary } from './shared-historical-completion-proposal.js';
import { authorizesBackfillFollowUp } from './history-backfill-continuation.js';
import { teachingBatchLimitError } from './teaching-batch-limits.js';

export interface DeferredIntentOptions {
  getClient: () => Promise<PrismaClient>; cipher: FieldCipher; signer: ActionTokenSigner;
  teacherId: string; conversationId: string; taskId: string; executionId: string; sourceTurnId: string;
  leaseToken: string; leaseEpoch: number;
  recordIntent?: { studentId: string; originalText: string };
  sourceAccess?: TeachingSourceAccess;
  historicalBackfillFollowUp?: boolean;
  historicalBackfillSourceMessages?: readonly string[];
  historicalBackfillAttendanceConfirmed?: boolean;
}
export interface DeferredIntentPlan {
  version: 1; toolName: string; args: Record<string, unknown>; intent: string;
  taskId: string; executionId: string; sourceTurnId: string; sourceHash: string;
  sourceSeq: number; referenceTime: string; contextEpoch: number; planHash: string;
  completedVoid?: CompletedScheduleVoidPreview;
  attendanceCorrectionHash?: string;
  sharedHistoryHash?: string;
  intentResolution?: 'clear' | 'needs_clarification';
}
class IntentRollback extends Error { constructor(readonly result: Result<unknown, CommonError>) { super('intent proposal rollback'); } }
export const legacyIntentAction = (toolName: string) => ({
  'scheduling.prepare': 'scheduling.create', 'memos.prepare': 'memos.create',
  'lessons.complete.prepare': 'scheduling.complete', 'lessons.statusCorrection.prepare': 'lessons.correctStatus',
  'materials.candidates.edit.prepare': 'materials.candidate.update', 'materials.candidates.defer.prepare': 'materials.candidate.update',
  'materials.candidates.reject.prepare': 'materials.candidate.update', 'materials.candidates.archive.prepare': 'materials.candidate.update',
} as Record<string, string>)[toolName] ?? toolName.replace(/\.prepare$/u, '');

/** Clear current requests execute in a guarded transaction; ambiguous and legacy drafts wait. */
export function deferredIntentRegistry(registry: ToolRegistry, options: DeferredIntentOptions): ToolRegistry {
  return { ...registry, register(definition, handler) {
    if (!isTeachingProposal(definition.name)) return registry.register(definition, handler);
    const materialReview = requiresMaterialCandidateReview(definition.name);
    return registry.register(deferredDefinition(definition), async (raw, context) => {
      if (context.teacherId !== options.teacherId) return err(notFound('会话不存在'));
      if (options.historicalBackfillFollowUp && definition.name !== SHARED_HISTORICAL_COMPLETION_TOOL)
        return err(validationError('这条消息只接续小班补录，请另发消息办理其他事项', 'authorization'));
      const batchLimit = object(raw) ? teachingBatchLimitError(definition.name, raw) : undefined;
      if (batchLimit) return err(batchLimit);
      const supplied = jsonArguments(raw);
      if (!supplied || supplied.intent !== undefined && (typeof supplied.intent !== 'string' || supplied.intent.length > 4_000)
        || supplied.replaceIntentId !== undefined && (typeof supplied.replaceIntentId !== 'string' || supplied.replaceIntentId.length > 128)
        || supplied.intentResolution !== undefined && !['clear', 'needs_clarification'].includes(String(supplied.intentResolution))
        || supplied.clarificationQuestion !== undefined && (typeof supplied.clarificationQuestion !== 'string' || supplied.clarificationQuestion.length > 2_000)
        || supplied.intentResolution === 'clear' && Boolean(supplied.clarificationQuestion))
        return err(validationError('意图内容不是有效的 JSON 或超过长度限制', 'arguments'));
      const { intent: intentValue, replaceIntentId, clarificationQuestion, ...rest } = supplied;
      const { intentResolution: suppliedResolution, ...args } = rest;
      if (definition.name === 'scheduling.prepare' && args.end === undefined && typeof args.start === 'string'
        && /^([01]\d|2[0-1]):[0-5]\d$/u.test(args.start)) {
        const [hour, minute] = args.start.split(':').map(Number);
        args.end = `${String(hour! + 2).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
      }
      const intentResolution = definition.name === 'students.create.prepare' ? 'clear' : suppliedResolution;
      const intent = typeof intentValue === 'string' ? intentValue.trim() : '';
      if (definition.name === 'students.create.prepare') {
        const candidate = parseCreateCandidate('students.create', args);
        if (!candidate.ok) return err({ ...candidate.error, message: `${candidate.error.message}。${STUDENT_CREATE_REPLY_HINT}` });
      }
      if (options.recordIntent) {
        if (definition.name !== 'students.records.capture.prepare') return err(validationError('本次只处理所选学生的教学记录', 'authorization'));
        args.studentId = options.recordIntent.studentId;
        args.sourceText = options.recordIntent.originalText;
        args.visibility = 'internal_only';
      }
      for (let attempt = 0; attempt < 4; attempt++) { try {
        return await (await options.getClient()).$transaction(async tx => {
          await tx.$queryRaw`SELECT id FROM "Conversation" WHERE id = ${options.conversationId} AND "teacherId" = ${options.teacherId} FOR UPDATE`;
          await tx.$queryRaw`SELECT id FROM "TaskRuntime" WHERE id = ${options.taskId} AND "teacherId" = ${options.teacherId} FOR UPDATE`;
          const [{ now }] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
          const conversation = await tx.conversation.findFirst({ where: { id: options.conversationId, teacherId: options.teacherId, status: 'active' } });
          const task = await tx.taskRuntime.findFirst({ where: { id: options.taskId, teacherId: options.teacherId, conversationId: options.conversationId,
            currentExecutionId: options.executionId, status: 'running', leaseToken: options.leaseToken, leaseEpoch: options.leaseEpoch, leaseExpiresAtTs: { gt: now } } });
          const execution = await tx.agentExecution.findFirst({ where: { id: options.executionId, teacherId: options.teacherId,
            taskId: options.taskId, conversationId: options.conversationId, userTurnId: options.sourceTurnId } });
          const source = await tx.conversationTurn.findFirst({ where: { id: options.sourceTurnId, teacherId: options.teacherId,
            conversationId: options.conversationId, role: 'user', redactedAtTs: null, invalidatedAtTs: null } });
          const newer = source && await tx.conversationTurn.findFirst({ where: { teacherId: options.teacherId, conversationId: options.conversationId,
            role: 'user', seq: { gt: source.seq ?? 0 }, redactedAtTs: null, invalidatedAtTs: null }, select: { id: true } });
          if (!conversation || !task || !execution || !source || source.seq === null || newer)
            return err(notFound('当前意图任务已结束或已被新消息替代'));
          if (!await memorySourcesCurrent(tx, options.teacherId, options.executionId, options.sourceAccess))
            return err(validationError('历史记忆来源已删除或更改，请发送新消息重新整理意图', 'memorySource'));
          if (options.recordIntent && !await tx.student.findFirst({ where: { id: options.recordIntent.studentId, teacherId: options.teacherId }, select: { id: true } }))
            return err(notFound('学生不存在'));
          if (definition.name === 'students.records.capture.prepare') {
            if (args.category === undefined) args.category = 'general_note';
            if (args.sourceText === undefined) args.sourceText = decryptFieldValue(options.cipher, source.content);
            if (args.summary === undefined && typeof args.sourceText === 'string') args.summary = args.sourceText;
          }
          let completedVoid: CompletedScheduleVoidPreview | undefined;
          let cancelDirectEligible = false;
          if (definition.name === 'scheduling.cancel.prepare' && typeof args.scheduleId === 'string') {
            const target = await tx.schedule.findFirst({ where: { id: args.scheduleId, teacherId: options.teacherId },
              select: { status: true, lessons: { select: { status: true, lessonLedgerEntries: { select: { lessonDelta: true } } } } } });
            if (target?.status === 'completed') {
              const preview = await previewCompletedScheduleVoid(tx, options.teacherId, args.scheduleId, options.cipher);
              if (!preview.ok) return preview;
              completedVoid = preview.value;
            }
            cancelDirectEligible = !!target && target.status !== 'completed' && target.lessons.every(lesson => lesson.status === 'pending'
              && lesson.lessonLedgerEntries.reduce((sum, entry) => sum + entry.lessonDelta, 0) === 0);
          }
          let sourceProof = args;
          const sourceText = decryptFieldValue(options.cipher, source.content);
          const operationTarget = await sourceOperationTarget(tx, options.cipher, options.teacherId, args);
          if (definition.name === 'payments.create.prepare') {
            const normalized = await paymentIntentDefaults(tx, options.teacherId, operationSource(sourceText, operationTarget), args, now);
            if (!normalized.ok) return normalized;
            sourceProof = normalized.value;
          }
          // Same authenticated utterance retried from another message replays the original receipt.
          const sourceHash = intentHash(sourceText);
          const attendanceCorrection = definition.name === 'lessons.statusCorrection.prepare';
          const historicalGroup = definition.name === SHARED_HISTORICAL_COMPLETION_TOOL;
          const scoped = validateSourceWriteScope(sourceText, definition.name, sourceProof, now, operationTarget);
          const earlier = historicalGroup ? options.historicalBackfillSourceMessages ?? [] : [];
          const naturalGroup = historicalGroup && naturalHistoricalGroupRequest(sourceText);
          const attendanceConfirmed = options.historicalBackfillAttendanceConfirmed === true;
          const followUp = historicalGroup && !!earlier.length && authorizesBackfillFollowUp(sourceText, earlier[0]!, attendanceConfirmed);
          if (historicalGroup && isSharedHistoryReference(sourceText) && options.historicalBackfillFollowUp !== true)
            return err(validationError('没找到这次补录的原安排，请明确学生和课次日期', 'historySource'));
          const requiresReview = materialReview || explicitReviewRequested(sourceText);
          const askGroup = (question: string) => ok({ status: 'needs_clarification', saved: false, question });
          if (historicalGroup && !requiresReview && historicalGroupWriteExcluded(sourceText))
            return err(validationError(SOURCE_WRITE_NOT_AUTHORIZED, 'authorization'));
          if (historicalGroup && intentResolution === 'needs_clarification') return askGroup(
            typeof clarificationQuestion === 'string' && clarificationQuestion.trim()
              ? clarificationQuestion.trim() : '请补充这批课的学生、日期或出勤信息。');
          if (!scoped.ok && !((naturalGroup || followUp) && scoped.error.message === SOURCE_WRITE_NOT_AUTHORIZED)) {
            if (historicalGroup && earlier.length && scoped.error.message === SOURCE_WRITE_NOT_AUTHORIZED)
              return askGroup('如果要保存这批课，可以直接说“按刚才的范围补录”。');
            return scoped;
          }
          let sharedHistoryHash: string | undefined;
          let groupSummary: string | undefined;
          if (historicalGroup) {
            const history = parseSharedHistory(args, now);
            if (!history.ok) return history;
            if (intentResolution !== 'clear') return askGroup('请补充这批课的学生、日期或出勤信息。');
            const scope = sharedHistoryScope([...earlier, sourceText], Number(history.value.sessions[0]!.day.slice(0, 4)));
            const range = validateSharedHistoryScope(scope, history.value.sessions);
            if (!range.ok) return range;
            if (scope.first !== undefined && earlier.length && isSharedHistoryReference(sourceText)) {
              const sourceHashes = new Set(earlier.map(intentHash));
              const previews = await tx.pendingAction.findMany({ where: { teacherId: options.teacherId, conversationId: options.conversationId,
                actionName: INTENT_ACTION, status: 'pending', expiresAtTs: { gt: now } },
                orderBy: [{ createdAtTs: 'desc' }, { id: 'desc' }], take: 8, select: { parameters: true } });
              for (const row of previews) {
                const priorPlan = decryptJsonFieldValue(options.cipher, row.parameters);
                if (!object(priorPlan) || !priorPlan.sharedHistoryHash || priorPlan.toolName !== definition.name
                  || typeof priorPlan.sourceHash !== 'string' || !sourceHashes.has(priorPlan.sourceHash)) continue;
                const before = parseSharedHistory(priorPlan.args, now);
                if (!before.ok) continue;
                if (intentHash(before.value.sessions.slice(0, scope.first)) !== intentHash(history.value.sessions))
                  return invalidSharedHistory('请按原补录清单的日期顺序选择前几堂，尚未补录');
                break;
              }
            }
            if (!requiresReview && (naturalGroup || followUp)) {
              const question = await groupBackfillFactQuestion(tx, options.teacherId, options.cipher, [...earlier, sourceText], history.value, attendanceConfirmed);
              if (question) return askGroup(question);
            }
            if (requiresReview) {
              const preview = await buildSharedHistoryCandidate(tx, options.teacherId, history.value, options.cipher);
              if (!preview.ok) return preview;
              sharedHistoryHash = intentHash(preview.value);
              groupSummary = `尚未保存。\n${sharedHistorySummary(preview.value)}`;
            }
          }
          const prior = await tx.pendingAction.findMany({ where: { teacherId: options.teacherId, conversationId: options.conversationId,
            actionName: INTENT_ACTION, status: 'consumed', ...(requiresReview && { autoSaveOnly: true }) }, orderBy: { createdAtTs: 'desc' } });
          for (const row of prior) {
            const plan = decryptJsonFieldValue(options.cipher, row.parameters);
            const replayArgs = object(plan) && object(plan.args) ? { ...plan.args } : undefined;
            if (definition.name === 'students.create.prepare' && replayArgs && args.namesakeDecision === undefined) delete replayArgs.namesakeDecision;
            if (object(plan) && plan.intentResolution === 'clear' && plan.sourceHash === sourceHash && plan.toolName === definition.name
              && intentHash(replayArgs) === intentHash(args)) return readDirectIntentReceipt(tx, options.cipher, toPendingActionData(row, options.cipher));
          }
          if (definition.name === 'lessons.complete.prepare' && Array.isArray(args.attendance)) {
            const absent = args.attendance.filter(row => object(row) && row.status === 'absent');
            const students = await tx.student.findMany({ where: { teacherId: options.teacherId, id: { in: args.attendance.filter(object).map(row => String(row.studentId)) } }, select: { id: true, name: true } });
            const utterance = decryptFieldValue(options.cipher, source.content);
            const names = students.map(student => ({id:student.id,name:decryptFieldValue(options.cipher, student.name)}));
            if (absent.some(row => {
              const student = names.find(item => item.id === (row as Record<string, unknown>).studentId);
              if (!student) return true;
              const index = utterance.indexOf(student.name), text = index < 0 ? '' : utterance.slice(index + student.name.length, index + student.name.length + 40);
              const match = /没来|缺席|请假|未到|没到|病假/u.exec(text);
              return !match || names.some(other => other.id !== student.id && text.slice(0, match.index).includes(other.name));
            })) return err(validationError('缺勤需要本轮原话或聊天记录中该学生的依据', 'attendance'));
          }
          if (definition.name === 'scheduling.cancel.prepare' && intentResolution !== 'clear') {
            return err(validationError(typeof clarificationQuestion === 'string' && clarificationQuestion.trim()
              ? clarificationQuestion.trim() : '请明确要删除的课程后再执行', 'scheduleId'));
          }
          const previous = await tx.pendingAction.findMany({ where: { teacherId: options.teacherId, conversationId: options.conversationId,
            status: 'pending', batchParentId: null, actionName: { in: [INTENT_ACTION, legacyIntentAction(definition.name)] } } });
          const siblingReviews = new Set<string>();
          let matchingReview: typeof previous[number] | undefined;
          if (historicalGroup) {
            for (const row of previous) {
              const plan = decryptJsonFieldValue(options.cipher, row.parameters);
              if (row.actionName !== INTENT_ACTION || !object(plan) || plan.toolName !== definition.name || plan.sourceTurnId !== source.id) continue;
              siblingReviews.add(row.id);
              if (sharedHistoryHash && plan.sharedHistoryHash === sharedHistoryHash && row.expiresAtTs > now
                && (!matchingReview || row.createdAtTs > matchingReview.createdAtTs)) matchingReview = row;
            }
          }
          const key = [options.executionId, options.sourceTurnId, definition.name,
            sharedHistoryHash ? { review: sharedHistoryHash, previous: [...siblingReviews].sort() } : args];
          if (!sharedHistoryHash && intentResolution === 'clear') key.push('clear');
          const toolCallId = `intent:${intentHash(key)}`;
          const existing = matchingReview ?? await tx.pendingAction.findUnique({ where: { teacherId_toolCallId: { teacherId: options.teacherId, toolCallId } } });
          if (existing) {
            const action = toPendingActionData(existing, options.cipher);
            siblingReviews.delete(existing.id);
            if (matchingReview && siblingReviews.size) await tx.pendingAction.updateMany({ where: { id: { in: [...siblingReviews] },
              teacherId: options.teacherId, status: 'pending' }, data: { status: 'cancelled', cancelledAtTs: now, updatedAtTs: now } });
            if (action.status === 'consumed' && intentResolution === 'clear' && (!requiresReview || existing.autoSaveOnly))
              return readDirectIntentReceipt(tx, options.cipher, action);
            return ok({ pendingActionId: action.id, toolCallId: action.toolCallId, summary: action.afterSummary,
              status: action.status === 'consumed' ? 'already_saved' : action.status === 'pending' ? 'pending_confirmation' : action.status,
              saved: action.status === 'consumed' });
          }
          const time = (value: string) => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value));
          const impact = completedVoid ? `\n\n已完成课程：${time(completedVoid.scheduledStart)} 至 ${time(completedVoid.scheduledEnd)}（北京时间）。删除后撤销出勤，不记缺勤；${completedVoid.rows.map(row => `${row.studentName}退回 ${row.refund} 课时，余额 ${row.balance} → ${row.balance + row.refund}`).join('；')}。保留原流水和审计记录。` : '';
          let materialPreview = '';
          if (materialReview && (intentResolution === 'clear' || typeof args.eventId === 'string' && typeof args.candidateId === 'string' && Number.isInteger(args.version))) {
            const preview = await previewMaterialCandidate(createCaptureService({ prisma: tx as unknown as PrismaClient, cipher: options.cipher }),
              options.teacherId, args);
            if (!preview.ok) return preview;
            materialPreview = `${preview.value}\n`;
          }
          const summaryArgs = definition.name === 'materials.candidates.archive.prepare' && args.visibility === undefined
            ? { ...args, visibility: 'internal_only' } : args;
          let correctionSummary: string | undefined;
          let attendanceCorrectionHash: string | undefined;
          if (attendanceCorrection && (requiresReview || intentResolution !== 'clear') && !clarificationQuestion) {
            const preview = await previewLessonStatusCorrectionProposal(tx, options.cipher, options.teacherId, args);
            if (!preview.ok) return preview;
            correctionSummary = preview.value.summary;
            attendanceCorrectionHash = intentHash(preview.value.parameters);
          }
          const summary = (clarificationQuestion ? `请确认：${clarificationQuestion}\n` : '') + materialPreview
            + (groupSummary ?? correctionSummary ?? intentSummary(definition.name, summaryArgs, intent, await intentStudentNames(tx, options.cipher, options.teacherId, args))) + impact;
          if (summary.length > MAX_INTENT_SUMMARY) return err(validationError('确认内容过长，请分次整理', 'arguments'));
          if (definition.name === 'students.create.prepare') {
            await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${options.teacherId}))::text`;
            const decision = await resolveStudentCreation(tx, options.cipher, { teacherId: options.teacherId,
              conversationId: options.conversationId, sourceTurnId: source.id, source: decryptFieldValue(options.cipher, source.content), args });
            if (!decision.ok) return decision;
            if ('response' in decision.value) return ok(decision.value.response);
            Object.assign(args, decision.value.args);
          }
          const body = { version: 1 as const, toolName: definition.name, args, intent, taskId: options.taskId, executionId: options.executionId,
            sourceTurnId: source.id, sourceSeq: source.seq, sourceHash,
            referenceTime: now.toISOString(), contextEpoch: task.contextEpoch, ...(completedVoid && { completedVoid }),
            ...(attendanceCorrectionHash && { attendanceCorrectionHash }),
            ...(sharedHistoryHash && { sharedHistoryHash }),
            ...(typeof intentResolution === 'string' ? { intentResolution: intentResolution as DeferredIntentPlan['intentResolution'] } : {}) };
          const parameters = { ...body, planHash: intentHash(body) };
          const obsolete = previous.filter(row => {
            if (row.actionName !== INTENT_ACTION) return row.createdAtTs <= source.createdAtTs && row.batchTaskId === null;
            const plan = decryptJsonFieldValue(options.cipher, row.parameters);
            return object(plan) && (typeof plan.sourceSeq === 'number' && plan.sourceSeq < source.seq!
              || definition.name === 'students.intake.prepare' && plan.toolName === definition.name && plan.sourceTurnId === source.id
              || siblingReviews.has(row.id) || row.id === replaceIntentId);
          });
          if (replaceIntentId && !previous.some(row => row.id === replaceIntentId && row.actionName === INTENT_ACTION))
            return err(notFound('要修订的意图卡不存在或已失效'));
          if (obsolete.length) await tx.pendingAction.updateMany({ where: { id: { in: obsolete.map(row => row.id) }, teacherId: options.teacherId, status: 'pending' },
            data: { status: 'cancelled', cancelledAtTs: now, updatedAtTs: now } });
          const pending = createPendingActionService({ prisma: tx, cipher: options.cipher, actionTokenSigner: options.signer,
            conversationOwner: { async getOwnedConversation() { return ok({ id: conversation.id, status: conversation.status }); } } });
          const created = await pending.createPendingAction({ teacherId: options.teacherId, conversationId: options.conversationId, toolCallId,
            actionName: INTENT_ACTION, target: { type: 'TeacherPreference', id: options.teacherId }, parameters, beforeSummary: null, afterSummary: summary });
          if (!created.ok) throw new IntentRollback(created);
          if (intentResolution === 'clear' && !requiresReview && (definition.name !== 'scheduling.cancel.prepare' || cancelDirectEligible)) {
            const executed = await executeDirectIntent(tx, options, created.value.pendingAction, parameters, now);
            if (!executed.ok) throw new IntentRollback(executed);
            return executed;
          }
          return ok({ pendingActionId: created.value.pendingAction.id, toolCallId, summary, status: 'pending_confirmation', saved: false });
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
      } catch (cause) {
        if (cause instanceof Prisma.PrismaClientKnownRequestError && cause.code === 'P2034' && attempt < 3) continue;
        // Prepare adapters turn database serialization errors into Result errors.
        // The owning transaction has rolled back, so retrying cannot duplicate writes.
        if (cause instanceof IntentRollback && !cause.result.ok && cause.result.error.code === 'INTERNAL_ERROR' && attempt < 3) continue;
        return cause instanceof IntentRollback ? cause.result : err(internalError('本次操作未能保存，请稍后重试'));
      } }
      return err(internalError('本次操作未能保存，请稍后重试'));
    });
  } };
}
