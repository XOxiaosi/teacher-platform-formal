import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ok } from '@teacher-platform/contracts';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createTeachingTaskRuntimeRunner } from '../../../src/app/teaching-runtime/task-runtime-runner.js';
import { createActionTokenSigner, createPendingActionService } from '../../../src/features/pending-action/index.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';
import { createFieldCipher, decryptFieldValue, decryptJsonFieldValue, encryptFieldValue, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createStudentRecordsService } from '../../../src/features/student-records/index.js';
import { redactCaptureSources } from '../../../src/features/capture/capture-record-redaction.js';
import { redactCommunicationCreateReceipts } from '../../../src/features/student-communications/communication-receipts.js';
import { redactDeferredIntentReceipts } from '../../../src/app/teaching-runtime/deferred-intent-redaction.js';

let database: IsolatedPostgres;
let prisma: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: 'synthetic-record-intent-privacy-at-least-32' });
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });

async function setup() {
  const teacherId = `intent-privacy-${randomUUID()}`;
  const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
  const conversation = await tasks.createConversation({ teacherId });
  if (!conversation.ok) throw new Error('synthetic conversation');
  const conversationId = conversation.value.id;
  const student = await prisma.student.create({ data: { teacherId, name: '合成隐私学生', grade: '高一' } });
  const confirm = createConfirmPendingActionUseCase({ actionTokenSigner: signer,
    transaction: createConfirmationTransactionPort({ rawPrisma: prisma, cipher }) });
  const reader = createPendingActionService({ prisma, cipher, actionTokenSigner: signer,
    conversationOwner: { async getOwnedConversation() { return ok({ id: conversationId, status: 'active' }); } } });
  async function record(text: string, tool = 'students.records.capture.prepare') {
    const sent = await tasks.receiveMessage({ teacherId, conversationId, clientRequestId: randomUUID(), message: text,
      ...(tool === 'students.records.capture.prepare' ? { recordIntent: { studentId: student.id, originalText: text } } : {}) });
    if (!sent.ok) throw new Error('synthetic receive');
    const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks, actionTokenSigner: signer, driver: {
      availability: 'test', runtimeVersion: 'dsh-v1', async run(input) {
        expect(await input.tools.execute(tool, { studentId: student.id,
          ...(tool === 'communications.create.prepare' ? { occurredAt: '2026-10-09T08:00:00Z', direction: 'inbound', channel: 'wechat' }
            : { category: 'achievement' }), summary: text, sourceText: text, intent: text })).toMatchObject({ ok: true });
        return ok({ reply: text, status: 'waiting_input', sessionRef: `synthetic:${input.taskId}`,
          checkpoint: { schemaVersion: 1, runtimeVersion: 'dsh-v1', contextEpoch: input.contextEpoch, lastEventKey: 'synthetic-record' },
          cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 1, synthetic: true } });
      },
    } });
    expect(await runner.run({ teacherId, taskId: sent.value.task.id })).toMatchObject({ ok: true });
    const parent = await prisma.pendingAction.findFirstOrThrow({ where: { teacherId, actionName: 'assistant.intent', status: 'pending' } });
    const token = signer.sign(parent.id); if (!token.ok) throw new Error('synthetic token');
    const input = { teacherId, pendingActionId: parent.id, actionToken: token.value };
    const saved = await confirm.confirm(input);
    expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
    if (!saved.ok) throw new Error('synthetic confirm');
    const ref = saved.value.result.references.find(value => value.type === 'StudentRecord');
    if (!ref) throw new Error('synthetic record reference');
    const row = await prisma.studentRecord.findUniqueOrThrow({ where: { id: ref.id } });
    return { parent, row, input, taskId: sent.value.task.id, sourceTurnId: sent.value.receipt.userTurnId };
  }
  const records = (callback = redactDeferredIntentReceipts) => createStudentRecordsService({ getClient: async () => prisma, cipher,
    deletionCallbacks: { redactCaptureSources, redactCommunicationCreateReceipts, redactDeferredIntentReceipts: callback } });
  return { teacherId, conversationId, student, tasks, record, records, confirm, reader };
}

