import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { err, validationError } from '@teacher-platform/contracts';
import type { ToolRegistry } from '../../shared/tool-registry/types.js';
import type { FieldCipher } from '../../shared/field-encryption/index.js';
import { createFeedbackV2Service } from '../../features/feedback/feedback-v2-service.js';
import { createFeedbackService } from '../../features/feedback/feedback-service.js';
import { FEEDBACK_METHODOLOGY } from '../../features/feedback/feedback-methodology.js';
import { parseFeedbackPeriod } from '../../features/feedback/feedback-scope.js';
import { createAssembleParentFeedbackContextUseCase } from '../use-cases/assemble-parent-feedback-context/assemble-parent-feedback-context-use-case.js';

function object(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null ? value as Record<string, unknown> : null;
}
const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const ids = (value: unknown) => value === undefined || Array.isArray(value) && value.length > 0 && value.length <= 20 && value.every(text) && new Set(value).size === value.length;
const periodSchema = { type: 'object', description: '仅阶段反馈使用。from/to是北京时间日期YYYY-MM-DD，均不提供时用最近30天。与lessonIds、recordIds互斥。',
  properties: { from: { type: 'string' }, to: { type: 'string' } }, additionalProperties: false };
const properties = { studentId: { type: 'string' }, title: { type: 'string' }, content: { type: 'string' },
  clientRequestId: { type: 'string', description: '同一次生成/润色及其保存重试必须使用同一请求编号；新一次操作使用新编号' },
  lessonIds: { type: 'array', items: { type: 'string' } }, recordIds: { type: 'array', items: { type: 'string' } }, period: periodSchema };

