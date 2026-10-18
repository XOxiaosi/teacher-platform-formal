import { createHash } from 'node:crypto';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import type { PrismaClient } from '@prisma/client';
import { err, ok, notFound, validationError } from '@teacher-platform/contracts';
import { createPendingActionService, type ActionTokenSigner } from '../../features/pending-action/index.js';
import type { ToolRegistry } from '../../shared/tool-registry/types.js';
import type { FieldCipher } from '../../shared/field-encryption/index.js';
import { createCaptureService } from '../../features/capture/index.js';
import type { CaptureService } from '../../features/capture/types.js';
import { createTeacherPreferencesService } from '../../features/teacher-preferences/teacher-preferences-service.js';
import { registerTeacherPreferencesAssistantTools } from './teacher-preferences-assistant.js';
import { registerRecurringSchedulingProposals } from './recurring-scheduling-proposals.js';
import { registerMaterialCandidateAssistantTools } from './material-candidate-assistant.js';
import { registerCommunicationProposalTools, type CommunicationCreateProposal } from './communication-proposals.js';
import { createCommunicationService } from '../../features/student-communications/index.js';
import { parseCreateCandidate, type CreateAction } from '../confirmation/teaching-create-actions.js';
import { registerHistoricalCompletionProposal } from './historical-completion-proposal.js';
import { registerSharedHistoricalCompletionProposal } from './shared-historical-completion-proposal.js';
import { registerStudentIntakeProposal } from './student-intake-proposal.js';
import { registerHistoricalMemberZeroProposal } from './historical-member-zero-proposal.js';
import { registerLessonActionProposals } from './lesson-action-proposals.js';
import { registerLessonStatusCorrectionProposal } from './lesson-status-correction-proposal.js';
import { registerTeachingDataProposals } from './teaching-data-proposals.js';
import type { ExplicitStudentCreateDetails, TeachingRequestPolicy } from './teaching-request-policy.js';

interface Options {
  getClient: () => Promise<PrismaClient>; teacherId: string; conversationId: string;
  signer: ActionTokenSigner; cipher: FieldCipher;
  taskId?: string; executionId?: string; studentCreateAuthorization?: ExplicitStudentCreateDetails;
  intakeAuthorization?: TeachingRequestPolicy['intakeAuthorization'];
  /** Draft registration only; deferredIntentRegistry must wrap these handlers. */
  deferIntent?: boolean;
  /** Server-only: supplied from an already claimed assistant.intent snapshot. */
  confirmedIntent?: { toolName: string; args: Record<string, unknown> };
}

function confirmedIntakeAuthorization(options: Options): TeachingRequestPolicy['intakeAuthorization'] {
  if (options.confirmedIntent?.toolName !== 'students.intake.prepare') return options.intakeAuthorization;
  const args = options.confirmedIntent.args;
  const students = Array.isArray(args.students) ? args.students : [];
  const writes = ['students.create.prepare'];
  if (students.some(s => s && typeof s === 'object' && s.payment !== undefined)) writes.push('payments.create.prepare');
  if (args.weeklySchedule !== undefined || args.weeklySchedules !== undefined || args.onceSchedule !== undefined) writes.push('scheduling.prepare');
  if (Array.isArray(args.historySessions) && args.historySessions.length) writes.push('lessons.backfillGroupComplete.prepare');
  if (students.some(s => s && typeof s === 'object' && s.unitPriceCents !== undefined)) writes.push('students.unitPrice.prepare');
  return { students: students.filter(s => s && typeof s === 'object' && typeof s.name === 'string' && typeof s.grade === 'string')
    .map(s => ({ name: s.name as string, grade: s.grade as string,
      ...(typeof s.studentId === 'string' ? { studentId: s.studentId } : {}),
      ...(typeof s.unitPriceCents === 'number' ? { unitPriceCents: s.unitPriceCents } : {}) })), writes };
}

function createConversationPendingActions(db: PrismaClient, options: Options) {
  return createPendingActionService({ prisma: db, cipher: options.cipher, actionTokenSigner: options.signer,
    conversationOwner: { async getOwnedConversation(input) {
      const row = await db.conversation.findFirst({ where: {
        id: input.conversationId, teacherId: input.teacherId, status: 'active',
      }, select: { id: true, status: true } });
      return row ? ok({ id: row.id, status: row.status }) : err(notFound('会话不存在'));
    } },
  });
}

