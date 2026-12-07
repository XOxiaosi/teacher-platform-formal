import { currentMixedProposalScope } from '../../features/pending-action/mixed-proposal-scope.js';
import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { err, internalError, notFound, ok, validationError, versionConflict } from '@teacher-platform/contracts';
import type { CommonError, Result } from '@teacher-platform/contracts';
import { createCaptureService } from '../../features/capture/index.js';
import type { CaptureCandidateView, CaptureService, CaptureView } from '../../features/capture/types.js';
import { isRecord, nonempty, onlyKeys, pendingResult, positiveVersion, projectCandidate, readBaseArgs } from './material-candidate-assistant-projections.js';
import type { CandidateOperation } from './material-candidate-assistant-projections.js';
import type { PendingActionService, ConfirmableActionName, PendingActionTargetType } from '../../features/pending-action/index.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import type { ToolRegistry } from '../../shared/tool-registry/types.js';
import type { FieldCipher } from '../../shared/field-encryption/index.js';
import type { ConfirmableActionExecutionResult, ConfirmableActionExecutor, ConfirmableActionExecutorInput } from '../confirmation/types.js';

export const MATERIAL_CANDIDATE_ACTION_NAME = 'materials.candidate.update' as const;
export const MATERIAL_CANDIDATE_TARGET_TYPE = 'CaptureCandidate' as const;

type CaptureRead = Pick<CaptureService, 'list' | 'get'>;

export interface RegisterMaterialCandidateAssistantOptions {
  capture: CaptureRead;
  pendingActions: Pick<PendingActionService, 'createPendingAction'>
    & Partial<Pick<PendingActionService, 'listForConversationToolCalls'>>;
  getClient: () => Promise<PrismaClient>;
  teacherId: string;
  conversationId: string;
}

interface CandidateContext {
  capture: CaptureView;
  candidate: CaptureCandidateView;
}

interface PendingSummary {
  beforeSummary: string;
  afterSummary: string;
}

function hasAvailableSource(capture: CaptureView): boolean {
  if (!capture.mediaAssetIds?.length) return capture.sourceType === 'text';
  return capture.materialStatus === 'available';
}

function unavailableSourceError() {
  return validationError('材料原件或来源当前不可读取，不能编辑或归档；请先核对可用来源', 'source');
}

async function findCandidate(
  captureService: CaptureRead,
  teacherId: string,
  eventId: string,
  candidateId: string,
): Promise<Result<CandidateContext, CommonError>> {
  const result = await captureService.get({ teacherId, eventId });
  if (!result.ok) return result;
  const candidate = result.value.candidates.find(item => item.id === candidateId);
  if (!candidate) return err(notFound('材料候选不存在'));
  return ok({ capture: result.value, candidate });
}

function canProposeWrite(context: CandidateContext): Result<CandidateContext, CommonError> {
  if (!hasAvailableSource(context.capture)) return err(unavailableSourceError());
  if (context.candidate.reviewStatus !== 'pending' && context.candidate.reviewStatus !== 'deferred') {
    return err(versionConflict());
  }
  return ok(context);
}

export async function previewMaterialCandidate(captureService: CaptureRead, teacherId: string, args: Record<string, unknown>) {
  if (!nonempty(args.eventId) || !nonempty(args.candidateId) || !positiveVersion(args.version))
    return err(validationError('请先明确材料候选及其版本', 'arguments'));
  const current = await findCandidate(captureService, teacherId, args.eventId.trim(), args.candidateId.trim());
  if (!current.ok) return current;
  const writable = canProposeWrite(current.value);
  if (!writable.ok) return writable;
  const { capture, candidate } = writable.value;
  if (candidate.version !== args.version) return err(versionConflict());
  return ok(`原始材料：${capture.rawText}\n当前候选：${candidate.payload.text}`);
}

function pendingBaseId(input: {
  teacherId: string;
  conversationId: string;
  operation: CandidateOperation;
  eventId: string;
  candidateId: string;
  version: number;
  change: Record<string, unknown>;
}): string {
  const canonical = JSON.stringify([
    input.teacherId, input.conversationId, input.operation, input.eventId,
    input.candidateId, input.version, input.change,
  ]);
  return 'material-candidate:' + createHash('sha256').update(canonical).digest('hex');
}