it.each(['students.records.capture.prepare', 'communications.create.prepare'])('erases only the confirmed %s record intent and its source while retaining independent records and preventing replay writes', async tool => {
  const s = await setup();
  const target = await s.record('删除目标合成原文', tool);
  const independent = await s.record('独立保留合成原文');
  const other = await setup(); const foreign = await other.record('跨教师保留合成原文');
  const deleteInput = { teacherId: s.teacherId, studentId: s.student.id, recordId: target.row.id,
    expectedUpdatedAt: target.row.updatedAtTs.toISOString(), idempotencyKey: randomUUID() };
  expect(await s.records().deleteRecord(deleteInput)).toMatchObject({ ok: true });
  expect(await s.records().deleteRecord(deleteInput)).toMatchObject({ ok: true, value: { replayed: true } });
  const parent = await prisma.pendingAction.findUniqueOrThrow({ where: { id: target.parent.id } });
  expect(parent.status).toBe('consumed');
  expect(decryptJsonFieldValue(cipher, parent.parameters)).toEqual({ redacted: true, reason: 'record_deleted' });
  expect(decryptFieldValue(cipher, parent.afterSummary)).not.toContain('删除目标合成原文');
  const child = await prisma.pendingAction.findFirstOrThrow({ where: { batchParentId: parent.id } });
  expect(decryptJsonFieldValue(cipher, child.parameters)).toEqual({ redacted: true, reason: 'record_deleted' });
  const source = await prisma.conversationTurn.findUniqueOrThrow({ where: { id: target.sourceTurnId } });
  expect(source).toMatchObject({ toolCalls: null, toolResults: null }); expect(source.redactedAtTs).not.toBeNull();
  expect(decryptFieldValue(cipher, source.content)).not.toContain('删除目标合成原文');
  const task = await prisma.taskRuntime.findUniqueOrThrow({ where: { id: target.taskId } });
  expect(task).toMatchObject({ dshSessionRef: null, dshCheckpoint: null, status: 'cancelled', leaseToken: null });
  expect(task.contextEpoch).toBeGreaterThan(0);
  const detail = await s.tasks.getTask({ teacherId: s.teacherId, taskId: target.taskId });
  expect(JSON.stringify(detail)).not.toContain('删除目标合成原文');
  const count = await prisma.studentRecord.count({ where: { teacherId: s.teacherId } });
  const replay = await s.confirm.confirm(target.input);
  expect(replay).toMatchObject({ ok: true, value: { result: { references: [] } } });
  expect(JSON.stringify(replay)).not.toContain('删除目标合成原文');
  expect(await prisma.studentRecord.count({ where: { teacherId: s.teacherId } })).toBe(count);
  for (const preserved of [independent, foreign]) {
    expect(await prisma.pendingAction.findUnique({ where: { id: preserved.parent.id } })).toMatchObject({
      id: preserved.parent.id, parameters: preserved.parent.parameters, afterSummary: preserved.parent.afterSummary, status: 'consumed' });
    expect((await prisma.studentRecord.findUniqueOrThrow({ where: { id: preserved.row.id } })).redactedAtTs).toBeNull();
    expect((await prisma.conversationTurn.findUniqueOrThrow({ where: { id: preserved.sourceTurnId } })).redactedAtTs).toBeNull();
  }
});

it('rolls back record erasure and every intent/source mutation if the redaction callback fails', async () => {
  const s = await setup(); const target = await s.record('事务保留合成原文');
  const before = await prisma.pendingAction.findUniqueOrThrow({ where: { id: target.parent.id } });
  const failing = s.records(async (...args) => { await redactDeferredIntentReceipts(...args); throw new Error('synthetic redaction failure'); });
  expect(await failing.deleteRecord({ teacherId: s.teacherId, studentId: s.student.id, recordId: target.row.id,
    expectedUpdatedAt: target.row.updatedAtTs.toISOString(), idempotencyKey: randomUUID() })).toMatchObject({ ok: false });
  expect(await prisma.pendingAction.findUnique({ where: { id: target.parent.id } })).toEqual(before);
  expect((await prisma.studentRecord.findUniqueOrThrow({ where: { id: target.row.id } })).redactedAtTs).toBeNull();
  expect((await prisma.conversationTurn.findUniqueOrThrow({ where: { id: target.sourceTurnId } })).redactedAtTs).toBeNull();
  expect((await prisma.taskRuntime.findUniqueOrThrow({ where: { id: target.taskId } })).dshSessionRef).not.toBeNull();
});

