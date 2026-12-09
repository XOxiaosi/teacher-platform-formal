import { Prisma, type PrismaClient } from '@prisma/client';
import { createHash } from 'node:crypto';
import {
  err,
  internalError,
  notFound,
  ok,
  validationError,
} from '@teacher-platform/contracts';
import {
  createFieldCipherFromEnv,
  encryptFieldValue,
  encryptJsonFieldValue,
  type FieldCipher,
} from '../../shared/field-encryption/index.js';
import type {
  CreatePendingActionInput,
  CreatePendingActionServiceOptions,
  PendingActionData,
  PendingActionService,
  PendingActionTargetType,
  PendingActionWithToken,
} from './types.js';
import { CONFIRMABLE_ACTION_NAMES } from './types.js';
import { toPendingActionData } from './pending-action-mapper.js';
import { currentMixedProposalScope } from './mixed-proposal-scope.js';

const DEFAULT_TTL_SECONDS = 900;
const MAX_TTL_SECONDS = 86_400;
const MAX_ID_LENGTH = 128;
const MAX_SUMMARY_LENGTH = 1_000;
const MAX_PARAMETERS_LENGTH = 16_384;
// A draft carries up to 100 versioned evidence snapshots, not just scalar edits.
// Keep a separate bounded budget; other confirmation actions retain the smaller limit.
const MAX_FEEDBACK_PARAMETERS_LENGTH = 65_536;
// Bulk operations retain the complete preview and versioned business facts.
const BULK_ACTION_NAMES = new Set<string>([
  'students.intake', 'lessons.backfillComplete', 'lessons.backfillGroupComplete', 'lessons.backfillMemberZero',
]);
const MAX_BULK_PARAMETERS_LENGTH = 1_048_576;
const MAX_BULK_SUMMARY_LENGTH = 131_072;
const AGENDA_SOURCE_LIMIT = 500;
const MATERIAL_CANDIDATE_ACTION_NAME = 'materials.candidate.update';
const TARGET_TYPES = new Set<PendingActionTargetType>([
  'Student',
  'Schedule',
  'Lesson',
  'Payment',
  'Memo',
  'ParentFeedback',
  'RecurrenceRule',
  'TeacherPreference',
  'CaptureCandidate',
]);

function nonEmptyString(value: unknown, maxLength = MAX_ID_LENGTH): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength;
}

function normalizeJson(value: unknown, seen = new Set<object>()): Prisma.InputJsonValue | null {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) {
    if (seen.has(value)) return null;
    seen.add(value);
    const normalized = value.map((item) => normalizeJson(item, seen));
    seen.delete(value);
    return normalized.some((item, index) => item === null && value[index] !== null) ? null : normalized as Prisma.InputJsonArray;
  }
  if (typeof value === 'object') {
    if (seen.has(value)) return null;
    seen.add(value);
    const output: { [key: string]: Prisma.InputJsonValue | null } = {};
    for (const [key, item] of Object.entries(value)) {
      const normalized = normalizeJson(item, seen);
      if (normalized === null && item !== null) {
        seen.delete(value);
        return null;
      }
      output[key] = normalized;
    }
    seen.delete(value);
    return output;
  }
  return null;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function validateInput(input: CreatePendingActionInput) {
  if (!nonEmptyString(input.teacherId)) return validationError('teacherId 无效', 'teacherId');
  if (!nonEmptyString(input.conversationId)) return validationError('conversationId 无效', 'conversationId');
  if (!nonEmptyString(input.toolCallId)) return validationError('toolCallId 无效', 'toolCallId');
  if (!CONFIRMABLE_ACTION_NAMES.includes(input.actionName)) return validationError('actionName 不可确认执行', 'actionName');
  if (!TARGET_TYPES.has(input.target.type)) return validationError('targetType 无效', 'targetType');
  if (!nonEmptyString(input.target.id)) return validationError('targetId 无效', 'targetId');
  const summaryLimit = input.actionName === 'assistant.intent' ? 131_072 : input.actionName === 'assistant.batch' ? 32_000
    : BULK_ACTION_NAMES.has(input.actionName) ? MAX_BULK_SUMMARY_LENGTH : MAX_SUMMARY_LENGTH;
  if (input.beforeSummary !== null && !nonEmptyString(input.beforeSummary, summaryLimit)) {
    return validationError('beforeSummary 无效', 'beforeSummary');
  }
  if (!nonEmptyString(input.afterSummary, summaryLimit)) {
    return validationError('afterSummary 无效', 'afterSummary');
  }
  if (!input.parameters || typeof input.parameters !== 'object' || Array.isArray(input.parameters)) {
    return validationError('parameters 必须是对象', 'parameters');
  }
  return null;
}

