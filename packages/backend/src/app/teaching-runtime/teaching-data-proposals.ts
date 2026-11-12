import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { err, notFound, ok, validationError } from '@teacher-platform/contracts';
import { createPendingActionService, type ActionTokenSigner, type CreatePendingActionInput } from '../../features/pending-action/index.js';
import { createStudentService } from '../../features/students/index.js';
import { createScheduleService } from '../../features/scheduling/index.js';
import { createLessonService } from '../../features/lessons/index.js';
import { createPaymentService } from '../../features/payments/index.js';
import { inferPaymentLessons } from '../../features/payments/payment-service.js';
import { createMemoService } from '../../features/memos/index.js';
import { createFeedbackService } from '../../features/feedback/index.js';
import type { FieldCipher } from '../../shared/field-encryption/index.js';
import type { ToolRegistry } from '../../shared/tool-registry/types.js';
import { createConfirmationGateway } from '../confirmation/confirmation-gateway.js';
import { previewCompletedScheduleVoid } from '../confirmation/completed-schedule-void.js';
import { createAssembleParentFeedbackContextUseCase } from '../use-cases/assemble-parent-feedback-context/index.js';
import type { AssembleParentFeedbackContextResult } from '../use-cases/assemble-parent-feedback-context/types.js';
import { buildFeedbackDraftConfirmationArgs, parseFeedbackDraftProposalArgs } from './feedback-draft-proposal-arguments.js';

interface Options {
  getClient: () => Promise<PrismaClient>;
  teacherId: string;
  conversationId: string;
  signer: ActionTokenSigner;
  cipher: FieldCipher;
}

const string = { type: 'string' };
const timestamp = { type: 'string', description: '带时区的 RFC3339 时间' };
const object = (properties: Record<string, unknown>, required: string[]) => ({
  type: 'object', properties, required, additionalProperties: false,
});

const proposals = [
  { tool: 'students.updateProfile.prepare', action: 'students.updateProfile', description: '修改已有学生姓名、年级、阶段目标或每节单价；单价用unitPriceCents整数分（200元=20000分）；教师明确要求即可保存并可撤回',
    parameters: object({ studentId: string, changes: object({ name: string, grade: string, unitPriceCents: { type: 'integer', minimum: 0, description: '每节单价，单位分。200元填写20000，不得自行推测' }, stageGoal: { type: ['string', 'null'] } }, []) }, ['studentId', 'changes']) },
  { tool: 'scheduling.reschedule.prepare', action: 'scheduling.reschedule', description: '准备已有课程改期确认卡；不影响课时或原完课流水',
    parameters: object({ scheduleId: string, replacement: object({ scheduledStart: timestamp, scheduledEnd: timestamp }, ['scheduledStart', 'scheduledEnd']) }, ['scheduleId', 'replacement']) },
  { tool: 'scheduling.cancel.prepare', action: 'scheduling.cancel', description: '删除或取消当前老师的一条课程；指令明确且课程未完成、无出勤和扣课流水时直接执行并可撤回，对象不清时先询问。已完成课程展示确认卡，确认后按原扣课退回实际课时',
    parameters: object({ scheduleId: string }, ['scheduleId']) },
  { tool: 'students.updateStatus.prepare', action: 'students.updateStatus', description: '准备暂停、恢复或结束已有学生状态的确认卡；不删除档案和账本',
    parameters: object({ studentId: string, status: { type: 'string', enum: ['active', 'paused', 'finished'] } }, ['studentId', 'status']) },
  { tool: 'lessons.updateRecord.prepare', action: 'lessons.updateRecord', description: '准备修订已有课次的教学进度、学生状态、作业或教师备注的确认卡；不改课时',
    parameters: object({ lessonId: string, changes: object({ progress: { type: ['string', 'null'] }, studentState: { type: ['string', 'null'] }, homework: { type: ['string', 'null'] }, teacherNote: { type: ['string', 'null'] } }, []) }, ['lessonId', 'changes']) },
  { tool: 'payments.create.prepare', action: 'payments.create', description: '登记学生缴费；amount单位元（2000元填2000），老师未说付款日期时省略paidAt，平台用今天；未说节数时省略lessonCount，由平台按正式单价或上次有效缴费换算，不要自行编数',
    parameters: object({ studentId: string, amount: { type: 'number' }, lessonCount: { type: 'integer' }, paidAt: timestamp, note: string }, ['studentId', 'amount']) },
  { tool: 'payments.update.prepare', action: 'payments.update', description: '准备更正已有缴费记录的确认卡；先查缴费 ID，不得编造金额或课时',
    parameters: object({ paymentId: string, changes: object({ amount: { type: 'number' }, lessonCount: { type: 'integer' }, paidAt: timestamp, note: { type: ['string', 'null'] } }, []) }, ['paymentId', 'changes']) },
  { tool: 'students.records.capture.prepare', action: 'students.records.capture', description: '在指定学生档案下保存自由文字的教学内容、观察、个人备忘或跟进说明；可由Agent整理正文并保留教师原话，类别可省略。不需要上课起止时间或其他同班学生姓名，不创建课表、出勤或扣课流水；默认内部可见，教师确认后保存',
    parameters: object({ studentId: string, category: { type: 'string', enum: ['assessment', 'lesson_observation', 'parent_communication', 'learning_state', 'homework', 'goal', 'achievement', 'concern', 'agreement', 'follow_up', 'general_note'] },
      summary: { type: 'string', description: '按教师意思整理的自由正文，不要求栏目模板；可省略并保留原话' }, occurredAt: timestamp,
      sourceText: { type: 'string', description: '教师提供的来源原文；可省略，由平台保留本轮教师原话' }, sourceEntityType: string, sourceEntityId: string,
      confidence: { type: 'string', enum: ['high', 'medium', 'low'] }, visibility: { type: 'string', enum: ['internal_only', 'parent_shareable', 'needs_review'] }, importance: { type: 'string', enum: ['normal', 'important', 'critical'] } }, ['studentId', 'category', 'summary', 'sourceText']) },
  { tool: 'memos.update.prepare', action: 'memos.update', description: '准备修改已有备忘的确认卡；仅教师本轮明确要求修改备忘时使用',
    parameters: object({ memoId: string, changes: object({ title: string, content: string, dueAt: { type: ['string', 'null'] }, tags: {} }, []) }, ['memoId', 'changes']) },
  { tool: 'memos.updateStatus.prepare', action: 'memos.updateStatus', description: '准备完成、恢复或归档待办的确认卡；不修改备忘正文',
    parameters: object({ memoId: string, status: { type: 'string', enum: ['active', 'done', 'archived'] } }, ['memoId', 'status']) },
  { tool: 'feedback.updateContent.prepare', action: 'feedback.updateContent', description: '准备修改已有家长反馈草稿正文或标题的确认卡；不能表示已经发送',
    parameters: object({ feedbackId: string, changes: object({ title: string, content: string }, []) }, ['feedbackId', 'changes']) },
  { tool: 'feedback.updateStatus.prepare', action: 'feedback.updateStatus', description: '准备更新家长反馈状态的确认卡；sent 仅用于教师明确说明自己已经发送，平台不代发',
    parameters: object({ feedbackId: string, status: { type: 'string', enum: ['draft', 'reviewed', 'sent', 'archived'] }, sentAt: timestamp }, ['feedbackId', 'status']) },
  { tool: 'feedback.draft.create.prepare', action: 'feedback.draft.create', description: '准备家长反馈草稿确认卡；仅使用当前已确认且允许分享的资料，确认后仍为待核对，不会发送',
    parameters: object({ studentId: string, lessonIds: { type: 'array', items: string }, recordIds: { type: 'array', items: string }, title: string, content: string }, ['studentId', 'title', 'content']) },
] as const;

