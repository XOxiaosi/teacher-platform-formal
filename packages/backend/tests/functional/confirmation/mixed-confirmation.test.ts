import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createConversationService } from '../../../src/features/conversation/index.js';
import { createPendingActionService, type CreatePendingActionInput } from '../../../src/features/pending-action/index.js';
import { runWithMixedProposalScope } from '../../../src/features/pending-action/mixed-proposal-scope.js';
import { assembleMixedConfirmation } from '../../../src/app/confirmation/mixed-confirmation.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';
import { createCancelPendingActionUseCase } from '../../../src/app/use-cases/cancel-pending-action/index.js';
import { cipher, signer } from '../teaching-runtime/teaching-proposal-fixture.js';

let database: IsolatedPostgres;
let prisma: PrismaClient;
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });

async function setup() {
  const teacherId = `mixed-${randomUUID()}`;
  const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
  const conversation = await tasks.createConversation({ teacherId });
  if (!conversation.ok) throw new Error('conversation');
  const conversationId = conversation.value.id;
  const received = await tasks.receiveMessage({ teacherId, conversationId, clientRequestId: randomUUID(), message: '新增合成学生并添加备忘' });
  if (!received.ok) throw new Error('receive');
  const taskId = received.value.task.id;
  const executionId = received.value.receipt.executionId;
  const claimed = await tasks.claim({ teacherId, taskId });
  if (!claimed.ok || 'unavailable' in claimed.value) throw new Error('claim');
  const options = { getClient: async () => prisma, cipher, teacherId, conversationId, taskId, executionId,
    requestedWrites: ['students.create.prepare', 'memos.prepare'],
    leaseToken: claimed.value.lease.leaseToken, leaseEpoch: claimed.value.lease.leaseEpoch };
  const conversations = createConversationService({ prisma, cipher });
  const pending = createPendingActionService({ prisma, cipher, actionTokenSigner: signer,
    conversationOwner: { getOwnedConversation: input => conversations.getConversation(input) } });
  const confirm = createConfirmPendingActionUseCase({ actionTokenSigner: signer,
    transaction: createConfirmationTransactionPort({ rawPrisma: prisma, cipher }) });
  async function prepare(kind: 'memo' | 'student', custom: Partial<CreatePendingActionInput> = {}, autoSaveOnly = false) {
    const result = await runWithMixedProposalScope({ ...options, autoSaveOnly }, () => pending.createPendingAction({
      teacherId, conversationId, toolCallId: `proposal:${kind}`, actionName: kind === 'memo' ? 'memos.create' : 'students.create',
      target: { type: kind === 'memo' ? 'Memo' : 'Student', id: `proposal:${kind}` },
      parameters: { candidate: kind === 'memo' ? { title: '合成备课', content: '完整业务备注保留' } : { name: '合成批次学生', grade: '高三' } },
      beforeSummary: null, afterSummary: kind === 'memo' ? '添加备忘：完整业务备注保留' : '新增学生：合成批次学生，高三', ...custom,
    }));
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    return result.value;
  }
  async function assemble() {
    const result = await assembleMixedConfirmation(options);
    if (!result.ok || !result.value) throw new Error(JSON.stringify(result));
    const token = signer.sign(result.value.pendingActionId);
    if (!token.ok) throw new Error('token');
    return { ...result.value, input: { teacherId, pendingActionId: result.value.pendingActionId, actionToken: token.value } };
  }
  return { ...options, pending, confirm, prepare, assemble };
}

