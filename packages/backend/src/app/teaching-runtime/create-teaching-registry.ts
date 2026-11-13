import type { ToolRegistry } from '../../shared/tool-registry/types.js';
import { workspaceReceiptRegistry } from './workspace-receipts.js';
import type { PrismaClient } from '@prisma/client';
import { err, validationError } from '@teacher-platform/contracts';
import { createToolRegistry } from '../../shared/tool-registry/tool-registry.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import { registerP0ReadTools } from '../tools/register-p0-read-tools.js';
import { createBalanceCalcUseCase } from '../use-cases/balance-calc/balance-calc-use-case.js';
import { createFeedbackService } from '../../features/feedback/index.js';
import type { FeedbackStatus } from '../../features/feedback/index.js';
import { createStudentRecordsService } from '../../features/student-records/index.js';
import { redactCommunicationCreateReceipts } from '../../features/student-communications/communication-receipts.js';
import { redactCaptureSources } from '../../features/capture/capture-record-redaction.js';
import { redactDeferredIntentReceipts } from './deferred-intent-redaction.js';
import { createLessonLedgerService } from '../../features/payments/index.js';
import { createMemoService } from '../../features/memos/index.js';
import { createAssembleParentFeedbackContextUseCase } from '../use-cases/assemble-parent-feedback-context/index.js';
import { parsePageArg } from '../tools/tool-arg-parsers.js';
import { registerTeacherServiceQueryTools, type TeacherServiceQueryDependencies } from './teacher-service-query-tools.js';

import { registerConversationMemoryTool, type ConversationMemoryScope } from './conversation-memory-tool.js';
import { registerFeedbackV2Tools } from './feedback-v2-tools.js';
import { registerTeachingContentTools } from '../../features/teaching-content/index.js';
import type { FieldCipher } from '../../shared/field-encryption/index.js';
import type { Prisma } from '@prisma/client';
import type { ContentServiceOptions } from '../../features/teaching-content/types.js';
import { registerLessonLedgerTools } from './lesson-ledger-tools.js';
import { registerDebtTool } from './debt-tool.js';

export interface CreateTeachingRegistryOptions {
  reversibleWrites?: boolean;
  contentAccess?: Pick<ContentServiceOptions, 'registryClient' | 'getOwnerClient'>;
  cipher?: FieldCipher;
  requestScope?: string;
  writeGuard?: (tx: Prisma.TransactionClient) => Promise<void>;
  memoryScope?: ConversationMemoryScope;
  teacherServiceQueries?: TeacherServiceQueryDependencies;
}

function isFeedbackStatus(value: unknown): value is FeedbackStatus {
  return value === 'draft' || value === 'reviewed' || value === 'sent' || value === 'archived';
}

/** Independently assembled teaching registry. It contains teacher-scoped reads;
 * every business write is exposed separately through confirmation proposals. */