function sameIntent(existing: PendingActionData, input: CreatePendingActionInput, normalizedParameters: unknown): boolean {
  return existing.conversationId === input.conversationId
    && existing.actionName === input.actionName
    && existing.targetType === input.target.type
    && existing.targetId === input.target.id
    && existing.beforeSummary === input.beforeSummary
    && existing.afterSummary === input.afterSummary
    && canonicalJson(existing.parameters) === canonicalJson(normalizedParameters);
}

async function databaseNow(prisma: CreatePendingActionServiceOptions['prisma']): Promise<Date> {
  const rows = await prisma.$queryRaw<Array<{ now: Date }>>(Prisma.sql`SELECT CURRENT_TIMESTAMP AS "now"`);
  if (!rows[0]?.now) throw new Error('database time unavailable');
  return rows[0].now;
}

async function filterUnavailableMaterialCandidateActions(
  prisma: PrismaClient | Prisma.TransactionClient,
  actions: PendingActionData[],
): Promise<PendingActionData[]> {
  const materialActions = actions.filter(isMaterialCandidateAction);
  if (materialActions.length === 0) return actions;
  // Deferred drafts may omit business fields. With no complete source identity,
  // keep the card reviewable; the original handler validates it on confirmation.
  const incompleteIntentIds = new Set(materialActions.filter(action => {
    if (action.actionName !== 'assistant.intent') return false;
    const args = (action.parameters as Record<string, unknown>).args as Record<string, unknown> | undefined;
    return !args || typeof args.eventId !== 'string' || !args.eventId.trim()
      || typeof args.candidateId !== 'string' || !args.candidateId.trim();
  }).map(action => action.id));
  const references = materialActions.flatMap(action => {
    const parameters = action.parameters;
    if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) return [];
    const outer = parameters as Record<string, unknown>;
    const value = action.actionName === 'assistant.intent' ? outer.args as Record<string, unknown> : outer;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
    if (typeof value.eventId !== 'string' || typeof value.candidateId !== 'string'
      || action.actionName !== 'assistant.intent' && value.candidateId !== action.targetId) return [];
    return [{ actionId: action.id, teacherId: action.teacherId, eventId: value.eventId, candidateId: value.candidateId }];
  });
  if (references.length === 0) return actions.filter(action => !isMaterialCandidateAction(action) || incompleteIntentIds.has(action.id));

  const teacherIds = [...new Set(references.map(reference => reference.teacherId))];
  const eventIds = [...new Set(references.map(reference => reference.eventId))];
  const events = await prisma.captureEvent.findMany({
    where: { teacherId: { in: teacherIds }, id: { in: eventIds }, redactedAtTs: null, deletionReceipt: null },
    select: {
      id: true,
      teacherId: true,
      sourceType: true,
      mediaAssetIds: true,
      candidates: { where: { redactedAtTs: null }, select: { id: true, teacherId: true } },
    },
  });
  const assetIds = [...new Set(events.flatMap(event => event.mediaAssetIds))];
  const assets = assetIds.length === 0 ? [] : await prisma.mediaAsset.findMany({
    where: { teacherId: { in: teacherIds }, id: { in: assetIds } },
    select: { id: true, teacherId: true, orphanStatus: true, scanStatus: true, originalRetentionStatus: true },
  });
  const availableAssets = new Set(assets.filter(asset => asset.orphanStatus !== 'redacted'
    && asset.scanStatus !== 'infected' && asset.originalRetentionStatus === 'available')
    .map(asset => `${asset.teacherId}\u0000${asset.id}`));
  const availableSources = new Set<string>();
  for (const event of events) {
    const available = event.mediaAssetIds.length === 0
      ? event.sourceType === 'text'
      : event.mediaAssetIds.every(id => availableAssets.has(`${event.teacherId}\u0000${id}`));
    if (!available) continue;
    for (const candidate of event.candidates) {
      if (candidate.teacherId === event.teacherId) {
        availableSources.add(`${event.teacherId}\u0000${event.id}\u0000${candidate.id}`);
      }
    }
  }
  const visibleActionIds = new Set(references.filter(reference => availableSources.has(
    `${reference.teacherId}\u0000${reference.eventId}\u0000${reference.candidateId}`,
  )).map(reference => reference.actionId));
  return actions.filter(action => !isMaterialCandidateAction(action) || incompleteIntentIds.has(action.id) || visibleActionIds.has(action.id));
}

