import { err, internalError, ok, validationError, type CommonError, type Result } from '@teacher-platform/contracts';
import type {
  CommunicationService,
  CreateCommunicationRecordInput,
} from '../../features/student-communications/types.js';
import type { ToolDefinition, ToolRegistry } from '../../shared/tool-registry/types.js';

const LIST_TOOL = 'communications.list';
const CREATE_TOOL = 'communications.create.prepare';
export const COMMUNICATION_CREATE_ACTION_NAME = 'communications.create' as const;
export const COMMUNICATION_CREATE_TARGET_TYPE = 'Student' as const;
const MAX_PAGE = 1_000;
const MAX_SUMMARY_LENGTH = 2_000;
const MAX_SOURCE_TEXT_LENGTH = 8_000;
const MAX_DETAIL_ITEMS = 20;
const MAX_DETAIL_LENGTH = 1_000;
const MAX_PENDING_PARAMETERS_LENGTH = 16_000;

export type CommunicationCreateParameters = Omit<
  CreateCommunicationRecordInput,
  'clientRequestId' | 'teacherId' | 'reviewStatus' | 'visibility'
> & {
  reviewStatus: 'candidate';
  visibility: 'needs_review';
};

export type CommunicationCreateProposal = CommunicationCreateParameters & { teacherId: string };

export interface CommunicationProposalDependencies {
  communications: Pick<CommunicationService, 'listRecords'>;
  /** Central pending action/confirmation owner; this port must only prepare the action. */
  prepareCreate(input: CommunicationCreateProposal): Promise<Result<unknown, CommonError>>;
}

const definitions: readonly ToolDefinition[] = [
  {
    name: LIST_TOOL,
    description: '查询指定学生已保存的家长沟通历史，包含实际发生时间、方向、渠道、诉求、回应、共识和跟进；只读。',
    sideEffect: 'read',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        studentId: { type: 'string', minLength: 1, maxLength: 128 },
        page: { type: 'integer', minimum: 1, maximum: MAX_PAGE },
      },
      required: ['studentId'],
    },
  },
  {
    name: CREATE_TOOL,
    description: '为教师已经亲自完成的家长沟通准备确认卡；记录方向、渠道、时间、双方内容与教师原话。确认只会保存沟通事实，不会联系或发送消息。',
    sideEffect: 'create',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        studentId: { type: 'string', minLength: 1, maxLength: 128 },
        occurredAt: { type: 'string', description: '沟通发生时间，带时区 RFC3339' },
        summary: { type: 'string', minLength: 1, maxLength: MAX_SUMMARY_LENGTH },
        direction: { type: 'string', enum: ['inbound', 'outbound', 'two_way'] },
        channel: { type: 'string', enum: ['phone', 'wechat', 'offline', 'other'] },
        parentType: { type: 'string', enum: ['normal', 'scores', 'sensitive'] },
        parentConcerns: { type: 'array', maxItems: MAX_DETAIL_ITEMS, items: { type: 'string', maxLength: MAX_DETAIL_LENGTH } },
        teacherResponses: { type: 'array', maxItems: MAX_DETAIL_ITEMS, items: { type: 'string', maxLength: MAX_DETAIL_LENGTH } },
        agreements: { type: 'array', maxItems: MAX_DETAIL_ITEMS, items: { type: 'string', maxLength: MAX_DETAIL_LENGTH } },
        followUps: { type: 'array', maxItems: MAX_DETAIL_ITEMS, items: { type: 'string', maxLength: MAX_DETAIL_LENGTH } },
        nextContactAtTs: { type: 'string', description: '可选下次联系时间，带时区 RFC3339' },
        relatedRecordId: { type: 'string', minLength: 1, maxLength: 128 },
        sourceText: { type: 'string', minLength: 1, maxLength: MAX_SOURCE_TEXT_LENGTH, description: '教师本轮提供的原话或准确原始记录' },
      },
      required: ['studentId', 'occurredAt', 'summary', 'direction', 'channel', 'sourceText'],
    },
  },
];