export function createTeachingRegistry(getClient: () => Promise<PrismaClient>, options: CreateTeachingRegistryOptions = {}): ToolRegistry {
  const base = createToolRegistry();
  const registry: ToolRegistry = options.cipher && options.writeGuard && options.reversibleWrites !== false
    ? workspaceReceiptRegistry(base, { getClient, cipher: options.cipher, writeGuard: options.writeGuard, requestScope: options.requestScope,
      nested: client => createTeachingRegistry(async () => client, { ...options, reversibleWrites: false }) }) : base;
  if (options.cipher && options.writeGuard && options.requestScope) registerLessonLedgerTools(registry, getClient, options.cipher, options.requestScope);
  if (options.cipher && options.writeGuard) registerDebtTool(registry, getClient, options.cipher);
  registerFeedbackV2Tools(registry, { getClient, cipher: options.cipher, requestScope: options.requestScope, writeGuard: options.writeGuard });
  registerTeachingContentTools(registry, { getClient, ...options.contentAccess, cipher: options.cipher, requestScope: options.requestScope, writeGuard: options.writeGuard });
  if (options.memoryScope) registerConversationMemoryTool(registry, getClient, options.memoryScope);
  registerP0ReadTools(registry, { getClient }, { compactStudentsList: true });
  if (options.teacherServiceQueries) registerTeacherServiceQueryTools(registry, {
    ...options.teacherServiceQueries,
    now: options.teacherServiceQueries.now ?? (async () => {
      const current = await createDatabaseTrustedClock(await getClient()).now();
      if (!current.ok) throw new Error('Trusted time unavailable');
      return current.value;
    }),
  });
  const balance = createBalanceCalcUseCase({ getClient });
  const records = createStudentRecordsService({
    getClient,
    deletionCallbacks: { redactCommunicationCreateReceipts, redactCaptureSources, redactDeferredIntentReceipts },
  });
  const ledger = createLessonLedgerService({ getClient });
  registry.register({
    name: 'memos.list', description: '查询当前老师的待办与备忘编号、内容和状态；只读，供修改或完成前核对',
    sideEffect: 'read', parameters: { type: 'object', additionalProperties: false,
      properties: { status: { type: 'string', enum: ['active', 'done', 'archived'] },
        page: { type: 'integer' }, pageSize: { type: 'integer' } } },
  }, async (args, context) => {
    const a = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {};
    if (a.status !== undefined && a.status !== 'active' && a.status !== 'done' && a.status !== 'archived') {
      return err(validationError('status 必须是 active/done/archived', 'status'));
    }
    const client = await getClient();
    return createMemoService({ prisma: client, getClient }).listMemos({ teacherId: context.teacherId,
      status: a.status as 'active' | 'done' | 'archived' | undefined,
      page: parsePageArg(a.page), pageSize: parsePageArg(a.pageSize) });
  });
  registry.register({
    name: 'students.balance', description: '查询学生当前课时余额，以正式账本为准；不扣课',
    sideEffect: 'read', parameters: {
      type: 'object', properties: { studentId: { type: 'string' } }, required: ['studentId'],
      additionalProperties: false,
    },
  }, async (args, context) => {
    const studentId = args && typeof args === 'object' && !Array.isArray(args)
      ? (args as Record<string, unknown>).studentId : undefined;
    if (typeof studentId !== 'string' || !studentId.trim()) {
      return err(validationError('需要明确学生后才能核对课时', 'studentId'));
    }
    return balance.calculateBalance({ teacherId: context.teacherId, studentId });
  });
  registry.register({
    name: 'students.records.list', description: '查询当前老师某位学生的长期教学记录、来源、核对状态和可见范围；只读',
    sideEffect: 'read', parameters: { type: 'object', additionalProperties: false,
      properties: { studentId: { type: 'string' }, page: { type: 'integer' }, pageSize: { type: 'integer' } }, required: ['studentId'] },
  }, async (args, context) => {
    const a = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {};
    if (typeof a.studentId !== 'string' || !a.studentId.trim()) return err(validationError('需要明确学生后才能查看教学记录', 'studentId'));
    return records.listRecordsByStudent({ teacherId: context.teacherId, studentId: a.studentId,
      page: parsePageArg(a.page), pageSize: parsePageArg(a.pageSize) });
  });
  registry.register({
    name: 'students.ledger', description: '查询当前老师某位学生的正式课时流水，供对账和解释余额；只读',
    sideEffect: 'read', parameters: { type: 'object', additionalProperties: false,
      properties: { studentId: { type: 'string' } }, required: ['studentId'] },
  }, async (args, context) => {
    const a = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {};
    if (typeof a.studentId !== 'string' || !a.studentId.trim()) return err(validationError('需要明确学生后才能查看课时流水', 'studentId'));
    return ledger.listEntries({ teacherId: context.teacherId, studentId: a.studentId });
  });
  const feedbackContextArgs = { type: 'object', additionalProperties: false, properties: {
    studentId: { type: 'string' }, lessonIds: { type: 'array', items: { type: 'string' } },
    recordIds: { type: 'array', items: { type: 'string' } },
  }, required: ['studentId'] };
  async function assembleFeedbackContext(args: unknown, teacherId: string) {
    const a = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {};
    if (typeof a.studentId !== 'string' || !a.studentId.trim()) return err(validationError('需要明确学生后才能准备家长反馈', 'studentId'));
    if (a.lessonIds !== undefined && (!Array.isArray(a.lessonIds) || !a.lessonIds.every(id => typeof id === 'string'))) {
      return err(validationError('lessonIds 必须是课程编号列表', 'lessonIds'));
    }
    if (a.recordIds !== undefined && (!Array.isArray(a.recordIds) || !a.recordIds.every(id => typeof id === 'string'))) {
      return err(validationError('recordIds 必须是教学记录编号列表', 'recordIds'));
    }
    const db = await getClient();
    return createAssembleParentFeedbackContextUseCase({ prisma: db }).execute({ teacherId,
      studentId: a.studentId, lessonIds: a.lessonIds as string[] | undefined,
      recordIds: a.recordIds as string[] | undefined });
  }
  registry.register({ name: 'feedback.context', description: '查询可用于家长反馈的已确认、可分享、当前有效的教学依据；只读，不能使用内部待核对记录',
    sideEffect: 'read', parameters: feedbackContextArgs }, async (args, context) => assembleFeedbackContext(args, context.teacherId));
  // Feedback is admitted only as teacher-scoped reads. Draft creation and
  // status changes are registered as confirmation proposals by the task runner.
  registry.register({
    name: 'feedback.list', description: '列出当前老师的家长反馈（只读）', sideEffect: 'read',
    parameters: {
      type: 'object', properties: {
        studentId: { type: 'string', description: '学生 ID 过滤' },
        status: { type: 'string', enum: ['draft', 'reviewed', 'sent', 'archived'], description: '反馈状态过滤' },
        page: { type: 'number', description: '页码' }, pageSize: { type: 'number', description: '每页数量' },
      }, additionalProperties: false,
    },
  }, async (args, context) => {
    const a = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {};
    if (a.status !== undefined && a.status !== null && !isFeedbackStatus(a.status)) {
      return err(validationError('status 必须是 draft/reviewed/sent/archived', 'status'));
    }
    const client = await getClient();
    return createFeedbackService({ prisma: client, getClient }).listFeedbacks({
      teacherId: context.teacherId,
      studentId: typeof a.studentId === 'string' ? a.studentId : undefined,
      status: isFeedbackStatus(a.status) ? a.status : undefined,
      page: parsePageArg(a.page), pageSize: parsePageArg(a.pageSize),
    });
  });
  return registry;
}