it('cancels only unconfirmed feedback intents with the deleted recordId and preserves saved feedback history', async () => {
  const s = await setup(); const target = await s.record('反馈引用的删除记录');
  const independent = await s.record('反馈引用的保留记录');
  const savedFeedback = await prisma.parentFeedback.create({ data: { teacherId: s.teacherId, studentId: s.student.id,
    title: encryptFieldValue(cipher, '已确认的历史反馈'), content: encryptFieldValue(cipher, '正式反馈历史保持原样'), status: 'reviewed' } });
  async function draft(recordId: string, text: string) {
    const received = await s.tasks.receiveMessage({ teacherId: s.teacherId, conversationId: s.conversationId,
      clientRequestId: randomUUID(), message: text });
    if (!received.ok) throw new Error('synthetic feedback receive');
    const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks: s.tasks, actionTokenSigner: signer, driver: {
      availability: 'test', runtimeVersion: 'dsh-v1', async run(input) {
        expect(await input.tools.execute('feedback.draft.create.prepare', { studentId: s.student.id, recordIds: [recordId],
          title: text, content: text, intent: text })).toMatchObject({ ok: true });
        return ok({ reply: text, status: 'waiting_input', sessionRef: `synthetic:${input.taskId}`, checkpoint: null,
          cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 1, synthetic: true } });
      },
    } });
    expect(await runner.run({ teacherId: s.teacherId, taskId: received.value.task.id })).toMatchObject({ ok: true });
    const parent = await prisma.pendingAction.findFirstOrThrow({ where: { teacherId: s.teacherId, actionName: 'assistant.intent', status: 'pending' } });
    return { parent, sourceId: received.value.receipt.userTurnId, taskId: received.value.task.id };
  }
  const retained = await draft(independent.row.id, '其他记录的反馈意图');
  const erased = await draft(target.row.id, '删除记录的反馈私有副本');
  const retainedBefore = await prisma.pendingAction.findUniqueOrThrow({ where: { id: retained.parent.id } });
  expect(await s.records().deleteRecord({ teacherId: s.teacherId, studentId: s.student.id, recordId: target.row.id,
    expectedUpdatedAt: target.row.updatedAtTs.toISOString(), idempotencyKey: randomUUID() })).toMatchObject({ ok: true });
  const erasedAfter = await prisma.pendingAction.findUniqueOrThrow({ where: { id: erased.parent.id } });
  expect(erasedAfter.status).toBe('cancelled');
  expect(decryptJsonFieldValue(cipher, erasedAfter.parameters)).toEqual({ redacted: true, reason: 'record_deleted' });
  expect(decryptFieldValue(cipher, erasedAfter.afterSummary)).not.toContain('删除记录的反馈私有副本');
  expect((await prisma.conversationTurn.findUniqueOrThrow({ where: { id: erased.sourceId } })).redactedAtTs).not.toBeNull();
  const token = signer.sign(erased.parent.id); if (!token.ok) throw new Error('synthetic token');
  expect(await s.confirm.confirm({ teacherId: s.teacherId, pendingActionId: erased.parent.id, actionToken: token.value })).toMatchObject({ ok: false });
  expect(await prisma.pendingAction.findUnique({ where: { id: retained.parent.id } })).toEqual(retainedBefore);
  expect((await prisma.conversationTurn.findUniqueOrThrow({ where: { id: retained.sourceId } })).redactedAtTs).toBeNull();
  expect(await prisma.parentFeedback.findUnique({ where: { id: savedFeedback.id } })).toEqual(savedFeedback);
  expect(await prisma.parentFeedback.count({ where: { teacherId: s.teacherId } })).toBe(1);
});
