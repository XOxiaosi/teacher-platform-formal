import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createFieldCipher, encryptFieldValue, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { safeToolDefinitions } from '../../../src/app/teaching-runtime/real-dsh-runtime.js';
import { parseHostRequest } from '../../../../../scripts/dsh-teaching-host.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createTeachingTaskRuntimeRunner } from '../../../src/app/teaching-runtime/task-runtime-runner.js';
import type { TeachingRuntimeDriver } from '../../../src/app/teaching-runtime/runtime-driver.js';
import { createActionTokenSigner, createPendingActionService } from '../../../src/features/pending-action/index.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';
import { createConversationService } from '../../../src/features/conversation/index.js';
import { extractToolCallIds } from '../../../src/app/routes/conversation-response.js';
import { createPaymentService, createLessonLedgerService } from '../../../src/features/payments/index.js';
import { createScheduleService } from '../../../src/features/scheduling/index.js';
import { createToolRegistry } from '../../../src/shared/tool-registry/index.js';
import { registerTeachingProposals } from '../../../src/app/teaching-runtime/teaching-proposals.js';

let database: IsolatedPostgres;
let prisma: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: 'synthetic-historical-completion-secret-32' });

beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });

const request = (studentId: string) => ({
  studentId,
  sessions: [
    { day: '2026-09-12', start: '10:00', end: '12:00' },
    { day: '2026-09-26', start: '10:00', end: '12:00' },
  ],
  format: '小班',
  location: '待补充',
  deductionPerSession: 1,
});

async function setup(options: { naturalRequest?: boolean; emptyBalance?: boolean } = {}) {
  const teacherId = `historical-completion-${randomUUID()}`;
  const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
  const conversation = await tasks.createConversation({ teacherId });
  if (!conversation.ok) throw new Error('conversation');
  const conversationId = conversation.value.id;
  const student = await prisma.student.create({ data: { teacherId,
    name: options.naturalRequest ? encryptFieldValue(cipher, '合成朱翔') : '合成朱翔', grade: '高一' } });
  const payment = options.emptyBalance ? { ok: true } : await createPaymentService({ getClient: async () => prisma, cipher }).createPayment({
    teacherId, studentId: student.id, clientRequestId: randomUUID(), amount: 3900,
    lessonCount: 15, paidAt: new Date('2026-09-29T00:00:00+08:00'),
  });
  if (!payment.ok) throw new Error('payment');
  if (options.naturalRequest) {
    const history = [
      { role: 'user', content: '添加第一个学生，合成朱翔，每周日上午十到十二上课，高三学生。' },
      { role: 'assistant', content: '学生和十月十一日起的周日课程已确认保存。' },
    ];
    for (const [index, turn] of history.entries()) await prisma.conversationTurn.create({ data: {
      teacherId, conversationId, role: turn.role, content: encryptFieldValue(cipher, turn.content), seq: index + 1,
      eventKey: `synthetic-history:${index}`, eventKind: turn.role === 'user' ? 'message_received' : 'assistant_message',
    } });
    await prisma.conversation.update({ where: { id: conversationId }, data: { nextEventSeq: history.length } });
    await prisma.recurrenceRule.create({ data: { teacherId, startDate: new Date('2026-10-11T00:00:00+08:00'),
      weekdays: [7], startTime: '10:00', endTime: '12:00', locationCiphertext: encryptFieldValue(cipher, ''),
      classFormat: 'one_to_one', participants: { create: [{ teacherId, studentId: student.id }] } } });
  }
  const conversations = createConversationService({ prisma, cipher });
  const pending = createPendingActionService({ prisma, cipher, actionTokenSigner: signer,
    conversationOwner: { getOwnedConversation: input => conversations.getConversation(input) } });
  const transaction = createConfirmationTransactionPort({ rawPrisma: prisma, cipher });
  const confirm = createConfirmPendingActionUseCase({ actionTokenSigner: signer, transaction });

  async function runRequest() {
    // Domain tests keep the original prepared snapshots, including stale
    // balance validation. Natural attendance cases exercise the real runner.
    if (!options.naturalRequest) {
      const registry = createToolRegistry();
      registerTeachingProposals(registry, { getClient: async () => prisma, teacherId, conversationId, cipher, signer });
      const result = await registry.execute('lessons.backfillComplete.prepare', request(student.id), { teacherId });
      const rows = await prisma.pendingAction.findMany({ where: { teacherId, conversationId }, select: { toolCallId: true } });
      const actions = await pending.listForConversationToolCalls({ teacherId, conversationId, toolCallIds: rows.map(row => row.toolCallId) });
      if (!actions.ok) throw new Error('domain confirmation');
      return { result, actions: actions.value };
    }
    const received = await tasks.receiveMessage({ teacherId, conversationId, clientRequestId: randomUUID(),
      message: options.naturalRequest ? '刚才那个学生国庆十月246上了三次课，早上10-12' : '补录两次历史小班课，确认完课并各扣 1 次课时' });
    if (!received.ok) throw new Error('receipt');
    let preparedId = '';
    const driver: TeachingRuntimeDriver = { availability: 'test', runtimeVersion: 'dsh-v1', async run(input) {
      if (options.naturalRequest) {
        const definitions = safeToolDefinitions(input);
        expect(definitions.map(tool => tool.name)).toContain('lessons.backfillComplete.prepare');
        expect(definitions.find(tool => tool.name === 'students.intake.prepare')?.parameters).toHaveProperty('properties.intent');
        expect(definitions.map(tool => tool.name)).not.toContain('students.create');
        expect(definitions.find(tool => tool.name === 'payments.create.prepare')?.parameters).toHaveProperty('properties.intent');
        const host = parseHostRequest({ sessionId: 'synthetic-attendance', executionId: input.executionId,
          sessionRoot: process.cwd(), resume: false, message: input.message, model: 'synthetic-only',
          budget: { model: 'synthetic-only', version: 1, maxInputTokens: 50000, maxOutputTokens: 1000 },
          history: input.history, tools: definitions });
        expect(host.tools.map(tool => tool.name)).toContain('lessons.backfillComplete.prepare');
      }
      const args = options.naturalRequest ? { ...request(student.id), format: '一对一',
        sessions: ['2026-10-02', '2026-10-04', '2026-10-06'].map(day => ({ day, start: '10:00', end: '12:00' })) } : request(student.id);
      const prepared = await input.tools.execute('lessons.backfillComplete.prepare', args);
      if (!prepared.ok) return { ok: false, error: { ...prepared.error, retryable: false } };
      preparedId = (prepared.value as { pendingActionId: string }).pendingActionId;
      return { ok: true, value: { reply: '请核对一次确认卡。', sessionRef: `synthetic:${input.taskId}`,
        status: 'waiting_input', checkpoint: null,
        cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 1, synthetic: true } } };
    } };
    const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks, driver, actionTokenSigner: signer });
    const result = await runner.run({ teacherId, taskId: received.value.task.id });
    const turns = await conversations.listConversationTurnsPage({ teacherId, conversationId });
    if (!turns.ok) throw new Error('turns');
    const actions = await pending.listForConversationToolCalls({ teacherId, conversationId,
      toolCallIds: extractToolCallIds(turns.value.items) });
    if (!actions.ok) throw new Error('confirmation');
    return { result, actions: actions.value.filter(action => action.pendingAction.id === preparedId) };
  }
  async function prepare() {
    const { result, actions } = await runRequest();
    if (actions.length !== 1) throw new Error('confirmation');
    const action = actions[0];
    return { result, action, input: { teacherId, pendingActionId: action.pendingAction.id, actionToken: action.actionToken } };
  }

  return { teacherId, student, prepare, runRequest, confirm };
}

