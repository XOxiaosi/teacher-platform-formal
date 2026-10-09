import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { err, internalError, notFound, ok, type CommonError, type Result } from '@teacher-platform/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createMaterialCandidateConfirmableActionExecutor,
  MATERIAL_CANDIDATE_ACTION_NAME,
  MATERIAL_CANDIDATE_TARGET_TYPE,
  registerMaterialCandidateAssistantTools,
} from '../../../src/app/teaching-runtime/material-candidate-assistant.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { toAgentTurnDtos } from '../../../src/app/routes/conversation-response.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';
import { createCaptureService } from '../../../src/features/capture/index.js';
import {
  createActionTokenSigner,
  createPendingActionService,
  type PendingActionService,
  type PendingActionWithToken,
} from '../../../src/features/pending-action/index.js';
import { toPendingActionData } from '../../../src/features/pending-action/pending-action-mapper.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import type { ConversationTurnData } from '../../../src/features/conversation/types.js';
import { createFieldCipher, encryptFieldValue, encryptJsonFieldValue, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createToolRegistry } from '../../../src/shared/tool-registry/tool-registry.js';
import type { ToolRegistry } from '../../../src/shared/tool-registry/types.js';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';

let database: IsolatedPostgres;
let prisma: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: 'synthetic-material-candidate-confirm-secret-32' });

beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; }, 60_000);
afterAll(async () => { await database?.cleanup(); }, 30_000);