/** Build validated snapshots; the runtime decides automatic save versus confirmation. */
export function registerTeachingProposals(registry: ToolRegistry, options: Options): void {
  const { teacherId, conversationId } = options;
  registerHistoricalCompletionProposal(registry, options);
  registerSharedHistoricalCompletionProposal(registry, options);
  const intakeAuthorization = confirmedIntakeAuthorization(options);
  if (intakeAuthorization || options.deferIntent || options.confirmedIntent) registerStudentIntakeProposal(registry, { ...options, intakeAuthorization });
  registerHistoricalMemberZeroProposal(registry, options);
  registerLessonActionProposals(registry, options);
  registerLessonStatusCorrectionProposal(registry, options);
  registerTeachingDataProposals(registry, options);
  registerRecurringSchedulingProposals(registry, options);
  const captureReads: Pick<CaptureService, 'list' | 'get'> = {
    async list(input) {
      const db = await options.getClient();
      return createCaptureService({ prisma: db, getClient: options.getClient, cipher: options.cipher }).list(input);
    },
    async get(input) {
      const db = await options.getClient();
      return createCaptureService({ prisma: db, getClient: options.getClient, cipher: options.cipher }).get(input);
    },
  };
  registerMaterialCandidateAssistantTools(registry, {
    capture: captureReads,
    pendingActions: {
      async createPendingAction(input) {
        const db = await options.getClient();
        return createConversationPendingActions(db, options).createPendingAction(input);
      },
      async listForConversationToolCalls(input) {
        const db = await options.getClient();
        return createConversationPendingActions(db, options).listForConversationToolCalls(input);
      },
    },
    getClient: options.getClient, teacherId, conversationId,
  });
  registerCommunicationProposalTools(registry, {
    communications: createCommunicationService({ getClient: options.getClient, cipher: options.cipher, auditSource: 'agent' }),
    async prepareCreate(input: CommunicationCreateProposal) {
      const db = await options.getClient();
      if (!(input.occurredAt instanceof Date) || !Number.isFinite(input.occurredAt.getTime())) {
        return err(validationError('沟通发生时间无效', 'occurredAt'));
      }
      const student = await db.student.findFirst({ where: { id: input.studentId, teacherId }, select: { id: true, name: true } });
      if (!student) return err(notFound('学生不存在'));
      if (input.relatedRecordId && !await db.studentRecord.findFirst({ where: {
        id: input.relatedRecordId, teacherId, studentId: input.studentId,
        reviewStatus: { notIn: ['rejected', 'superseded'] },
      }, select: { id: true } })) return err(notFound('关联教学记录不存在'));

      const parameters = {
        studentId: input.studentId,
        occurredAt: input.occurredAt.toISOString(),
        summary: input.summary,
        direction: input.direction,
        ...(input.channel !== undefined ? { channel: input.channel } : {}),
        ...(input.parentType !== undefined ? { parentType: input.parentType } : {}),
        ...(input.parentConcerns !== undefined ? { parentConcerns: input.parentConcerns } : {}),
        ...(input.teacherResponses !== undefined ? { teacherResponses: input.teacherResponses } : {}),
        ...(input.agreements !== undefined ? { agreements: input.agreements } : {}),
        ...(input.followUps !== undefined ? { followUps: input.followUps } : {}),
        ...(input.nextContactAtTs !== undefined ? { nextContactAtTs: input.nextContactAtTs.toISOString() } : {}),
        ...(input.relatedRecordId !== undefined ? { relatedRecordId: input.relatedRecordId } : {}),
        sourceText: input.sourceText,
        reviewStatus: 'candidate' as const,
        visibility: 'needs_review' as const,
      };
      const afterSummary = [
        `学生：${student.name}`,
        `发生时间：${parameters.occurredAt}`,
        `方向：${input.direction}`,
        `渠道：${input.channel ?? '未提供'}`,
        `摘要：${input.summary}`,
        ...(input.parentType ? [`家长类型：${input.parentType}`] : []),
        ...(input.parentConcerns?.length ? [`家长关注：${input.parentConcerns.join('；')}`] : []),
        ...(input.teacherResponses?.length ? [`教师回应：${input.teacherResponses.join('；')}`] : []),
        ...(input.agreements?.length ? [`双方共识：${input.agreements.join('；')}`] : []),
        ...(input.followUps?.length ? [`后续跟进：${input.followUps.join('；')}`] : []),
        ...(input.nextContactAtTs ? [`下次联系：${input.nextContactAtTs.toISOString()}`] : []),
        ...(input.relatedRecordId ? [`关联教学记录：${input.relatedRecordId}`] : []),
        `原始说明：${input.sourceText}`,
        '保存为家长沟通记录。',
      ].join('\n');
      if (afterSummary.length > 950) return err(validationError('沟通内容过长，无法在确认卡中完整核对；请缩短内容后重试', 'arguments'));

      const actionName = 'communications.create' as const;
      const candidateKey = `proposal:${createHash('sha256').update(JSON.stringify([
        teacherId, conversationId, actionName, parameters,
      ])).digest('hex')}`;
      const now = await createDatabaseTrustedClock(db).now();
      if (!now.ok) return now;
      const previous = await db.pendingAction.findMany({ where: {
        teacherId, conversationId, toolCallId: { startsWith: candidateKey },
      }, orderBy: { createdAtTs: 'desc' }, select: { toolCallId: true, status: true, expiresAtTs: true } });
      const reusable = previous.find(row => row.status === 'consumed' || row.status === 'executing'
        || (row.status === 'pending' && row.expiresAtTs > now.value));
      const toolCallId = reusable?.toolCallId ?? `${candidateKey}:${previous.length}`;
      const created = await createConversationPendingActions(db, options).createPendingAction({
        teacherId, conversationId, toolCallId, actionName,
        target: { type: 'Student', id: student.id }, parameters,
        beforeSummary: null, afterSummary,
      });
      if (!created.ok) return created;
      return ok({ pendingActionId: created.value.pendingAction.id, toolCallId: created.value.pendingAction.toolCallId, summary: afterSummary,
        status: created.value.pendingAction.status === 'consumed' ? 'already_saved'
          : created.value.pendingAction.status === 'pending' ? 'pending_confirmation' : created.value.pendingAction.status,
        saved: created.value.pendingAction.status === 'consumed' });
    },
  });
  registerTeacherPreferencesAssistantTools(registry, {
    preferences: createTeacherPreferencesService({ getClient: options.getClient, cipher: options.cipher }),
    async prepareUpdate(input) {
      const db = await options.getClient();
      const actionName = 'teacher.preferences.update' as const;
      const parameters = { background: input.background, expression: input.expression, expectedRevision: input.expectedRevision };
      const candidateKey = `proposal:${createHash('sha256').update(JSON.stringify([
        input.teacherId, conversationId, actionName, parameters,
      ])).digest('hex')}`;
      const now = await createDatabaseTrustedClock(db).now();
      if (!now.ok) return now;
      const previous = await db.pendingAction.findMany({ where: {
        teacherId, conversationId, toolCallId: { startsWith: candidateKey },
      }, orderBy: { createdAtTs: 'desc' }, select: { toolCallId: true, status: true, expiresAtTs: true } });
      const reusable = previous.find(row => row.status === 'consumed' || row.status === 'executing'
        || (row.status === 'pending' && row.expiresAtTs > now.value));
      const toolCallId = reusable?.toolCallId ?? `${candidateKey}:${previous.length}`;
      const summary = `教学背景：${input.background || '（清空）'}；表达偏好：${input.expression || '（清空）'}`;
      const created = await createConversationPendingActions(db, options).createPendingAction({
        teacherId: input.teacherId, conversationId, toolCallId, actionName,
        target: { type: 'TeacherPreference', id: input.teacherId }, parameters,
        beforeSummary: null, afterSummary: summary,
      });
      if (!created.ok) return created;
      return ok({ pendingActionId: created.value.pendingAction.id, toolCallId: created.value.pendingAction.toolCallId, summary,
        status: created.value.pendingAction.status === 'consumed' ? 'already_saved'
          : created.value.pendingAction.status === 'pending' ? 'pending_confirmation' : created.value.pendingAction.status,
        saved: created.value.pendingAction.status === 'consumed' });
    },
  });
  for (const action of ['students.create', 'scheduling.create', 'memos.create'] as const) {
    const schedule = action === 'scheduling.create';
    const student = action === 'students.create';
    registry.register({ name: student ? 'students.create.prepare' : schedule ? 'scheduling.prepare' : 'memos.prepare', sideEffect: 'create',
      description: student ? '准备新建学生档案的确认卡，确认前不保存；先查询并核对是否已有同名学生'
        : schedule ? '准备单次或每周重复课程的一张确认卡，不保存课程、不扣课。按已知名单和时间直接准备；地点可待补，形式按人数推定，每周未指定起始日期时按北京时间建议最近未开始的一次；教师确认后保存' : '保存教师待办、提醒或独立备忘，正文自由，未给提醒时间可省略；学生档案下的教学内容或个人备注另有学生记录工具可选，不创建课程或扣课，教师确认后保存',
      parameters: { type: 'object', additionalProperties: false,
        properties: student ? { name: { type: 'string' }, grade: { type: 'string' }, source: { type: 'string' }, stageGoal: { type: 'string' } }
          : schedule ? {
          day: { type: 'string', description: '北京时间 YYYY-MM-DD；单次必填，每周可省略由可信时钟计算最近一次' }, start: { type: 'string', description: 'HH:mm' }, end: { type: 'string', description: 'HH:mm' },
          location: { type: 'string', description: '未提供可省略，显示待补充，不阻塞排课' }, participants: { type: 'array', description: '本教师的学生 ID 数组，必须先调用 students.list/get 获取 id，不能传姓名或编造编号', items: { type: 'string' } }, format: { type: 'string', enum: ['一对一', '小班'], description: '教师明确形式时保留；小班可暂时只有一人。未明确时，一人默认一对一，多人默认小班' },
          recurrence: { type: 'string', enum: ['once', 'weekly'] },
          weekdays: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 7 }, description: '每周的星期，周一1至周日7；未传时从明确day推定' },
          endDate: { type: 'string', description: '每周重复的可选结束日期 YYYY-MM-DD；未提供不要追问或编造' }, note: { type: 'string' },
        } : { title: { type: 'string' }, content: { type: 'string' }, dueAt: { type: 'string', description: '带时区的明确时间，未明确时不要编造' } },
        required: student ? ['name', 'grade'] : schedule ? ['start', 'end', 'participants', 'recurrence'] : ['title', 'content'],
      },
    }, async (args, context) => {
      if (context.teacherId !== teacherId) return err(notFound('会话不存在'));
      return prepare(action, args);
    });
  }
  async function prepare(action: CreateAction, args: unknown) {
    const db = await options.getClient();
    const now = await createDatabaseTrustedClock(db).now(); if (!now.ok) return now;
    const parsed = parseCreateCandidate(action, args, now.value); if (!parsed.ok) return parsed;
    const { kind, ...candidate } = parsed.value;
    const students = kind === 'schedule' ? await db.student.findMany({
      where: { teacherId, id: { in: (parsed.value as { participants: string[] }).participants } },
      orderBy: { id: 'asc' }, select: { id: true, name: true, updatedAtTs: true },
    }) : [];
    if (parsed.value.kind === 'schedule' && students.length !== parsed.value.participants.length) return err(notFound('参与学生不存在'));
    const parameters = { candidate, studentVersions: Object.fromEntries(students.map(student => [student.id, student.updatedAtTs.toISOString()])) };
    const candidateKey = `proposal:${createHash('sha256').update(JSON.stringify([teacherId, conversationId, action, parameters])).digest('hex')}`;
    // Reuse a live candidate or a committed receipt, but permit a fresh proposal
    // after cancellation/expiry. Student-version changes produce a new key.
    const previous = await db.pendingAction.findMany({ where: { teacherId, conversationId,
      toolCallId: { startsWith: candidateKey } }, orderBy: { createdAtTs: 'desc' } });
    const reusable = previous.find(row => row.status === 'consumed'
      || row.status === 'executing' || (row.status === 'pending' && row.expiresAtTs > now.value));
    // Replay a committed proposal before checking for a same-name student:
    // the successful command itself created that student. New proposals still
    // require duplicate checking, and confirmation rechecks atomically.
    if (parsed.value.kind === 'student' && reusable?.status !== 'consumed') {
      const duplicate = await db.student.findFirst({ where: { teacherId, name: parsed.value.name, grade: parsed.value.grade }, select: { id: true } });
      if (duplicate) return err(notFound('已有同名同年级学生，请先查看并核对现有档案'));
    }
    const toolCallId = reusable?.toolCallId ?? `${candidateKey}:${previous.length}`;
    const value = parsed.value;
    const summary = value.kind === 'student' ? `登记学生：${value.name}，${value.grade}${value.stageGoal ? `；阶段目标：${value.stageGoal}` : ''}`
      : value.kind === 'schedule'
      ? `${value.day}${value.recurrence === 'weekly' ? ` 起，${value.weekdays.map(day => `每周${'一二三四五六日'[day - 1]}`).join('、')}` : ''} ${value.start}–${value.end}（北京时间），${students.map(student => student.name).join('、')}，${value.format}，地点：${value.location}；${value.recurrence === 'weekly' ? value.endDate ? `至 ${value.endDate}` : '未设置结束日期' : '仅本次'}，保存不扣课${value.note ? `；备注：${value.note}` : ''}`
      : `${value.title}：${value.content}${value.dueAt ? `；时间：${new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short' }).format(new Date(value.dueAt))}（北京时间）` : '；未设置提醒时间'}`;
    const pending = createConversationPendingActions(db, options);
    const result = await pending.createPendingAction({ teacherId, conversationId, toolCallId, actionName: action,
      target: { type: kind === 'schedule' ? 'Schedule' : kind === 'student' ? 'Student' : 'Memo', id: toolCallId }, parameters,
      beforeSummary: null, afterSummary: summary });
    if (!result.ok) return result;
    return ok({ pendingActionId: result.value.pendingAction.id, toolCallId: result.value.pendingAction.toolCallId, summary,
      status: result.value.pendingAction.status === 'consumed' ? 'already_saved'
        : result.value.pendingAction.status === 'pending' ? 'pending_confirmation' : result.value.pendingAction.status,
      saved: result.value.pendingAction.status === 'consumed' });
  }
}
