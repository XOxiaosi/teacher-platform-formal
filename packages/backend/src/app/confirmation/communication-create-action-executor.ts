import { Prisma } from '@prisma/client';
import { err, internalError, notFound, ok, validationError, type CommonError, type Result } from '@teacher-platform/contracts';
import { createCommunicationRecordInternal } from '../../features/student-communications/communication-persistence.js';
import type { CreateCommunicationRecordInput } from '../../features/student-communications/types.js';
import { parseRfc3339Instant } from '../../features/feedback/rfc3339-instant.js';
import { createChangelogService } from '../../shared/changelog/changelog-service.js';
import {
  createFieldCipherFromEnv,
  decryptFieldValue,
  decryptJsonFieldValue,
  type FieldCipher,
} from '../../shared/field-encryption/index.js';
import { createDatabaseTrustedClock, type TrustedClock } from '../../shared/trusted-clock/index.js';
import {
  COMMUNICATION_CREATE_TARGET_TYPE,
} from '../teaching-runtime/communication-proposals.js';
import type {
  ConfirmableActionExecutionResult,
  ConfirmableActionExecutor,
  ConfirmableActionExecutorInput,
} from './types.js';

const MAX_PARAMETERS_LENGTH = 16_384;
const MAX_DETAIL_ITEMS = 20;
const MAX_DETAIL_LENGTH = 1_000;

const ALLOWED_KEYS = new Set([
  'studentId', 'occurredAt', 'summary', 'direction', 'channel', 'parentType',
  'parentConcerns', 'teacherResponses', 'agreements', 'followUps', 'nextContactAtTs',
  'relatedRecordId', 'sourceText', 'reviewStatus', 'visibility',
]);

type ParsedParameters = Omit<CreateCommunicationRecordInput, 'clientRequestId' | 'teacherId'>;

export interface CreateCommunicationActionExecutorOptions {
  /** Transaction passed by the central confirmation transaction; never opens a nested transaction. */
  tx: Prisma.TransactionClient;
  cipher?: FieldCipher;
  trustedClock?: TrustedClock;
}