async function findReusableCandidatePendingAction(
  options: RegisterMaterialCandidateAssistantOptions,
  input: { operation: CandidateOperation; eventId: string; candidateId: string; version: number; change: Record<string, unknown> },
): Promise<Result<unknown, CommonError> | null> {
  if (currentMixedProposalScope()?.autoSaveOnly) return null;
  const db = await options.getClient();
  const baseToolCallId = pendingBaseId({
    teacherId: options.teacherId, conversationId: options.conversationId, ...input,
  });
  const previous = await db.pendingAction.findMany({
    where: { teacherId: options.teacherId, conversationId: options.conversationId, toolCallId: { startsWith: baseToolCallId } },
    orderBy: { createdAtTs: 'desc' },
    select: { id: true, status: true, expiresAtTs: true, actionName: true, targetType: true, targetId: true, toolCallId: true },
  });
  const now = await createDatabaseTrustedClock(db).now();
  if (!now.ok) return now;
  const reusable = previous.find(row => row.status === 'consumed' || row.status === 'executing'
    || (row.status === 'pending' && row.expiresAtTs > now.value));
  if (!reusable) return null;
  if (reusable.actionName !== MATERIAL_CANDIDATE_ACTION_NAME
    || reusable.targetType !== MATERIAL_CANDIDATE_TARGET_TYPE
    || reusable.targetId !== input.candidateId) return err(versionConflict());

  const listForConversationToolCalls = options.pendingActions.listForConversationToolCalls;
  if (!listForConversationToolCalls) return err(internalError('待确认操作已存在，但无法读取其回执'));
  const projected = await listForConversationToolCalls.call(options.pendingActions, {
    teacherId: options.teacherId,
    conversationId: options.conversationId,
    toolCallIds: [reusable.toolCallId],
  });
  if (!projected.ok) return projected;
  const action = projected.value.find(item => item.pendingAction.id === reusable.id)?.pendingAction;
  if (!action) return err(internalError('待确认操作已存在，但无法读取其回执'));
  return pendingResult(action, input.candidateId);
}

async function createCandidatePendingAction(
  options: RegisterMaterialCandidateAssistantOptions,
  input: {
    operation: CandidateOperation;
    eventId: string;
    candidateId: string;
    version: number;
    expectedText: string;
    change: Record<string, unknown>;
    summary: PendingSummary;
  },
): Promise<Result<unknown, CommonError>> {
  const reusable = await findReusableCandidatePendingAction(options, input);
  if (reusable) return reusable;
  const db = await options.getClient();
  const baseToolCallId = pendingBaseId({
    teacherId: options.teacherId, conversationId: options.conversationId, operation: input.operation,
    eventId: input.eventId, candidateId: input.candidateId, version: input.version,
    change: input.change,
  });
  const previous = await db.pendingAction.findMany({
    where: { teacherId: options.teacherId, conversationId: options.conversationId, toolCallId: { startsWith: baseToolCallId } },
    orderBy: { createdAtTs: 'desc' },
  });
  const toolCallId = baseToolCallId + ':' + previous.length;
  const parameters = {
    operation: input.operation,
    eventId: input.eventId,
    candidateId: input.candidateId,
    version: input.version,
    expectedText: input.expectedText,
    ...input.change,
  };
  const result = await options.pendingActions.createPendingAction({
    teacherId: options.teacherId,
    conversationId: options.conversationId,
    toolCallId,
    actionName: MATERIAL_CANDIDATE_ACTION_NAME as ConfirmableActionName,
    target: { type: MATERIAL_CANDIDATE_TARGET_TYPE as PendingActionTargetType, id: input.candidateId },
    parameters,
    beforeSummary: input.summary.beforeSummary,
    afterSummary: input.summary.afterSummary,
  });
  if (!result.ok) return result;
  return pendingResult(result.value.pendingAction, input.candidateId);
}