function isMaterialCandidateAction(action: PendingActionData): boolean {
  if (action.actionName === MATERIAL_CANDIDATE_ACTION_NAME) return true;
  if (action.actionName !== 'assistant.intent' || !action.parameters || typeof action.parameters !== 'object') return false;
  const name = (action.parameters as Record<string, unknown>).toolName;
  return typeof name === 'string' && /^materials\.candidates\.(edit|defer|reject|archive)\.prepare$/u.test(name);
}

function redactUnavailableMaterialCandidateAction(action: PendingActionData): PendingActionData {
  return {
    ...action,
    beforeSummary: null,
    afterSummary: '原始材料已删除或不可用，此待确认操作已失效。',
    parameters: {},
    status: 'cancelled',
  };
}

export function createPendingActionAgendaReader(
  prismaOrOptions: CreatePendingActionServiceOptions['prisma'] | { getClient: () => Promise<CreatePendingActionServiceOptions['prisma']> },
  cipher?: FieldCipher,
): Pick<PendingActionService, 'listActivePendingActions'> {
  const getClient = typeof prismaOrOptions === 'object'
    && prismaOrOptions !== null
    && typeof (prismaOrOptions as { getClient?: unknown }).getClient === 'function'
    ? (prismaOrOptions as { getClient: () => Promise<CreatePendingActionServiceOptions['prisma']> }).getClient
    : async () => prismaOrOptions as CreatePendingActionServiceOptions['prisma'];

  return {
    async listActivePendingActions(input) {
      const prisma = await getClient();
      if (!nonEmptyString(input.teacherId)) {
        return err(validationError('teacherId 无效', 'teacherId'));
      }
      if (!(input.activeAt instanceof Date) || Number.isNaN(input.activeAt.getTime())) {
        return err(validationError('activeAt 无效', 'activeAt'));
      }
      const where = {
        teacherId: input.teacherId,
        batchTaskId: null,
        status: 'pending',
        expiresAtTs: { gt: input.activeAt },
      };
      const [records, total] = await Promise.all([
        prisma.pendingAction.findMany({
          where,
          orderBy: [{ expiresAtTs: 'asc' }, { id: 'asc' }],
          take: AGENDA_SOURCE_LIMIT,
        }),
        prisma.pendingAction.count({ where }),
      ]);
      const projected = records.map(record => toPendingActionData(record, cipher));
      const items = await filterUnavailableMaterialCandidateActions(prisma, projected);
      return ok({ items, total });
    },
  };
}