describe('A13 atomic mixed confirmation', () => {
  it('hides children immediately and confirms all actual operations once, including concurrent replay', async () => {
    const s = await setup();
    const memo = await s.prepare('memo');
    const student = await s.prepare('student');
    const childInput = { teacherId: s.teacherId, pendingActionId: memo.pendingAction.id, actionToken: memo.actionToken };
    expect((await s.confirm.confirm(childInput)).ok).toBe(false);
    expect((await s.pending.getPendingAction(childInput)).ok).toBe(false);
    expect(await s.pending.listActivePendingActions({ teacherId: s.teacherId, activeAt: new Date() })).toEqual({ ok: true, value: { items: [], total: 0 } });
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(0);
    const card = await s.assemble();
    expect(card.summary).toContain('本次安排（2项）');
    expect(card.summary).toContain('完整业务备注保留');
    expect(card.summary).toContain('合成批次学生，高三');
    expect(await s.assemble()).toEqual(card);
    const visible = await s.pending.listForConversationToolCalls({ teacherId: s.teacherId, conversationId: s.conversationId,
      toolCallIds: [memo.pendingAction.toolCallId, student.pendingAction.toolCallId, card.toolCallId] });
    expect(visible.ok && visible.value.map(item => item.pendingAction.actionName)).toEqual(['assistant.batch']);
    expect((await s.confirm.confirm({ ...card.input, teacherId: 'other-teacher' })).ok).toBe(false);
    const results = await Promise.all([s.confirm.confirm(card.input), s.confirm.confirm(card.input)]);
    expect(results[0]).toMatchObject({ ok: true });
    expect(results[1]).toEqual(results[0]);
    expect(await prisma.student.count({ where: { teacherId: s.teacherId, grade: '高三' } })).toBe(1);
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId, status: 'consumed' } })).toBe(3);
    expect(await prisma.changeLog.count({ where: { teacherId: s.teacherId, source: 'agent-confirmed' } })).toBe(2);
    expect(await prisma.conversationTurn.count({ where: { teacherId: s.teacherId, eventKind: 'pending_action_confirmation_result' } })).toBe(1);
    expect((await s.confirm.confirm(childInput)).ok).toBe(false);
  });

  it('rolls back earlier child business writes and all claims when a later child conflicts', async () => {
    const s = await setup();
    await s.prepare('memo');
    await s.prepare('student');
    const card = await s.assemble();
    await prisma.student.create({ data: { teacherId: s.teacherId, name: '合成批次学生', grade: '高三' } });
    expect((await s.confirm.confirm(card.input)).ok).toBe(false);
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.changeLog.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId, status: 'pending' } })).toBe(3);
    expect(await prisma.conversationTurn.count({ where: { teacherId: s.teacherId, eventKind: 'pending_action_confirmation_result' } })).toBe(0);
  });

  it('rejects an expired child atomically even if the parent remains in date', async () => {
    const s = await setup();
    await s.prepare('memo');
    const child = await s.prepare('student');
    const card = await s.assemble();
    await prisma.pendingAction.update({ where: { id: child.pendingAction.id }, data: { expiresAtTs: new Date(0) } });
    expect((await s.confirm.confirm(card.input)).ok).toBe(false);
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId, status: 'pending' } })).toBe(3);
  });

  it('binds children to the task, execution, conversation, and owner rather than accepting arbitrary IDs', async () => {
    const s = await setup();
    const child = await s.prepare('memo');
    await s.prepare('student');
    const card = await s.assemble();
    await prisma.pendingAction.update({ where: { id: child.pendingAction.id }, data: { batchExecutionId: 'different-execution' } });
    expect((await s.confirm.confirm(card.input)).ok).toBe(false);
    expect(await prisma.student.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });

  it('refuses assembly with a replaced lease and keeps unassembled children unconfirmable', async () => {
    const s = await setup();
    const child = await s.prepare('memo');
    const result = await assembleMixedConfirmation({ ...s, leaseToken: 'replaced-token' });
    expect(result.ok).toBe(false);
    expect((await s.confirm.confirm({ teacherId: s.teacherId, pendingActionId: child.pendingAction.id, actionToken: child.actionToken })).ok).toBe(false);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId, actionName: 'assistant.batch' } })).toBe(0);
  });

  it('does not publish incomplete domains, preserves before/after text and rejects proposals after complete assembly', async () => {
    const s = await setup();
    await s.prepare('memo', { beforeSummary: '原始说明：仍须保留' });
    expect(await assembleMixedConfirmation(s)).toEqual({ ok: true, value: null });
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId, actionName: 'assistant.batch' } })).toBe(0);
    await s.prepare('student');
    const card = await s.assemble();
    expect(card.summary).toContain('本次安排（2项）');
    expect(card.summary).toContain('合成批次学生');
    expect(card.summary).toContain('原始说明：仍须保留');
    await expect(s.prepare('student')).rejects.toThrow('组合提案已结束');
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(3);
  });

  it('never exposes an automatic-only prepared action after save failure or includes it in a batch', async () => {
    const s = await setup();
    const child = await s.prepare('memo', {}, true);
    expect(await assembleMixedConfirmation(s)).toEqual({ ok: true, value: null });
    expect((await s.confirm.confirm({ teacherId: s.teacherId, pendingActionId: child.pendingAction.id, actionToken: child.actionToken })).ok).toBe(false);
    expect(await s.pending.listActivePendingActions({ teacherId: s.teacherId, activeAt: new Date() })).toEqual({ ok: true, value: { items: [], total: 0 } });
  });

  it('cancels the whole batch without leaving any child independently confirmable', async () => {
    const s = await setup();
    const child = await s.prepare('memo');
    await s.prepare('student');
    const card = await s.assemble();
    const cancel = createCancelPendingActionUseCase({ actionTokenSigner: signer,
      transaction: createConfirmationTransactionPort({ rawPrisma: prisma, cipher }) });
    expect((await cancel.cancel(card.input)).ok).toBe(true);
    expect((await s.confirm.confirm(card.input)).ok).toBe(false);
    expect((await s.confirm.confirm({ teacherId: s.teacherId, pendingActionId: child.pendingAction.id, actionToken: child.actionToken })).ok).toBe(false);
    expect(await prisma.student.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });

  it('rolls back all earlier creations when a later schedule has a stale student version', async () => {
    const s = await setup();
    await s.prepare('memo');
    await s.prepare('student');
    const student = await prisma.student.create({ data: { teacherId: s.teacherId, name: '合成排课对象', grade: '高二' } });
    await s.prepare('memo', { toolCallId: 'proposal:stale-schedule', actionName: 'scheduling.create', target: { type: 'Schedule', id: 'proposal:schedule' },
      parameters: { candidate: { day: '2090-09-23', start: '10:00', end: '12:00', participants: [student.id], recurrence: 'once', location: '合成教室' },
        studentVersions: { [student.id]: student.updatedAtTs.toISOString() } }, afterSummary: '安排合成课程' });
    const card = await s.assemble();
    await prisma.student.update({ where: { id: student.id }, data: { updatedAtTs: new Date('2091-01-01') } });
    const result = await s.confirm.confirm(card.input);
    expect(result).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.student.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId, status: 'pending' } })).toBe(4);
  });
});