function currentText(candidate: CaptureCandidateView): string {
  return candidate.payload.text;
}

async function prepareCandidate(
  options: RegisterMaterialCandidateAssistantOptions,
  input: {
    operation: CandidateOperation;
    eventId: string;
    candidateId: string;
    version: number;
    change: Record<string, unknown>;
    summary: (context: CandidateContext, extra: Record<string, unknown>) => PendingSummary;
    extra?: Record<string, unknown>;
  },
): Promise<Result<unknown, CommonError>> {
  const current = await findCandidate(options.capture, options.teacherId, input.eventId, input.candidateId);
  if (!current.ok) return current;
  if (!hasAvailableSource(current.value.capture)) return err(unavailableSourceError());
  const reusable = await findReusableCandidatePendingAction(options, input);
  if (reusable) return reusable;
  const writable = canProposeWrite(current.value);
  if (!writable.ok) return writable;
  if (current.value.candidate.version !== input.version) return err(versionConflict());

  const expectedText = currentText(current.value.candidate);
  const change = input.change;
  const summary = input.summary(current.value, input.extra ?? {});
  return createCandidatePendingAction(options, {
    operation: input.operation, eventId: input.eventId, candidateId: input.candidateId,
    version: input.version, expectedText, change, summary,
  });
}

export function registerMaterialCandidateAssistantTools(
  registry: ToolRegistry,
  options: RegisterMaterialCandidateAssistantOptions,
): void {
  if (!options.teacherId.trim() || !options.conversationId.trim()) {
    throw new Error('材料候选助手必须绑定已认证教师与会话');
  }

  registry.register({
    name: 'materials.candidates.list',
    description: '列出当前教师的材料候选、来源状态、处理状态和版本；只读。',
    sideEffect: 'read',
    parameters: { type: 'object', additionalProperties: false, properties: {
      cursor: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 100 },
    } },
  }, async (args, context) => {
    if (context.teacherId !== options.teacherId) return err(notFound('会话不存在'));
    if (!isRecord(args) || !onlyKeys(args, ['cursor', 'limit'])
      || (args.cursor !== undefined && typeof args.cursor !== 'string')
      || (args.limit !== undefined && (!Number.isSafeInteger(args.limit) || Number(args.limit) < 1 || Number(args.limit) > 100))) {
      return err(validationError('材料候选列表参数不合法', 'arguments'));
    }
    const result = await options.capture.list({
      teacherId: options.teacherId,
      cursor: typeof args.cursor === 'string' ? args.cursor : undefined,
      limit: typeof args.limit === 'number' ? args.limit : undefined,
    });
    if (!result.ok) return result;
    return ok({
      items: result.value.items.flatMap(row => row.candidates.map(candidate => projectCandidate(row, candidate))),
      nextCursor: result.value.nextCursor,
    });
  });

  registry.register({
    name: 'materials.candidates.get',
    description: '查看当前教师某份材料中的指定候选、原始说明、来源可用状态与当前版本；只读。',
    sideEffect: 'read',
    parameters: { type: 'object', additionalProperties: false, properties: {
      eventId: { type: 'string' }, candidateId: { type: 'string' },
    }, required: ['eventId', 'candidateId'] },
  }, async (args, context) => {
    if (context.teacherId !== options.teacherId) return err(notFound('会话不存在'));
    if (!isRecord(args) || !onlyKeys(args, ['eventId', 'candidateId'])
      || !nonempty(args.eventId) || !nonempty(args.candidateId)) return err(validationError('材料编号和候选编号必填', 'arguments'));
    const result = await findCandidate(options.capture, options.teacherId, args.eventId.trim(), args.candidateId.trim());
    return result.ok ? ok(projectCandidate(result.value.capture, result.value.candidate)) : result;
  });

  registry.register({
    name: 'materials.candidates.edit.prepare',
    description: '准备修改一项材料候选的确认卡；展示原文与修改后内容，教师确认前不写入。',
    sideEffect: 'update',
    confirmation: 'required',
    parameters: { type: 'object', additionalProperties: false, properties: {
      eventId: { type: 'string' }, candidateId: { type: 'string' }, version: { type: 'integer', minimum: 1 }, text: { type: 'string' },
    }, required: ['eventId', 'candidateId', 'version', 'text'] },
  }, async (args, context) => {
    if (context.teacherId !== options.teacherId) return err(notFound('会话不存在'));
    const parsed = readBaseArgs(args, 'edit', ['eventId', 'candidateId', 'version', 'text']);
    if (!parsed.ok) return parsed;
    if (!nonempty((args as Record<string, unknown>).text) || ((args as Record<string, unknown>).text as string).length > 12000) {
      return err(validationError('修改内容必须为 1 至 12000 个字符', 'text'));
    }
    const text = ((args as Record<string, unknown>).text as string).trim();
    return prepareCandidate(options, {
      ...parsed.value, change: { text },
      summary: (current) => ({
        beforeSummary: '材料候选当前文字：' + currentText(current.candidate),
        afterSummary: '修改材料候选文字为：' + text,
      }),
    });
  });

  for (const operation of ['defer', 'reject'] as const) {
    registry.register({
      name: operation === 'defer' ? 'materials.candidates.defer.prepare' : 'materials.candidates.reject.prepare',
      description: operation === 'defer' ? '准备暂留一项材料候选的确认卡；教师确认前不改变状态。' : '准备拒绝一项材料候选的确认卡；教师确认前不改变状态。',
      sideEffect: operation === 'reject' ? 'destructive' : 'update',
      confirmation: 'required',
      parameters: { type: 'object', additionalProperties: false, properties: {
        eventId: { type: 'string' }, candidateId: { type: 'string' }, version: { type: 'integer', minimum: 1 },
      }, required: ['eventId', 'candidateId', 'version'] },
    }, async (args, context) => {
      if (context.teacherId !== options.teacherId) return err(notFound('会话不存在'));
      const parsed = readBaseArgs(args, operation, ['eventId', 'candidateId', 'version']);
      if (!parsed.ok) return parsed;
      return prepareCandidate(options, {
        ...parsed.value, change: {},
        summary: (current) => ({
          beforeSummary: '材料候选当前状态：' + current.candidate.reviewStatus + '；文字：' + currentText(current.candidate),
          afterSummary: operation === 'defer' ? '暂留这项材料候选，不归档为正式记录' : '拒绝这项材料候选，不归档为正式记录',
        }),
      });
    });
  }

  registry.register({
    name: 'materials.candidates.archive.prepare',
    description: '准备把指定材料候选归档到教师明确指定的学生；必须提供学生编号，不得推断或更改归属，教师确认前不保存。',
    sideEffect: 'create',
    confirmation: 'required',
    parameters: { type: 'object', additionalProperties: false, properties: {
      eventId: { type: 'string' }, candidateId: { type: 'string' }, version: { type: 'integer', minimum: 1 },
      studentId: { type: 'string' }, scheduleId: { type: 'string' }, visibility: { type: 'string', enum: ['internal_only', 'parent_shareable'] },
    }, required: ['eventId', 'candidateId', 'version', 'studentId'] },
  }, async (args, context) => {
    if (context.teacherId !== options.teacherId) return err(notFound('会话不存在'));
    if (!isRecord(args) || !onlyKeys(args, ['eventId', 'candidateId', 'version', 'studentId', 'scheduleId', 'visibility'])) {
      return err(validationError('材料归档参数不合法', 'arguments'));
    }
    const parsed = readBaseArgs(args, 'archive', ['eventId', 'candidateId', 'version', 'studentId', 'scheduleId', 'visibility']);
    if (!parsed.ok) return parsed;
    if (!nonempty(args.studentId) || (args.scheduleId !== undefined && !nonempty(args.scheduleId))
      || (args.visibility !== undefined && args.visibility !== 'internal_only' && args.visibility !== 'parent_shareable')) {
      return err(validationError('归档学生、课程或可见范围参数不合法', 'arguments'));
    }
    const visibility = (args.visibility ?? 'internal_only') as 'internal_only' | 'parent_shareable';
    const change = {
      studentId: args.studentId.trim(),
      ...(typeof args.scheduleId === 'string' ? { scheduleId: args.scheduleId.trim() } : {}),
      visibility,
    };
    const current = await findCandidate(options.capture, options.teacherId, parsed.value.eventId, parsed.value.candidateId);
    if (!current.ok) return current;
    if (!hasAvailableSource(current.value.capture)) return err(unavailableSourceError());
    const reusable = await findReusableCandidatePendingAction(options, {
      operation: 'archive', eventId: parsed.value.eventId, candidateId: parsed.value.candidateId,
      version: parsed.value.version, change,
    });
    if (reusable) return reusable;
    const writable = canProposeWrite(current.value);
    if (!writable.ok) return writable;
    if (current.value.candidate.version !== parsed.value.version || !current.value.candidate.payload.text.trim()) return err(versionConflict());

    const db = await options.getClient();
    const student = await db.student.findFirst({ where: { id: args.studentId.trim(), teacherId: options.teacherId }, select: { id: true, name: true } });
    if (!student) return err(notFound('学生不存在'));
    if (typeof args.scheduleId === 'string') {
      const participant = await db.scheduleParticipant.findFirst({
        where: { scheduleId: args.scheduleId.trim(), studentId: student.id, teacherId: options.teacherId,
          schedule: { teacherId: options.teacherId, status: 'completed' } }, select: { id: true },
      });
      if (!participant) return err(notFound('课程或学生参与记录不存在'));
    }
    const scheduleText = typeof args.scheduleId === 'string' ? '，关联已完成课程 ' + args.scheduleId.trim() : '';
    return createCandidatePendingAction(options, {
      ...parsed.value, expectedText: current.value.candidate.payload.text,
      change: { ...change, studentId: student.id },
      summary: {
        beforeSummary: '待归档材料候选：' + current.value.candidate.payload.text,
        afterSummary: '将把以下内容归档给学生 ' + student.name + '（' + student.id + '）' + scheduleText + '；可见范围：' + visibility + '。确认前不会写入。',
      },
    });
  });
}