export function createPendingActionService(options: CreatePendingActionServiceOptions): PendingActionService {
  const ttlSeconds = options.ttlSeconds ?? DEFAULT_TTL_SECONDS;
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > MAX_TTL_SECONDS) {
    throw new Error('ttlSeconds 必须在 1 到 86400 之间');
  }
  // P8 phase-3 批5：parameters/beforeSummary/afterSummary 加密 cipher（缺省 env 构建）
  const cipher = options.cipher ?? createFieldCipherFromEnv();
  const getClient = options.getClient ?? (async () => options.prisma);

  function withToken(record: PendingActionData) {
    const token = options.actionTokenSigner.sign(record.id);
    if (!token.ok) return token;
    return ok<PendingActionWithToken>({ pendingAction: record, actionToken: token.value });
  }

  async function findByIdempotencyKey(prisma: PrismaClient | Prisma.TransactionClient, teacherId: string, toolCallId: string) {
    const record = await prisma.pendingAction.findUnique({
      where: { teacherId_toolCallId: { teacherId, toolCallId } },
    });
    return record ? toPendingActionData(record, cipher) : null;
  }

  async function returnExistingOrConflict(existing: PendingActionData, input: CreatePendingActionInput, parameters: unknown) {
    const group = currentMixedProposalScope();
    if ((existing.batchTaskId ?? null) !== (group?.taskId ?? null)
      || (existing.batchExecutionId ?? null) !== (group?.executionId ?? null)) {
      // An intent's child is never independently confirmable. A later exact
      // proposal may read its consumed result through the consumed parent.
      const savedIntent = !group && existing.status === 'consumed' && existing.batchParentId
        ? await (await getClient()).pendingAction.findFirst({ where: { id: existing.batchParentId,
          teacherId: input.teacherId, conversationId: input.conversationId, actionName: 'assistant.intent', status: 'consumed' }, select: { id: true } }) : null;
      if (!savedIntent) return err(validationError('该提案属于另一组操作，请重新整理', 'toolCallId'));
    }
    if (!sameIntent(existing, input, parameters)) {
      return err(validationError('toolCallId 已绑定其他待确认操作', 'toolCallId'));
    }
    return withToken(existing);
  }

  return {
    async createPendingAction(input) {
      const group = currentMixedProposalScope();
      if (group && (group.teacherId !== input.teacherId || group.conversationId !== input.conversationId || input.actionName === 'assistant.batch'))
        return err(validationError('组合操作归属不匹配', 'conversationId'));
      const inputError = validateInput(input);
      if (inputError) return err(inputError);
      const normalizedParameters = normalizeJson(input.parameters);
      const maxLength = input.actionName === 'assistant.intent' ? 70_000 : input.actionName === 'feedback.draft.create' ? MAX_FEEDBACK_PARAMETERS_LENGTH
        : BULK_ACTION_NAMES.has(input.actionName) ? MAX_BULK_PARAMETERS_LENGTH : MAX_PARAMETERS_LENGTH;
      if (!normalizedParameters || canonicalJson(normalizedParameters).length > maxLength) {
        return err(validationError(input.actionName === 'feedback.draft.create'
          ? '反馈正文与依据内容过长，请缩小依据范围或分次整理' : 'parameters 不是有效 JSON 或超过长度限制', 'parameters'));
      }

      const conversation = await options.conversationOwner.getOwnedConversation({
        teacherId: input.teacherId,
        conversationId: input.conversationId,
      });
      if (!conversation.ok) return conversation;
      if (conversation.value.status !== 'active') {
        return err(validationError('已归档会话不能创建待确认操作', 'conversationId'));
      }

      const prisma = await getClient();

      if (group && '$transaction' in prisma) {
        return (prisma as PrismaClient).$transaction(tx => createPendingActionService({ ...options, prisma: tx, getClient: async () => tx }).createPendingAction(input));
      }
      if (group) {
        input = { ...input, toolCallId: `scope:${createHash('sha256').update(`${group.taskId}:${group.executionId}:${input.toolCallId}`).digest('hex')}` };
        await prisma.$queryRaw(Prisma.sql`SELECT id FROM "Conversation" WHERE id = ${group.conversationId} AND "teacherId" = ${group.teacherId} FOR UPDATE`);
        await prisma.$queryRaw(Prisma.sql`SELECT id FROM "TaskRuntime" WHERE id = ${group.taskId} AND "teacherId" = ${group.teacherId} FOR UPDATE`);
        const [{ now }] = await prisma.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
        const task = await prisma.taskRuntime.findFirst({ where: { id: group.taskId, teacherId: group.teacherId,
          conversationId: group.conversationId, currentExecutionId: group.executionId, status: 'running', leaseExpiresAtTs: { gt: now },
          ...(group.leaseToken ? { leaseToken: group.leaseToken, leaseEpoch: group.leaseEpoch } : {}) } });
        if (!task || await prisma.pendingAction.findUnique({ where: { teacherId_toolCallId: { teacherId: group.teacherId, toolCallId: `mixed:${group.executionId}` } } }))
          return err(validationError('组合提案已结束，请重新发起', 'taskId'));
      }
      const existing = await findByIdempotencyKey(prisma, input.teacherId, input.toolCallId);
      if (existing) return returnExistingOrConflict(existing, input, normalizedParameters);

      try {
        const trustedNow = await databaseNow(prisma);
        const expiresAt = new Date(trustedNow.getTime() + ttlSeconds * 1_000);
        const created = await prisma.pendingAction.create({
          data: {
            teacherId: input.teacherId,
            conversationId: input.conversationId,
            toolCallId: input.toolCallId,
            actionName: input.actionName,
            ...(group ? { batchTaskId: group.taskId, batchExecutionId: group.executionId, autoSaveOnly: group.autoSaveOnly ?? false } : {}),
            targetType: input.target.type,
            targetId: input.target.id,
            parameters: (encryptJsonFieldValue(cipher, normalizedParameters) as unknown) as Prisma.InputJsonValue,
            beforeSummary: input.beforeSummary === null
              ? null
              : encryptFieldValue(cipher, input.beforeSummary),
            afterSummary: encryptFieldValue(cipher, input.afterSummary),
            expiresAtTs: expiresAt,
            createdAtTs: trustedNow,
            updatedAtTs: trustedNow,
          },
        });
        return withToken(toPendingActionData(created, cipher));
      } catch (caught) {
        if (caught instanceof Prisma.PrismaClientKnownRequestError && caught.code === 'P2002') {
          const raced = await findByIdempotencyKey(prisma, input.teacherId, input.toolCallId);
          if (raced) return returnExistingOrConflict(raced, input, normalizedParameters);
        }
        return err(internalError('待确认操作保存失败'));
      }
    },

    async getPendingAction(input) {
      if (!nonEmptyString(input.pendingActionId)) {
        return err(validationError('pendingActionId 无效', 'pendingActionId'));
      }
      if (!nonEmptyString(input.teacherId)) return err(validationError('teacherId 无效', 'teacherId'));
      const prisma = await getClient();
      const scope = currentMixedProposalScope();
      const record = await prisma.pendingAction.findFirst({
        where: { id: input.pendingActionId, teacherId: input.teacherId,
          ...(scope && scope.teacherId === input.teacherId
            ? { conversationId: scope.conversationId, batchTaskId: scope.taskId, batchExecutionId: scope.executionId }
            : { batchTaskId: null }) },
      });
      if (!record) return err(notFound('待确认操作不存在'));
      const projected = toPendingActionData(record, cipher);
      if ((await filterUnavailableMaterialCandidateActions(prisma, [projected])).length === 0) {
        return err(notFound('待确认操作不存在'));
      }
      return withToken(projected);
    },

    async listForConversationToolCalls(input) {
      if (!nonEmptyString(input.teacherId)) return err(validationError('teacherId 无效', 'teacherId'));
      if (!nonEmptyString(input.conversationId)) {
        return err(validationError('conversationId 无效', 'conversationId'));
      }
      const toolCallIds = [...new Set(input.toolCallIds.filter((id) => nonEmptyString(id)))];
      const scope = currentMixedProposalScope();
      const ownedScope = scope && scope.teacherId === input.teacherId && scope.conversationId === input.conversationId ? scope : undefined;
      if (toolCallIds.length === 0) return ok([]);
      if (toolCallIds.length > 100) return err(validationError('toolCallIds 数量超过限制', 'toolCallIds'));
      const prisma = await getClient();
      const records = await prisma.pendingAction.findMany({
        where: {
          teacherId: input.teacherId,
          conversationId: input.conversationId,
          ...(ownedScope ? { batchTaskId: ownedScope.taskId, batchExecutionId: ownedScope.executionId } : { batchTaskId: null }),
          toolCallId: { in: ownedScope ? toolCallIds.map(id => id.startsWith('scope:') ? id
            : `scope:${createHash('sha256').update(`${ownedScope.taskId}:${ownedScope.executionId}:${id}`).digest('hex')}`) : toolCallIds },
        },
        orderBy: { toolCallId: 'asc' },
      });
      const projectedRecords = records.map(record => toPendingActionData(record, cipher));
      const visibleRecords = await filterUnavailableMaterialCandidateActions(prisma, projectedRecords);
      const visibleIds = new Set(visibleRecords.map(record => record.id));
      const result: PendingActionWithToken[] = [];
      for (const record of projectedRecords) {
        const unavailable = isMaterialCandidateAction(record) && !visibleIds.has(record.id);
        const projected = withToken(unavailable ? redactUnavailableMaterialCandidateAction(record) : record);
        if (!projected.ok) return projected;
        result.push(unavailable ? { ...projected.value, actionToken: '' } : projected.value);
      }
      return ok(result);
    },

    async listPendingForConversation(input) {
      if (!nonEmptyString(input.teacherId)) return err(validationError('teacherId 无效', 'teacherId'));
      if (!nonEmptyString(input.conversationId)) return err(validationError('conversationId 无效', 'conversationId'));
      if (!(input.activeAt instanceof Date) || Number.isNaN(input.activeAt.getTime())) return err(validationError('activeAt 无效', 'activeAt'));
      const limit = input.limit ?? 20;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) return err(validationError('待确认操作数量限制无效', 'limit'));
      const prisma = await getClient();
      const rows = await prisma.pendingAction.findMany({
        where: { teacherId: input.teacherId, conversationId: input.conversationId, batchTaskId: null, status: 'pending', expiresAtTs: { gt: input.activeAt } },
        orderBy: { createdAtTs: 'desc' }, take: limit,
      });
      const projected = rows.map(row => toPendingActionData(row, cipher));
      return ok(await filterUnavailableMaterialCandidateActions(prisma, projected));
    },

    async listActivePendingActions(input) {
      return createPendingActionAgendaReader(await getClient(), cipher).listActivePendingActions(input);
    },
  };
}