function valueOrThrow<T>(result: Result<T, CommonError>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function makePendingActions(): Pick<PendingActionService, 'createPendingAction' | 'listForConversationToolCalls'> {
  async function project(row: Awaited<ReturnType<typeof prisma.pendingAction.create>>): Promise<Result<PendingActionWithToken, CommonError>> {
    const actionToken = signer.sign(row.id);
    if (!actionToken.ok) return actionToken;
    return ok({ pendingAction: toPendingActionData(row, cipher), actionToken: actionToken.value });
  }

  return {
    async createPendingAction(input) {
      const rows = await prisma.$queryRaw<Array<{ now: Date }>>`SELECT CURRENT_TIMESTAMP AS "now"`;
      const now = rows[0]?.now;
      if (!now) return err(internalError('合成待确认时钟不可用'));
      const row = await prisma.pendingAction.create({ data: {
        teacherId: input.teacherId,
        conversationId: input.conversationId,
        toolCallId: input.toolCallId,
        actionName: input.actionName,
        targetType: input.target.type,
        targetId: input.target.id,
        parameters: encryptJsonFieldValue(cipher, input.parameters) as Prisma.InputJsonValue,
        beforeSummary: input.beforeSummary === null ? null : encryptFieldValue(cipher, input.beforeSummary),
        afterSummary: encryptFieldValue(cipher, input.afterSummary),
        expiresAtTs: new Date(now.getTime() + 15 * 60_000),
        createdAtTs: now,
        updatedAtTs: now,
      } });
      return project(row);
    },
    async listForConversationToolCalls(input) {
      const rows = await prisma.pendingAction.findMany({ where: {
        teacherId: input.teacherId,
        conversationId: input.conversationId,
        toolCallId: { in: input.toolCallIds },
      } });
      const items: PendingActionWithToken[] = [];
      for (const row of rows) {
        const projected = await project(row);
        if (!projected.ok) return projected;
        items.push(projected.value);
      }
      return ok(items);
    },
  };
}

function makePendingActionReader() {
  return createPendingActionService({
    prisma,
    cipher,
    actionTokenSigner: signer,
    conversationOwner: { async getOwnedConversation(input) { return ok({ id: input.conversationId, status: 'active' }); } },
  });
}

async function setup() {
  const teacherId = `material-candidate-${randomUUID()}`;
  const taskService = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
  const conversation = valueOrThrow(await taskService.createConversation({ teacherId }));
  const capture = createCaptureService({ prisma, cipher });
  const registry = createToolRegistry();
  registerMaterialCandidateAssistantTools(registry, {
    capture,
    pendingActions: makePendingActions(),
    getClient: async () => prisma,
    teacherId,
    conversationId: conversation.id,
  });
  const tools: ToolRegistry = registry;
  const confirmWithRegistry = (failAfterExecutor = false) => {
    const transaction = createConfirmationTransactionPort({
      rawPrisma: prisma,
      cipher,
      registryFactory: tx => ({
        get(actionName) {
          if (actionName !== MATERIAL_CANDIDATE_ACTION_NAME) return err(notFound('确认动作不存在'));
          const executor = createMaterialCandidateConfirmableActionExecutor(tx, cipher);
          if (!failAfterExecutor) return ok(executor);
          return ok({
            async execute(input) {
              const executed = await executor.execute(input);
              return executed.ok ? err(internalError('合成执行后失败')) : executed;
            },
          });
        },
      }),
    });
    return createConfirmPendingActionUseCase({ actionTokenSigner: signer, transaction });
  };
  const execute = (name: string, args: unknown, asTeacher = teacherId) => tools.execute(name, args, { teacherId: asTeacher });
  const confirm = async (pendingActionId: string, failAfterExecutor = false) => {
    const actionToken = signer.sign(pendingActionId);
    if (!actionToken.ok) return actionToken;
    return confirmWithRegistry(failAfterExecutor).confirm({ teacherId, pendingActionId, actionToken: actionToken.value });
  };
  return { teacherId, conversationId: conversation.id, capture, registry: tools, execute, confirm };
}

async function createCapture(s: Awaited<ReturnType<typeof setup>>, text = '原始材料：本周阅读第四章') {
  return valueOrThrow(await s.capture.createText({
    teacherId: s.teacherId,
    clientRequestId: randomUUID(),
    text,
    candidates: [{ text: '本周阅读第四章' }, { text: '下周提交练习' }],
  })).capture;
}

function pendingValue(result: Result<unknown, CommonError>) {
  return valueOrThrow(result) as { pendingActionId: string; candidateId: string; status: string; saved: boolean; summary: string };
}

describe('material candidate assistant', () => {
  it('keeps incomplete deferred material intents visible until explicit confirmation validates business fields', async () => {
    const s = await setup(); const reader = makePendingActionReader();
    for (const args of [{ text: '教师提供的待整理原文' }, { candidateId: '', text: '教师提供的待整理原文' }]) {
      const prepared = valueOrThrow(await reader.createPendingAction({ teacherId: s.teacherId, conversationId: s.conversationId,
        toolCallId: randomUUID(), actionName: 'assistant.intent', target: { type: 'TeacherPreference', id: s.teacherId },
        parameters: { version: 1, toolName: 'materials.candidates.edit.prepare', args },
        beforeSummary: null, afterSummary: '等待确认的材料意图' }));
      expect(await reader.getPendingAction({ teacherId: s.teacherId, pendingActionId: prepared.pendingAction.id })).toMatchObject({ ok: true });
      const history = valueOrThrow(await reader.listForConversationToolCalls({ teacherId: s.teacherId, conversationId: s.conversationId,
        toolCallIds: [prepared.pendingAction.toolCallId] }));
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({ pendingAction: { status: 'pending', parameters: { args } } });
      expect(history[0]!.actionToken).not.toBe('');
    }
  });
  it('applies deleted-source filtering to all deferred intent cards without exposing nested arguments', async () => {
    const s = await setup();
    const capture = await createCapture(s, '不可回显的意图材料原文');
    const reader = makePendingActionReader();
    const cards = [];
    for (const operation of ['edit', 'defer', 'reject', 'archive']) {
      const card = valueOrThrow(await reader.createPendingAction({ teacherId: s.teacherId, conversationId: s.conversationId,
        toolCallId: randomUUID(), actionName: 'assistant.intent', target: { type: 'TeacherPreference', id: s.teacherId },
        parameters: { version: 1, toolName: `materials.candidates.${operation}.prepare`,
          args: { eventId: capture.id, candidateId: capture.candidates[0]!.id, text: '不可回显的意图材料原文' } },
        beforeSummary: null, afterSummary: '不可回显的意图材料原文' }));
      cards.push(card.pendingAction);
      expect(await reader.getPendingAction({ teacherId: s.teacherId, pendingActionId: card.pendingAction.id })).toMatchObject({ ok: true });
    }
    expect(await s.capture.requestDeletion({ teacherId: s.teacherId, eventId: capture.id, clientRequestId: randomUUID() })).toMatchObject({ ok: true });
    for (const card of cards) expect(await reader.getPendingAction({ teacherId: s.teacherId, pendingActionId: card.id }))
      .toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await reader.listPendingForConversation({ teacherId: s.teacherId, conversationId: s.conversationId, activeAt: new Date() }))
      .toMatchObject({ ok: true, value: [] });
    expect(await reader.listActivePendingActions({ teacherId: s.teacherId, activeAt: new Date() }))
      .toMatchObject({ ok: true, value: { items: [] } });
    const history = valueOrThrow(await reader.listForConversationToolCalls({ teacherId: s.teacherId, conversationId: s.conversationId,
      toolCallIds: cards.map(card => card.toolCallId) }));
    expect(history).toHaveLength(4);
    for (const item of history) expect(item).toMatchObject({ actionToken: '', pendingAction: { status: 'cancelled', parameters: {}, beforeSummary: null } });
    expect(JSON.stringify(history)).not.toContain('不可回显的意图材料原文');
  });
  it('lists teacher-scoped source and version data, and commits edits only through confirmation with rollback and replay', async () => {
    const s = await setup();
    const capture = await createCapture(s);
    const candidate = capture.candidates[0]!;

    const listed = valueOrThrow(await s.execute('materials.candidates.list', {})) as { items: Array<Record<string, unknown>> };
    expect(listed.items).toHaveLength(2);
    expect(listed.items[0]).toMatchObject({ captureId: capture.id, candidateText: '本周阅读第四章', originalCandidateText: '本周阅读第四章', version: 1, reviewStatus: 'pending', sourceText: '原始材料：本周阅读第四章', sourceAvailability: 'available' });
    expect(listed.items[0]).not.toHaveProperty('mediaAssetIds');
    expect(await s.execute('materials.candidates.get', { eventId: capture.id, candidateId: candidate.id }, 'another-teacher'))
      .toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });

    const args = { eventId: capture.id, candidateId: candidate.id, version: 1, text: '本周完成第四章阅读' };
    const prepared = pendingValue(await s.execute('materials.candidates.edit.prepare', args));
    expect(prepared.status).toBe('pending_confirmation');
    expect(await s.capture.get({ teacherId: s.teacherId, eventId: capture.id }))
      .toMatchObject({ ok: true, value: { candidate: { payload: { text: '本周阅读第四章' }, version: 1 } } });
    const action = await prisma.pendingAction.findUniqueOrThrow({ where: { id: prepared.pendingActionId } });
    expect(action).toMatchObject({ actionName: MATERIAL_CANDIDATE_ACTION_NAME, targetType: MATERIAL_CANDIDATE_TARGET_TYPE, status: 'pending' });

    expect(await s.confirm(prepared.pendingActionId, true)).toMatchObject({ ok: false, error: { code: 'INTERNAL_ERROR' } });
    expect(await prisma.pendingAction.findUniqueOrThrow({ where: { id: prepared.pendingActionId } })).toMatchObject({ status: 'pending' });
    expect(await s.capture.get({ teacherId: s.teacherId, eventId: capture.id }))
      .toMatchObject({ ok: true, value: { candidate: { payload: { text: '本周阅读第四章' }, version: 1 } } });
    expect(await prisma.conversationTurn.count({ where: { conversationId: s.conversationId, eventKind: 'pending_action_confirmation_result' } })).toBe(0);

    expect(await s.confirm(prepared.pendingActionId)).toMatchObject({ ok: true, value: { result: { summary: expect.stringContaining('修改'), references: [] } } });
    expect(await s.capture.get({ teacherId: s.teacherId, eventId: capture.id }))
      .toMatchObject({ ok: true, value: { candidate: { payload: { text: '本周完成第四章阅读' }, version: 2, reviewStatus: 'pending' } } });
    expect(await prisma.pendingAction.findUniqueOrThrow({ where: { id: prepared.pendingActionId } })).toMatchObject({ status: 'consumed' });
    expect(pendingValue(await s.execute('materials.candidates.edit.prepare', args)))
      .toMatchObject({ pendingActionId: prepared.pendingActionId, status: 'already_saved', saved: true });
    expect(await prisma.pendingAction.count({ where: { conversationId: s.conversationId } })).toBe(1);
    expect(await prisma.conversationTurn.count({ where: { conversationId: s.conversationId, eventKind: 'pending_action_confirmation_result' } })).toBe(1);
  });

  it('defers and rejects with candidate version checks, incrementing versions only after confirmation', async () => {
    const s = await setup();
    const capture = await createCapture(s);
    const candidateId = capture.candidates[0]!.id;
    const defer = pendingValue(await s.execute('materials.candidates.defer.prepare', { eventId: capture.id, candidateId, version: 1 }));
    expect((await s.capture.get({ teacherId: s.teacherId, eventId: capture.id })).ok).toBe(true);
    expect(await s.confirm(defer.pendingActionId)).toMatchObject({ ok: true });
    expect(await s.capture.get({ teacherId: s.teacherId, eventId: capture.id }))
      .toMatchObject({ ok: true, value: { candidate: { reviewStatus: 'deferred', version: 2 } } });

    const reject = pendingValue(await s.execute('materials.candidates.reject.prepare', { eventId: capture.id, candidateId, version: 2 }));
    expect(await s.confirm(reject.pendingActionId)).toMatchObject({ ok: true });
    expect(await s.capture.get({ teacherId: s.teacherId, eventId: capture.id }))
      .toMatchObject({ ok: true, value: { candidate: { reviewStatus: 'rejected', version: 3 } } });
    expect(await s.execute('materials.candidates.defer.prepare', { eventId: capture.id, candidateId, version: 2 }))
      .toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
  });

  it('archives only to an explicitly selected owned student and replays the consumed confirmation receipt', async () => {
    const s = await setup();
    const student = await prisma.student.create({ data: { teacherId: s.teacherId, name: '材料归档合成学生', grade: '高一' } });
    const capture = await createCapture(s);
    const candidateId = capture.candidates[0]!.id;
    expect(await s.execute('materials.candidates.archive.prepare', { eventId: capture.id, candidateId, version: 1 }))
      .toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    expect(await prisma.pendingAction.count({ where: { conversationId: s.conversationId } })).toBe(0);

    const args = { eventId: capture.id, candidateId, version: 1, studentId: student.id, visibility: 'parent_shareable' };
    const prepared = pendingValue(await s.execute('materials.candidates.archive.prepare', args));
    expect(prepared.summary).toContain(student.name);
    expect(prepared.summary).toContain('parent_shareable');
    expect(await prisma.studentRecord.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await s.confirm(prepared.pendingActionId)).toMatchObject({ ok: true, value: { result: {
      references: [{ type: 'StudentRecord', id: expect.any(String) }],
    } } });

    const record = await prisma.studentRecord.findFirstOrThrow({ where: { teacherId: s.teacherId, studentId: student.id } });
    expect(record).toMatchObject({ reviewStatus: 'confirmed', visibility: 'parent_shareable' });
    expect(await prisma.studentSourceRecord.count({ where: { teacherId: s.teacherId, sourceEntityType: 'CaptureCandidate', sourceEntityId: candidateId } })).toBe(1);
    expect(await prisma.captureCandidate.findUniqueOrThrow({ where: { id: candidateId } }))
      .toMatchObject({ reviewStatus: 'confirmed', confirmedRecordId: record.id, confirmationRevision: 1, confirmationRequestId: expect.stringMatching(/^candidate-confirm:/u) });
    expect(pendingValue(await s.execute('materials.candidates.archive.prepare', args)))
      .toMatchObject({ pendingActionId: prepared.pendingActionId, status: 'already_saved', saved: true });
    expect(await prisma.studentRecord.count({ where: { teacherId: s.teacherId, studentId: student.id } })).toBe(1);
    expect(await s.capture.get({ teacherId: s.teacherId, eventId: capture.id }))
      .toMatchObject({ ok: true, value: { candidate: { confirmedRecord: { id: record.id, studentId: student.id, visibility: 'parent_shareable' } } } });
  });

  it('refuses a prepared archive after formal deletion hides the source tombstone', async () => {
    const s = await setup();
    const student = await prisma.student.create({ data: { teacherId: s.teacherId, name: '删除后不归档学生', grade: '高二' } });
    const capture = await createCapture(s, '删除后不可再归档');
    const candidateId = capture.candidates[0]!.id;
    const args = { eventId: capture.id, candidateId, version: 1, studentId: student.id };
    const prepared = pendingValue(await s.execute('materials.candidates.archive.prepare', args));

    expect(await s.capture.requestDeletion({ teacherId: s.teacherId, eventId: capture.id, clientRequestId: randomUUID() }))
      .toMatchObject({ ok: true, value: { receipt: { status: 'completed' } } });
    expect(await s.capture.get({ teacherId: s.teacherId, eventId: capture.id }))
      .toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await s.execute('materials.candidates.archive.prepare', args))
      .toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await s.confirm(prepared.pendingActionId)).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await prisma.pendingAction.findUniqueOrThrow({ where: { id: prepared.pendingActionId } })).toMatchObject({ status: 'pending' });
    expect(await prisma.studentRecord.count({ where: { teacherId: s.teacherId, studentId: student.id } })).toBe(0);
    expect(await prisma.studentSourceRecord.count({ where: { teacherId: s.teacherId, studentId: student.id } })).toBe(0);

    const reader = makePendingActionReader();
    const storedAction = await prisma.pendingAction.findUniqueOrThrow({ where: { id: prepared.pendingActionId } });
    expect(await reader.getPendingAction({ teacherId: s.teacherId, pendingActionId: prepared.pendingActionId }))
      .toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await reader.listPendingForConversation({ teacherId: s.teacherId, conversationId: s.conversationId, activeAt: new Date(), limit: 20 }))
      .toMatchObject({ ok: true, value: [] });
    const historyActions = valueOrThrow(await reader.listForConversationToolCalls({
      teacherId: s.teacherId, conversationId: s.conversationId, toolCallIds: [storedAction.toolCallId],
    }));
    expect(historyActions).toHaveLength(1);
    expect(historyActions[0]).toMatchObject({ actionToken: '', pendingAction: {
      beforeSummary: null, afterSummary: '原始材料已删除或不可用，此待确认操作已失效。', parameters: {}, status: 'cancelled',
    } });
    const historyTurn: ConversationTurnData = {
      id: randomUUID(), conversationId: s.conversationId, teacherId: s.teacherId, role: 'tool',
      content: '已准备操作，请核对后确认', toolCalls: null, toolResults: { toolCallId: storedAction.toolCallId },
      audioFileRef: null, eventKind: 'step_result', createdAt: new Date(),
    };
    const historyDto = toAgentTurnDtos([historyTurn], historyActions);
    expect(historyDto[0]).toMatchObject({ kind: 'confirmation', beforeSummary: null,
      afterSummary: '原始材料已删除或不可用，此待确认操作已失效。', parameterSummary: {}, status: 'cancelled', actionToken: null });
    expect(JSON.stringify(historyDto)).not.toContain('删除后不可再归档');
    expect(await reader.listActivePendingActions({ teacherId: s.teacherId, activeAt: new Date() }))
      .toMatchObject({ ok: true, value: { items: [] } });
  });

  it('does not replay edit, defer, or reject summaries after the source is deleted', async () => {
    const operations = [
      { tool: 'materials.candidates.edit.prepare', args: (eventId: string, candidateId: string) => ({ eventId, candidateId, version: 1, text: '不应再回显的编辑摘要' }) },
      { tool: 'materials.candidates.defer.prepare', args: (eventId: string, candidateId: string) => ({ eventId, candidateId, version: 1 }) },
      { tool: 'materials.candidates.reject.prepare', args: (eventId: string, candidateId: string) => ({ eventId, candidateId, version: 1 }) },
    ] as const;

    for (const operation of operations) {
      const s = await setup();
      const capture = await createCapture(s, '删除后不可回显的材料原文');
      const args = operation.args(capture.id, capture.candidates[0]!.id);
      const prepared = pendingValue(await s.execute(operation.tool, args));
      expect(prepared.summary).toContain('材料');
      expect(await s.capture.requestDeletion({ teacherId: s.teacherId, eventId: capture.id, clientRequestId: randomUUID() }))
        .toMatchObject({ ok: true, value: { receipt: { status: 'completed' } } });

      const replay = await s.execute(operation.tool, args);
      expect(replay).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
      expect(JSON.stringify(replay)).not.toContain('删除后不可回显的材料原文');
    }
  });
});