function parseActionInput(input: ConfirmableActionExecutorInput): Result<{
  operation: CandidateOperation;
  eventId: string;
  candidateId: string;
  version: number;
  expectedText: string;
  parameters: Record<string, unknown>;
}, CommonError> {
  const parameters = input.parameters;
  if (String(input.target.type) !== MATERIAL_CANDIDATE_TARGET_TYPE || !isRecord(parameters)
    || !nonempty(input.target.id) || parameters.candidateId !== input.target.id
    || !nonempty(parameters.eventId) || !positiveVersion(parameters.version) || typeof parameters.expectedText !== 'string') {
    return err(validationError('待确认的材料候选目标或版本不合法', 'parameters'));
  }
  const operation = parameters.operation;
  if (operation !== 'edit' && operation !== 'defer' && operation !== 'reject' && operation !== 'archive') {
    return err(validationError('待确认的材料候选操作不合法', 'operation'));
  }
  const allowed = operation === 'edit' ? ['operation', 'eventId', 'candidateId', 'version', 'expectedText', 'text']
    : operation === 'defer' || operation === 'reject' ? ['operation', 'eventId', 'candidateId', 'version', 'expectedText']
      : ['operation', 'eventId', 'candidateId', 'version', 'expectedText', 'studentId', 'scheduleId', 'visibility'];
  if (!onlyKeys(parameters, allowed)
    || (operation === 'edit' && !nonempty(parameters.text))
    || (operation === 'archive' && (!nonempty(parameters.studentId)
      || (parameters.scheduleId !== undefined && !nonempty(parameters.scheduleId))
      || (parameters.visibility !== 'internal_only' && parameters.visibility !== 'parent_shareable')))) {
    return err(validationError('待确认的材料候选参数不完整或含有额外字段', 'parameters'));
  }
  return ok({
    operation, eventId: parameters.eventId, candidateId: input.target.id,
    version: parameters.version, expectedText: parameters.expectedText, parameters,
  });
}