function invalid(message: string, field = 'parameters'): Result<never, CommonError> {
  return err(validationError(message, field));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function parseArray(value: unknown, field: string): Result<string[] | undefined, CommonError> {
  if (value === undefined) return ok(undefined);
  if (!Array.isArray(value) || value.length > MAX_DETAIL_ITEMS
    || Array.from(value).some(item => typeof item !== 'string' || !item.trim() || item.length > MAX_DETAIL_LENGTH)) {
    return invalid(`${field} 必须是最多 ${MAX_DETAIL_ITEMS} 项的非空字符串数组`, field);
  }
  return ok([...value] as string[]);
}

function parseParameters(input: ConfirmableActionExecutorInput): Result<ParsedParameters, CommonError> {
  if (input.target.type !== COMMUNICATION_CREATE_TARGET_TYPE || !isPlainObject(input.parameters)) {
    return invalid('家长沟通确认目标或参数结构无效');
  }
  const value = input.parameters;
  if (Object.keys(value).some(key => !ALLOWED_KEYS.has(key))
    || JSON.stringify(value).length > MAX_PARAMETERS_LENGTH) return invalid('家长沟通确认参数超出允许范围');

  const { studentId, occurredAt, summary, direction, channel, parentType, relatedRecordId, sourceText, reviewStatus, visibility } = value;
  if (typeof studentId !== 'string' || !studentId.trim() || studentId !== input.target.id || studentId.length > 128) {
    return invalid('家长沟通目标学生不匹配');
  }
  if (typeof summary !== 'string' || !summary.trim() || summary.length > 2_000) return invalid('家长沟通摘要无效', 'summary');
  if (typeof sourceText !== 'string' || !sourceText.trim() || sourceText.length > 8_000) return invalid('教师原话无效', 'sourceText');
  const occurredAtDate = parseRfc3339Instant(occurredAt);
  if (!occurredAtDate) return invalid('家长沟通发生时间无效', 'occurredAt');
  if (direction !== 'inbound' && direction !== 'outbound' && direction !== 'two_way') return invalid('沟通方向无效', 'direction');
  if (channel !== 'phone' && channel !== 'wechat' && channel !== 'offline' && channel !== 'other') return invalid('沟通渠道无效', 'channel');
  if (parentType !== undefined && parentType !== 'normal' && parentType !== 'scores' && parentType !== 'sensitive') {
    return invalid('家长类型无效', 'parentType');
  }
  if (relatedRecordId !== undefined && (typeof relatedRecordId !== 'string' || !relatedRecordId.trim() || relatedRecordId.length > 128)) {
    return invalid('关联教学记录无效', 'relatedRecordId');
  }
  if (reviewStatus !== 'candidate' || visibility !== 'needs_review') return invalid('沟通记录必须保持待核对且不可直接分享');

  const nextContactAtTs = value.nextContactAtTs === undefined ? ok<Date | undefined>(undefined)
    : (() => {
      const parsed = parseRfc3339Instant(value.nextContactAtTs);
      return parsed ? ok<Date | undefined>(parsed) : invalid('下次联系时间无效', 'nextContactAtTs');
    })();
  if (!nextContactAtTs.ok) return nextContactAtTs;

  const parentConcerns = parseArray(value.parentConcerns, 'parentConcerns');
  if (!parentConcerns.ok) return parentConcerns;
  const teacherResponses = parseArray(value.teacherResponses, 'teacherResponses');
  if (!teacherResponses.ok) return teacherResponses;
  const agreements = parseArray(value.agreements, 'agreements');
  if (!agreements.ok) return agreements;
  const followUps = parseArray(value.followUps, 'followUps');
  if (!followUps.ok) return followUps;

  return ok({
    studentId,
    occurredAt: occurredAtDate,
    summary,
    direction,
    channel,
    ...(parentType !== undefined ? { parentType } : {}),
    ...(parentConcerns.value !== undefined ? { parentConcerns: parentConcerns.value } : {}),
    ...(teacherResponses.value !== undefined ? { teacherResponses: teacherResponses.value } : {}),
    ...(agreements.value !== undefined ? { agreements: agreements.value } : {}),
    ...(followUps.value !== undefined ? { followUps: followUps.value } : {}),
    ...(nextContactAtTs.value !== undefined ? { nextContactAtTs: nextContactAtTs.value } : {}),
    ...(relatedRecordId !== undefined ? { relatedRecordId } : {}),
    sourceText,
    reviewStatus: 'candidate',
    visibility: 'needs_review',
  });
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Creates the communication fact in the central confirmation transaction.
 * Student, related record, encrypted source, detail, changelog and result
 * reference all succeed or roll back together.
 */
export function createCommunicationCreateActionExecutor(
  options: CreateCommunicationActionExecutorOptions,
): ConfirmableActionExecutor {
  const { tx } = options;
  const cipher = options.cipher ?? createFieldCipherFromEnv();
  const trustedClock = options.trustedClock ?? createDatabaseTrustedClock(tx);

  return {
    async execute(input) {
      const parsed = parseParameters(input);
      if (!parsed.ok) return parsed;
      if (!cipher) return err(internalError('家长沟通内容无法安全保存'));

      const student = await tx.student.findFirst({
        where: { id: parsed.value.studentId, teacherId: input.teacherId },
        select: { id: true },
      });
      if (!student) return err(notFound('学生不存在'));
      if (parsed.value.relatedRecordId) {
        const related = await tx.studentRecord.findFirst({
          where: {
            id: parsed.value.relatedRecordId,
            teacherId: input.teacherId,
            studentId: parsed.value.studentId,
            redactedAtTs: null,
            reviewStatus: { notIn: ['rejected', 'superseded'] },
          },
          select: { id: true },
        });
        if (!related) return err(notFound('关联教学记录不存在或已移除'));
      }

      const now = await trustedClock.now();
      if (!now.ok) return now;
      if (!(now.value instanceof Date) || !Number.isFinite(now.value.getTime())) {
        return err(internalError('可信时间暂时不可用'));
      }

      const saved = await createCommunicationRecordInternal(
        tx,
        { ...parsed.value, teacherId: input.teacherId, reviewStatus: 'confirmed' as const, visibility: 'internal_only' as const },
        now.value,
        cipher,
        undefined,
        undefined,
        input.executionSource ?? 'agent',
        client => createChangelogService(client, cipher),
      );

      const [record, detail, source] = await Promise.all([
        tx.studentRecord.findFirst({
          where: {
            id: saved.record.id,
            teacherId: input.teacherId,
            studentId: parsed.value.studentId,
            category: 'parent_communication',
            redactedAtTs: null,
          },
          select: { id: true, sourceRecordId: true, summary: true, reviewStatus: true, visibility: true, occurredAtTs: true },
        }),
        tx.communicationDetail.findUnique({ where: { studentRecordId: saved.record.id } }),
        saved.record.sourceRecordId ? tx.studentSourceRecord.findFirst({
          where: {
            id: saved.record.sourceRecordId,
            teacherId: input.teacherId,
            studentId: parsed.value.studentId,
            captureStatus: 'captured',
          },
          select: { rawText: true },
        }) : Promise.resolve(null),
      ]);
      if (!record || !detail || !source || source.rawText === null || record.reviewStatus !== 'confirmed' || record.visibility !== 'internal_only'
        || record.occurredAtTs.getTime() !== parsed.value.occurredAt?.getTime()
        || decryptFieldValue(cipher, record.summary) !== parsed.value.summary.trim()
        || decryptFieldValue(cipher, source.rawText) !== parsed.value.sourceText
        || detail.direction !== parsed.value.direction || detail.channel !== parsed.value.channel
        || (parsed.value.parentType ?? null) !== detail.parentType
        || !sameJson(decryptJsonFieldValue(cipher, detail.parentConcerns), parsed.value.parentConcerns ?? [])
        || !sameJson(decryptJsonFieldValue(cipher, detail.teacherResponses), parsed.value.teacherResponses ?? [])
        || !sameJson(decryptJsonFieldValue(cipher, detail.agreements), parsed.value.agreements ?? [])
        || !sameJson(decryptJsonFieldValue(cipher, detail.followUps), parsed.value.followUps ?? [])
        || (parsed.value.nextContactAtTs?.getTime() ?? null) !== (detail.nextContactAtTs?.getTime() ?? null)) {
        return err(internalError('家长沟通保存后回读校验失败'));
      }

      return ok<ConfirmableActionExecutionResult>({
        summary: '家长沟通已保存',
        references: [
          { type: 'Student', id: parsed.value.studentId },
          { type: 'StudentRecord', id: record.id },
        ],
      });
    },
  };
}