const allowedCreateKeys = new Set([
  'studentId', 'occurredAt', 'summary', 'direction', 'channel', 'parentType',
  'parentConcerns', 'teacherResponses', 'agreements', 'followUps', 'nextContactAtTs',
  'relatedRecordId', 'sourceText',
]);

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function register(registry: ToolRegistry, definition: ToolDefinition, handler: Parameters<ToolRegistry['register']>[1]): void {
  const result = registry.register(definition, handler);
  if (!result.ok) throw new Error(`无法注册 ${definition.name}：${result.error.message}`);
}

function parseDateTime(value: unknown, field: string): Result<Date, CommonError> {
  if (typeof value !== 'string') {
    return err(validationError('时间必须是带时区的 RFC3339 时间', field));
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(?:Z|[+-](\d{2}):(\d{2}))$/u.exec(value);
  if (!match) return err(validationError('时间必须是带时区的 RFC3339 时间', field));
  const [, yearText, monthText, dayText, hourText, minuteText, secondText = '0', offsetHourText, offsetMinuteText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const offsetHour = offsetHourText === undefined ? 0 : Number(offsetHourText);
  const offsetMinute = offsetMinuteText === undefined ? 0 : Number(offsetMinuteText);
  const calendarDate = new Date(0);
  calendarDate.setUTCFullYear(year, month - 1, day);
  calendarDate.setUTCHours(0, 0, 0, 0);
  if (calendarDate.getUTCFullYear() !== year || calendarDate.getUTCMonth() + 1 !== month || calendarDate.getUTCDate() !== day) {
    return err(validationError('时间日期无效', field));
  }
  if (hour > 23 || minute > 59 || second > 59 || offsetHour > 23 || offsetMinute > 59) {
    return err(validationError('时间无效', field));
  }
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return err(validationError('时间无效', field));
  return ok(parsed);
}

function parseStringArray(value: unknown, field: string): Result<string[] | undefined, CommonError> {
  if (value === undefined) return ok(undefined);
  if (!Array.isArray(value) || value.length > MAX_DETAIL_ITEMS
    || Array.from(value).some(item => typeof item !== 'string' || !item.trim() || item.length > MAX_DETAIL_LENGTH)) {
    return err(validationError(`${field} 必须是非空字符串数组且不超过 ${MAX_DETAIL_ITEMS} 项`, field));
  }
  return ok([...value] as string[]);
}

function parseCreate(value: unknown): Result<Omit<CommunicationCreateParameters, 'reviewStatus' | 'visibility'>, CommonError> {
  if (!isObject(value) || Object.keys(value).some(key => !allowedCreateKeys.has(key))) {
    return err(validationError('沟通记录参数无效，不支持指定账号或额外字段', 'arguments'));
  }
  const { studentId, summary, direction, channel, parentType, sourceText, relatedRecordId } = value;
  if (typeof studentId !== 'string' || !studentId.trim() || studentId.length > 128
    || typeof summary !== 'string' || !summary.trim() || summary.length > MAX_SUMMARY_LENGTH
    || typeof sourceText !== 'string' || !sourceText.trim() || sourceText.length > MAX_SOURCE_TEXT_LENGTH) {
    return err(validationError('请提供学生、沟通摘要和教师原话', 'arguments'));
  }
  if (direction !== 'inbound' && direction !== 'outbound' && direction !== 'two_way') {
    return err(validationError('沟通方向无效', 'direction'));
  }
  if (channel !== 'phone' && channel !== 'wechat' && channel !== 'offline' && channel !== 'other') {
    return err(validationError('沟通渠道无效', 'channel'));
  }
  if (parentType !== undefined && parentType !== 'normal' && parentType !== 'scores' && parentType !== 'sensitive') {
    return err(validationError('家长类型无效', 'parentType'));
  }
  if (relatedRecordId !== undefined && (typeof relatedRecordId !== 'string' || !relatedRecordId.trim() || relatedRecordId.length > 128)) {
    return err(validationError('关联教学记录无效', 'relatedRecordId'));
  }

  const occurredAt = parseDateTime(value.occurredAt, 'occurredAt');
  if (!occurredAt.ok) return occurredAt;
  const nextContactAtTs = value.nextContactAtTs === undefined
    ? ok<Date | undefined>(undefined)
    : parseDateTime(value.nextContactAtTs, 'nextContactAtTs');
  if (!nextContactAtTs.ok) return nextContactAtTs;

  const parentConcerns = parseStringArray(value.parentConcerns, 'parentConcerns');
  if (!parentConcerns.ok) return parentConcerns;
  const teacherResponses = parseStringArray(value.teacherResponses, 'teacherResponses');
  if (!teacherResponses.ok) return teacherResponses;
  const agreements = parseStringArray(value.agreements, 'agreements');
  if (!agreements.ok) return agreements;
  const followUps = parseStringArray(value.followUps, 'followUps');
  if (!followUps.ok) return followUps;

  return ok({
    studentId,
    occurredAt: occurredAt.value,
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
  });
}

/** Registers teacher-scoped communication reads and confirmation-only creation. */
export function registerCommunicationProposalTools(
  registry: ToolRegistry,
  dependencies: CommunicationProposalDependencies,
): void {
  register(registry, definitions[0]!, async (args, context) => {
    if (!context.teacherId?.trim()) return err(validationError('缺少当前老师身份', 'teacherId'));
    if (!isObject(args) || Object.keys(args).some(key => key !== 'studentId' && key !== 'page')
      || typeof args.studentId !== 'string' || !args.studentId.trim() || args.studentId.length > 128
      || (args.page !== undefined && (!Number.isSafeInteger(args.page) || Number(args.page) < 1 || Number(args.page) > MAX_PAGE))) {
      return err(validationError('家长沟通查询参数无效', 'arguments'));
    }
    try {
      const result = await dependencies.communications.listRecords({
        teacherId: context.teacherId,
        studentId: args.studentId,
        ...(args.page !== undefined ? { page: Number(args.page) } : {}),
      });
      if (!result.ok) return result;
      return ok({
        items: result.value.items.map(({ record, detail }) => ({
          record: {
            id: record.id,
            studentId: record.studentId,
            occurredAt: record.occurredAt,
            summary: record.summary,
            reviewStatus: record.reviewStatus,
            visibility: record.visibility,
            importance: record.importance,
            supersedesId: record.supersedesId,
          },
          detail: {
            direction: detail.direction,
            channel: detail.channel,
            parentType: detail.parentType,
            parentConcerns: detail.parentConcerns,
            teacherResponses: detail.teacherResponses,
            agreements: detail.agreements,
            followUps: detail.followUps,
            nextContactAtTs: detail.nextContactAtTs,
          },
        })),
        total: result.value.total,
      });
    } catch {
      return err(internalError('家长沟通历史暂时无法读取'));
    }
  });

  register(registry, definitions[1]!, async (args, context) => {
    if (!context.teacherId?.trim()) return err(validationError('缺少当前老师身份', 'teacherId'));
    const parsed = parseCreate(args);
    if (!parsed.ok) return parsed;
    const parameters: CommunicationCreateParameters = {
      ...parsed.value,
      reviewStatus: 'candidate',
      visibility: 'needs_review',
    };
    if (JSON.stringify(parameters).length > MAX_PENDING_PARAMETERS_LENGTH) {
      return err(validationError('沟通内容过长，无法安全创建确认卡；请从家长沟通页面登记', 'arguments'));
    }
    try {
      return await dependencies.prepareCreate({
        ...parameters,
        teacherId: context.teacherId,
      });
    } catch {
      return err(internalError('家长沟通确认卡暂时无法创建，请稍后重试'));
    }
  });
}

export const COMMUNICATION_PROPOSAL_TOOL_NAMES = [LIST_TOOL, CREATE_TOOL] as const;