function captureServiceInsideConfirmationTransaction(tx: Prisma.TransactionClient, cipher?: FieldCipher): CaptureService {
  // CaptureService.confirmRecord/editCandidate use $transaction internally. In a
  // confirmation action the owner transaction already exists; this facade maps
  // that nested callback onto the same tx so the candidate receipt, formal
  // record, pending action consumption, and confirmation result commit together.
  const transactionalClient = new Proxy(tx as unknown as PrismaClient, {
    get(target, property) {
      if (property === '$transaction') {
        return async (work: (client: Prisma.TransactionClient) => Promise<unknown>) => work(tx);
      }
      return Reflect.get(target, property, target);
    },
  });
  return createCaptureService({ prisma: transactionalClient, getClient: async () => transactionalClient, cipher });
}

export function createMaterialCandidateConfirmableActionExecutor(
  tx: Prisma.TransactionClient,
  cipher?: FieldCipher,
): ConfirmableActionExecutor {
  const capture = captureServiceInsideConfirmationTransaction(tx, cipher);

  return {
    async execute(input) {
      const parsed = parseActionInput(input);
      if (!parsed.ok) return parsed;
      const current = await findCandidate(capture, input.teacherId, parsed.value.eventId, parsed.value.candidateId);
      if (!current.ok) return current;
      const writable = canProposeWrite(current.value);
      if (!writable.ok) return writable;
      if (current.value.candidate.version !== parsed.value.version
        || current.value.candidate.payload.text !== parsed.value.expectedText) return err(versionConflict());

      if (parsed.value.operation === 'edit') {
        const changed = await capture.editCandidate({
          teacherId: input.teacherId, eventId: parsed.value.eventId, candidateId: parsed.value.candidateId,
          version: parsed.value.version, text: parsed.value.parameters.text as string,
        });
        if (!changed.ok) return changed;
        const result = changed.value.candidates.find(candidate => candidate.id === parsed.value.candidateId);
        if (!result || result.version !== parsed.value.version + 1 || result.payload.text !== parsed.value.parameters.text) return err(versionConflict());
        return ok<ConfirmableActionExecutionResult>({
          summary: '材料候选已修改。',
          references: [],
        });
      }

      if (parsed.value.operation === 'defer' || parsed.value.operation === 'reject') {
        const action = parsed.value.operation === 'defer' ? 'defer' : 'reject';
        const changed = await capture.reviewCandidate({
          teacherId: input.teacherId, eventId: parsed.value.eventId, candidateId: parsed.value.candidateId,
          version: parsed.value.version, action,
        });
        if (!changed.ok) return changed;
        const result = changed.value.candidates.find(candidate => candidate.id === parsed.value.candidateId);
        const expectedStatus = action === 'defer' ? 'deferred' : 'rejected';
        if (!result || result.version !== parsed.value.version + 1 || result.reviewStatus !== expectedStatus) return err(versionConflict());
        return ok<ConfirmableActionExecutionResult>({
          summary: action === 'defer' ? '材料候选已暂留。' : '材料候选已拒绝。',
          references: [],
        });
      }

      const confirmed = await capture.confirmRecord({
        executionSource: input.executionSource ?? 'agent-confirmed',
        teacherId: input.teacherId, eventId: parsed.value.eventId, candidateId: parsed.value.candidateId,
        version: parsed.value.version, studentId: parsed.value.parameters.studentId as string,
        ...(typeof parsed.value.parameters.scheduleId === 'string' ? { scheduleId: parsed.value.parameters.scheduleId } : {}),
        visibility: parsed.value.parameters.visibility as 'internal_only' | 'parent_shareable',
        clientRequestId: 'candidate-confirm:' + createHash('sha256').update(input.pendingActionId).digest('hex'),
      });
      if (!confirmed.ok) return confirmed;
      return ok<ConfirmableActionExecutionResult>({
        summary: '材料候选已归档为教师正式记录。',
        references: [{ type: 'StudentRecord', id: confirmed.value.recordId }],
      });
    },
  };
}