describe('BUG-002 historical completion proposal', () => {
  it.each([false, true])('A11 routes natural attendance through real scoped host tools and saves three exact sessions once (zero balance: %s)', async emptyBalance => {
    const s = await setup({ naturalRequest: true, emptyBalance });
    const where = { teacherId: s.teacherId };
    const rules = await prisma.recurrenceRule.findMany({ where });
    if (emptyBalance) {
      // Existing planned occurrence uses the normal production shape (no
      // attendance row until completion), and must be reused even at balance 0.
      const existing = await createScheduleService({ getClient: async () => prisma, cipher }).createSchedule({
        teacherId: s.teacherId, clientRequestId: randomUUID(), type: 'lesson', participantIds: [s.student.id],
        classFormat: 'one_to_one', location: '待补充', scheduledStart: new Date('2026-10-02T10:00:00+08:00'),
        scheduledEnd: new Date('2026-10-02T12:00:00+08:00') });
      expect(existing.ok).toBe(true);
    }
    const prepared = await s.prepare();
    expect(prepared.result.ok).toBe(true);
    expect(prepared.action.pendingAction.actionName).toBe('assistant.intent');
    expect(prepared.action.pendingAction.parameters).toMatchObject({ toolName: 'lessons.backfillComplete.prepare', args: {
      studentId: s.student.id, deductionPerSession: 1, sessions: ['02', '04', '06'].map(day => ({ day: `2026-10-${day}`, start: '10:00', end: '12:00' })),
    } });
    expect(await prisma.lesson.count({ where })).toBe(0);
    const saved = await s.confirm.confirm(prepared.input); expect(saved.ok).toBe(true);
    expect(saved).toMatchObject({ ok: true, value: { result: { summary: expect.stringContaining('已为合成朱翔补录') } } });
    if (emptyBalance) expect(saved).toMatchObject({ ok: true, value: { result: { summary: expect.stringContaining('欠 3 次课时') } } });
    const schedules = await prisma.schedule.findMany({ where, orderBy: { scheduledStartTs: 'asc' },
      select: { scheduledStartTs: true, scheduledEndTs: true, status: true, participants: { select: { studentId: true } } } });
    expect(schedules).toEqual(['02', '04', '06'].map(day => ({ scheduledStartTs: new Date(`2026-10-${day}T10:00:00+08:00`),
      scheduledEndTs: new Date(`2026-10-${day}T12:00:00+08:00`), status: 'completed', participants: [{ studentId: s.student.id }] })));
    const deductions = await prisma.lessonLedgerEntry.findMany({ where: { ...where, entryType: 'attendance_deduction' },
      select: { lessonDelta: true, studentId: true } });
    expect(deductions).toEqual(Array.from({ length: 3 }, () => ({ lessonDelta: -1, studentId: s.student.id })));
    expect(await prisma.lesson.count({ where: { ...where, status: 'attended' } })).toBe(3);
    expect(await prisma.student.count({ where })).toBe(1);
    expect(await prisma.payment.count({ where })).toBe(emptyBalance ? 0 : 1);
    expect(await prisma.recurrenceRule.findMany({ where })).toEqual(rules);
    await expect(createLessonLedgerService({ getClient: async () => prisma, cipher }).calculateBalance({ teacherId: s.teacherId,
      studentId: s.student.id })).resolves.toMatchObject({ ok: true, value: { purchased: emptyBalance ? 0 : 15, attended: 3, remaining: emptyBalance ? -3 : 12 } });
    const beforeReplay = await prisma.lessonLedgerEntry.findMany({ where, orderBy: { id: 'asc' } });
    expect(await s.confirm.confirm(prepared.input)).toEqual(saved);
    expect(await prisma.lessonLedgerEntry.findMany({ where, orderBy: { id: 'asc' } })).toEqual(beforeReplay);
    const repeated = await s.prepare(); expect(repeated.result.ok).toBe(true);
    expect(await s.confirm.confirm(repeated.input)).toMatchObject({ ok: true, value: { result: { summary: expect.stringContaining('未重复写入') } } });
    expect(await prisma.pendingAction.count({ where: { ...where, actionName: 'lessons.backfillComplete' } })).toBe(1);
    expect(await prisma.pendingAction.count({ where: { ...where, actionName: 'assistant.intent', status: 'consumed' } })).toBe(2);
    expect(await prisma.lessonLedgerEntry.findMany({ where, orderBy: { id: 'asc' } })).toEqual(beforeReplay);
    expect(await prisma.schedule.count({ where })).toBe(3);
  });

  it('uses one confirmation to create two completed sessions, two immutable deductions and a 15 to 13 balance', async () => {
    const s = await setup();
    const prepared = await s.prepare();
    expect(prepared.result.ok).toBe(true);
    expect(prepared.action.pendingAction.actionName).toBe('lessons.backfillComplete');
    expect(prepared.action.pendingAction.afterSummary).toContain('15 → 13');
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_deduction' } })).toBe(0);

    const confirmed = await s.confirm.confirm(prepared.input);
    expect(confirmed).toMatchObject({ ok: true, value: { result: { summary: expect.stringContaining('剩余 13 次') } } });
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId, status: 'completed' } })).toBe(2);
    expect(await prisma.lesson.count({ where: { teacherId: s.teacherId, studentId: s.student.id, status: 'attended' } })).toBe(2);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, studentId: s.student.id, entryType: 'attendance_deduction' } })).toBe(2);
    expect(await prisma.scheduleCompletionSnapshot.count({ where: { teacherId: s.teacherId, studentId: s.student.id } })).toBe(2);
    expect(await prisma.scheduleCompletionSnapshot.findMany({ where: { teacherId: s.teacherId, studentId: s.student.id },
      orderBy: { balanceBefore: 'desc' }, select: { balanceBefore: true, balanceAfter: true } })).toEqual([
      { balanceBefore: 15, balanceAfter: 14 }, { balanceBefore: 14, balanceAfter: 13 },
    ]);
    await expect(createLessonLedgerService({ getClient: async () => prisma, cipher }).calculateBalance({
      teacherId: s.teacherId, studentId: s.student.id,
    })).resolves.toMatchObject({ ok: true, value: { purchased: 15, attended: 2, remaining: 13 } });

    const replayEffects = () => Promise.all([
      prisma.lessonLedgerEntry.findMany({ where: { teacherId: s.teacherId }, orderBy: { id: 'asc' } }),
      prisma.lesson.findMany({ where: { teacherId: s.teacherId }, orderBy: { id: 'asc' } }),
      prisma.scheduleCompletionSnapshot.findMany({ where: { teacherId: s.teacherId }, orderBy: { id: 'asc' } }),
      prisma.changeLog.count({ where: { teacherId: s.teacherId } }),
      prisma.conversationTurn.count({ where: { teacherId: s.teacherId, eventKey: `pending-action-result:${prepared.input.pendingActionId}` } }),
    ]);
    const beforeReplay = await replayEffects();
    expect(await s.confirm.confirm(prepared.input)).toEqual(confirmed);
    expect(await replayEffects()).toEqual(beforeReplay);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_deduction' } })).toBe(2);
    await expect(createLessonLedgerService({ getClient: async () => prisma, cipher }).calculateBalance({
      teacherId: s.teacherId, studentId: s.student.id,
    })).resolves.toMatchObject({ ok: true, value: { purchased: 15, attended: 2, remaining: 13 } });
    const repeated = await s.prepare();
    expect(repeated.result.ok).toBe(true);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(2);
  });

  it('rolls back both sessions when a conflict appears before confirmation', async () => {
    const s = await setup();
    const prepared = await s.prepare();
    await prisma.schedule.create({ data: { teacherId: s.teacherId, type: 'lesson', title: '合成冲突课程',
      scheduledStartTs: new Date('2026-09-26T10:30:00+08:00'), scheduledEndTs: new Date('2026-09-26T11:30:00+08:00') } });

    expect((await s.confirm.confirm(prepared.input)).ok).toBe(false);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await prisma.lesson.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_deduction' } })).toBe(0);
    expect(await prisma.pendingAction.findUnique({ where: { id: prepared.input.pendingActionId } })).toMatchObject({ status: 'pending' });
  });

  it('reuses an exact existing course and refuses a stale balance snapshot', async () => {
    const reused = await setup();
    const schedules = createScheduleService({ getClient: async () => prisma, cipher });
    const existing = await schedules.createSchedule({ teacherId: reused.teacherId, clientRequestId: randomUUID(),
      type: 'lesson', participantIds: [reused.student.id], classFormat: 'small_group', location: '待补充',
      scheduledStart: new Date('2026-09-12T10:00:00+08:00'), scheduledEnd: new Date('2026-09-12T12:00:00+08:00') });
    expect(existing.ok).toBe(true);
    const prepared = await reused.prepare();
    expect((await reused.confirm.confirm(prepared.input)).ok).toBe(true);
    expect(await prisma.schedule.count({ where: { teacherId: reused.teacherId } })).toBe(2);
    expect(await prisma.schedule.findUnique({ where: { id: existing.ok ? existing.value.schedule.id : '' } })).toMatchObject({ status: 'completed' });

    const stale = await setup();
    const stalePrepared = await stale.prepare();
    await createPaymentService({ getClient: async () => prisma, cipher }).createPayment({ teacherId: stale.teacherId,
      studentId: stale.student.id, clientRequestId: randomUUID(), amount: 260, lessonCount: 1, paidAt: new Date('2026-09-29T01:00:00+08:00') });
    expect((await stale.confirm.confirm(stalePrepared.input)).ok).toBe(false);
    expect(await prisma.schedule.count({ where: { teacherId: stale.teacherId } })).toBe(0);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: stale.teacherId, entryType: 'attendance_deduction' } })).toBe(0);
  });

  it('repairs a completed attended lesson that is missing its deduction ledger entry', async () => {
    const s = await setup();
    const schedules = createScheduleService({ getClient: async () => prisma, cipher });
    const existing = await schedules.createSchedule({ teacherId: s.teacherId, clientRequestId: randomUUID(),
      type: 'lesson', participantIds: [s.student.id], classFormat: 'small_group', location: '待补充',
      scheduledStart: new Date('2026-09-12T10:00:00+08:00'), scheduledEnd: new Date('2026-09-12T12:00:00+08:00') });
    if (!existing.ok) throw new Error('schedule');
    await prisma.schedule.update({ where: { id: existing.value.schedule.id }, data: { status: 'completed' } });
    await prisma.lesson.create({ data: { teacherId: s.teacherId, studentId: s.student.id,
      scheduleId: existing.value.schedule.id, dateTs: new Date('2026-09-12T10:00:00+08:00'), status: 'attended' } });

    const prepared = await s.prepare();
    expect(prepared.action.pendingAction.afterSummary).toContain('14 → 13');
    expect((await s.confirm.confirm(prepared.input)).ok).toBe(true);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId, status: 'completed' } })).toBe(2);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, studentId: s.student.id,
      entryType: 'attendance_deduction' } })).toBe(2);
    await expect(createLessonLedgerService({ getClient: async () => prisma, cipher }).calculateBalance({
      teacherId: s.teacherId, studentId: s.student.id,
    })).resolves.toMatchObject({ ok: true, value: { purchased: 15, attended: 2, remaining: 13 } });
  });
});