/** DSH composes the manuscript once; these tools own evidence admission and automatic draft persistence. */
export function registerFeedbackV2Tools(registry: ToolRegistry, options: { getClient: () => Promise<PrismaClient>; cipher?: FieldCipher; requestScope?: string; writeGuard?: (tx: Prisma.TransactionClient) => Promise<void> }): void {
  const service = createFeedbackV2Service({ ...options, context: { async execute(input) {
    const prisma = await options.getClient();
    return createAssembleParentFeedbackContextUseCase({ prisma, cipher: options.cipher }).execute(input);
  } } });
  const key = (value: string) => options.requestScope ? createHash('sha256').update(`${options.requestScope}:${value}`).digest('hex') : value;
  registry.register({ name: 'feedback.methodology', description: '按需加载家长反馈写作方法论，写反馈或润色时使用；不生成事实、不发送', sideEffect: 'read',
    parameters: { type: 'object', properties: {}, additionalProperties: false } }, async () => ({ ok: true, value: { methodology: FEEDBACK_METHODOLOGY } }));
  registry.register({ name: 'feedback.prepare', description: '读取可对家长表达的已核对事实及写法。课后反馈未指定范围取最近一次教学日；阶段反馈用period指定日期或传空对象取最近30天。历史反馈仅作背景。学生或指定课次有歧义时先澄清。',
    sideEffect: 'read', parameters: { type: 'object', properties: { studentId: properties.studentId, lessonIds: properties.lessonIds, recordIds: properties.recordIds, period: periodSchema }, required: ['studentId'], additionalProperties: false } }, async (args, context) => {
    const a = object(args);
    const period = parseFeedbackPeriod(a?.period);
    if (!a || Object.keys(a).some(name => !['studentId', 'lessonIds', 'recordIds', 'period'].includes(name)) || !text(a.studentId) || !ids(a.lessonIds) || !ids(a.recordIds)
      || a.lessonIds && a.recordIds || a.period !== undefined && (!period || a.lessonIds || a.recordIds)) return err(validationError('请提供明确学生和有效课程、记录或阶段范围'));
    return service.context(context.teacherId, a.studentId, { lessonIds: a.lessonIds as string[] | undefined, recordIds: a.recordIds as string[] | undefined, ...(period ? { period } : {}) });
  });
  registry.register({ name: 'feedback.read', description: '回读当前老师的反馈正文、状态和版本。润色前读取原稿；已核对或已发送版本将保留，改写会另存待核对草稿。', sideEffect: 'read',
    parameters: { type: 'object', properties: { feedbackId: { type: 'string' } }, required: ['feedbackId'], additionalProperties: false } }, async (args, context) => {
    const a = object(args);
    if (!a || Object.keys(a).some(name => name !== 'feedbackId') || !text(a.feedbackId)) return err(validationError('需要明确反馈编号'));
    const db = await options.getClient();
    return createFeedbackService({ prisma: db, cipher: options.cipher }).getFeedback({ teacherId: context.teacherId, feedbackId: a.feedbackId });
  });
  registry.register({ name: 'feedback.saveDraft', description: '自动保存本次家长反馈草稿。先用feedback.prepare读取依据，保持原课次、记录或period范围；正文给家长，依据说明放rationale。不标记核对或发送。saved=false时正文保留在taskId，可重试保存。',
    sideEffect: 'create', confirmation: 'none', parameters: { type: 'object', properties: { ...properties, rationale: { type: 'string' },
      evidenceVersions: { type: 'array', description: '完整照录feedback.prepare本次evidence的id/type/sourceVersion；资料变化必须重新读取成稿，不得套用旧正文', items: { type: 'object', additionalProperties: false,
        properties: { id: { type: 'string' }, type: { type: 'string', enum: ['record', 'assessment', 'lesson'] }, sourceVersion: { type: 'string' } }, required: ['id', 'type', 'sourceVersion'] } },
    }, required: ['studentId', 'title', 'content', 'clientRequestId', 'evidenceVersions'], additionalProperties: false } }, async (args, context) => {
    const a = object(args);
    const period = parseFeedbackPeriod(a?.period);
    if (!a || Object.keys(a).some(name => ![...Object.keys(properties), 'rationale', 'evidenceVersions'].includes(name)) || !text(a.studentId) || !text(a.title) || !text(a.content)
      || !text(a.clientRequestId) || a.clientRequestId.length > 128 || !ids(a.lessonIds) || !ids(a.recordIds) || a.lessonIds && a.recordIds
      || a.period !== undefined && (!period || a.lessonIds || a.recordIds)
      || a.rationale !== undefined && typeof a.rationale !== 'string') return err(validationError('反馈草稿参数不完整或范围无效'));
    if (!Array.isArray(a.evidenceVersions) || !a.evidenceVersions.length || a.evidenceVersions.length > 20
      || a.evidenceVersions.some(value => { const ref = object(value); return !ref || Object.keys(ref).some(name => !['id', 'type', 'sourceVersion'].includes(name))
        || !text(ref.id) || !['record', 'assessment', 'lesson'].includes(String(ref.type)) || !text(ref.sourceVersion); })) return err(validationError('请完整保留准备阶段的事实版本', 'evidenceVersions'));
    return service.saveDraft({ teacherId: context.teacherId, studentId: a.studentId, title: a.title, content: a.content,
      clientRequestId: key(a.clientRequestId), lessonIds: a.lessonIds as string[] | undefined, recordIds: a.recordIds as string[] | undefined, rationale: a.rationale as string | undefined, ...(period ? { period } : {}),
      evidenceVersions: a.evidenceVersions as Array<{ id: string; type: 'record' | 'assessment' | 'lesson'; sourceVersion: string }> });
  });
  registry.register({ name: 'feedback.reviseDraft', description: '“短一点/委婉一点”等连续润色：先读取当前原稿和方法论，保持事实不变，将新正文自动保存到同一草稿并保留历史。已核对/已发送原件保留并派生新草稿；只有明确要求另写一版时newVersion=true。不发送。',
    sideEffect: 'update', confirmation: 'none', parameters: { type: 'object', properties: {
      feedbackId: { type: 'string' }, title: properties.title, content: properties.content, clientRequestId: properties.clientRequestId,
      expectedUpdatedAt: { type: 'string', description: 'feedback.read返回的updatedAt，防止覆盖其他修改' }, newVersion: { type: 'boolean' },
    }, required: ['feedbackId', 'title', 'content', 'clientRequestId', 'expectedUpdatedAt'], additionalProperties: false } }, async (args, context) => {
    const a = object(args);
    if (!a || Object.keys(a).some(name => !['feedbackId', 'title', 'content', 'clientRequestId', 'expectedUpdatedAt', 'newVersion'].includes(name))
      || !text(a.feedbackId) || !text(a.title) || !text(a.content) || !text(a.clientRequestId) || a.clientRequestId.length > 128 || !text(a.expectedUpdatedAt)
      || a.newVersion !== undefined && typeof a.newVersion !== 'boolean') return err(validationError('润色参数或原稿版本无效'));
    return service.reviseDraft({ teacherId: context.teacherId, feedbackId: a.feedbackId, title: a.title, content: a.content,
      clientRequestId: key(a.clientRequestId), expectedUpdatedAt: a.expectedUpdatedAt, newVersion: a.newVersion as boolean | undefined });
  });
}