export const TEACHING_DATA_PROPOSAL_NAMES = proposals.map(item => item.tool);

/** Formal DSH can only prepare existing confirmation actions. All ownership,
 * version and field rules are delegated to the same gateway as the web flow. */
export function registerTeachingDataProposals(registry: ToolRegistry, options: Options): void {
  for (const proposal of proposals) {
    registry.register({ name: proposal.tool, description: proposal.description, sideEffect: 'create', parameters: proposal.parameters },
      async (args, context) => {
        if (context.teacherId !== options.teacherId) return err(notFound('会话不存在'));
        if (proposal.action === 'students.records.capture'
          && (!args || typeof args !== 'object' || Array.isArray(args)
            || typeof (args as Record<string, unknown>).sourceText !== 'string'
            || !(args as Record<string, string>).sourceText.trim())) {
          return err(validationError('学生记录需要保留教师提供的原始内容', 'sourceText'));
        }
        const parsedFeedbackProposal = proposal.action === 'feedback.draft.create'
          ? parseFeedbackDraftProposalArgs(args) : undefined;
        if (parsedFeedbackProposal && !parsedFeedbackProposal.ok) return parsedFeedbackProposal;
        const feedbackProposalArgs = parsedFeedbackProposal?.ok === true ? parsedFeedbackProposal.value : undefined;
        const db = await options.getClient();
        const students = createStudentService({ getClient: async () => db });
        const schedules = createScheduleService({ getClient: async () => db, cipher: options.cipher });
        const lessons = createLessonService({ getClient: async () => db, cipher: options.cipher });
        const payments = createPaymentService({ getClient: async () => db, cipher: options.cipher });
        const memos = createMemoService({ prisma: db, cipher: options.cipher });
        const feedback = createFeedbackService({ prisma: db, cipher: options.cipher });
        const pending = createPendingActionService({ prisma: db, cipher: options.cipher,
          actionTokenSigner: options.signer,
          conversationOwner: { async getOwnedConversation(input) {
            const row = await db.conversation.findFirst({ where: { id: input.conversationId, teacherId: input.teacherId, status: 'active' } });
            return row ? ok({ id: row.id, status: row.status }) : err(notFound('会话不存在'));
          } },
        });
        const gateway = createConfirmationGateway({
          pendingActions: { async createPendingAction(intent: CreatePendingActionInput) {
            const prefix = `data-proposal:${createHash('sha256').update(JSON.stringify([
              intent.teacherId, intent.conversationId, intent.actionName, intent.target, intent.parameters,
            ])).digest('hex')}`;
            const previous = await db.pendingAction.findMany({ where: { teacherId: intent.teacherId,
              conversationId: intent.conversationId, toolCallId: { startsWith: prefix } }, orderBy: { createdAtTs: 'desc' } });
            const now = await db.$queryRaw<Array<{ now: Date }>>`SELECT CURRENT_TIMESTAMP AS "now"`;
            const reusable = previous.find(row => row.status === 'consumed' || row.status === 'executing'
              || row.status === 'pending' && row.expiresAtTs > now[0]!.now);
            return pending.createPendingAction({ ...intent, toolCallId: reusable?.toolCallId ?? `${prefix}:${previous.length}` });
          } },
          schedules, students, completedScheduleVoid: (teacherId, scheduleId) => previewCompletedScheduleVoid(db, teacherId, scheduleId, options.cipher),
          editOwners: {
            studentProfiles: { async getOwnedStudentProfile(input) {
              const result = await students.getStudent(input.studentId);
              return result.ok && result.value.teacherId !== input.teacherId ? err(notFound('学生不存在')) : result;
            } },
            scheduleReschedules: schedules,
            lessonRecords: lessons,
            payments,
            memos: { getOwnedMemo: input => memos.getMemo(input) },
            feedback: { getOwnedFeedback: input => feedback.getFeedback(input) },
          },
        });
        let confirmationArgs = args;
        if (proposal.action === 'payments.create' && args && typeof args === 'object' && !Array.isArray(args)) {
          const paymentArgs = args as Record<string, unknown>;
          if (paymentArgs.lessonCount === undefined && typeof paymentArgs.studentId === 'string' && typeof paymentArgs.amount === 'number') {
            const inferred = await inferPaymentLessons(db, options.teacherId, paymentArgs.studentId, paymentArgs.amount);
            if (!inferred.ok) return inferred;
            if (paymentArgs.note !== undefined && typeof paymentArgs.note !== 'string') return err(validationError('note 必须是字符串', 'note'));
            confirmationArgs = { ...paymentArgs, lessonCount: inferred.value.lessonCount,
              note: [paymentArgs.note, inferred.value.explanation].filter(Boolean).join('；') };
          }
        }
        if (proposal.action === 'feedback.draft.create') {
          const proposalArgs = feedbackProposalArgs;
          if (!proposalArgs) return err(validationError('家长反馈草稿参数无效', 'args'));
          const selections: Array<{ lessonIds?: string[]; recordIds?: string[] }> = [];
          if (proposalArgs.lessonIds !== undefined) selections.push({ lessonIds: proposalArgs.lessonIds });
          if (proposalArgs.recordIds !== undefined) selections.push({ recordIds: proposalArgs.recordIds });
          if (selections.length === 0) selections.push({});

          const assembler = createAssembleParentFeedbackContextUseCase({ prisma: db, cipher: options.cipher });
          const contexts: AssembleParentFeedbackContextResult[] = [];
          for (const selection of selections) {
            const assembled = await assembler.execute({ teacherId: options.teacherId,
              studentId: proposalArgs.studentId, ...selection });
            if (!assembled.ok) return assembled;
            contexts.push(assembled.value);
          }
          if (!contexts.some(context => context.evidence.length > 0)) {
            return err(validationError('没有可用于家长反馈的已确认资料，请先核对教学记录', 'evidence'));
          }
          const confirmation = buildFeedbackDraftConfirmationArgs(proposalArgs, contexts);
          if (!confirmation.ok) return confirmation;
          confirmationArgs = confirmation.value;
        }
        const requested = await gateway.requestConfirmation({ teacherId: options.teacherId,
          conversationId: options.conversationId, toolCallId: proposal.tool, toolName: proposal.action, args: confirmationArgs });
        if (!requested.ok) return requested;
        const action = await pending.getPendingAction({ teacherId: options.teacherId, pendingActionId: requested.value.pendingActionId });
        if (!action.ok) return action;
        return ok({ pendingActionId: action.value.pendingAction.id, toolCallId: action.value.pendingAction.toolCallId,
          summary: requested.value.summary,
          status: action.value.pendingAction.status === 'consumed' ? 'already_saved' : 'pending_confirmation',
          saved: action.value.pendingAction.status === 'consumed' });
      });
  }
}
