import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createTeachingTaskRuntimeRunner } from '../../../src/app/teaching-runtime/task-runtime-runner.js';
import type { TeachingRuntimeDriver } from '../../../src/app/teaching-runtime/runtime-driver.js';
import { createActionTokenSigner, createPendingActionService } from '../../../src/features/pending-action/index.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';
import { createCancelPendingActionUseCase } from '../../../src/app/use-cases/cancel-pending-action/index.js';
import { createConversationService } from '../../../src/features/conversation/index.js';
import { extractToolCallIds, toAgentTurnDtos } from '../../../src/app/routes/conversation-response.js';
import { createTeachingRegistry } from '../../../src/app/teaching-runtime/create-teaching-registry.js';
import { createStudentRecordsService } from '../../../src/features/student-records/index.js';
import { parseCreateCandidate } from '../../../src/app/confirmation/teaching-create-actions.js';
import { createSchedulingWebService } from '../../../src/features/scheduling-web/index.js';

let database: IsolatedPostgres;
let prisma: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: 'synthetic-proposal-secret-at-least-32-characters' });
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });

async function setup() {
  const teacherId = `proposal-${randomUUID()}`;
  const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
  const conversation = await tasks.createConversation({ teacherId }); if (!conversation.ok) throw new Error('conversation');
  const conversationId = conversation.value.id;
  const students = await Promise.all(['合成甲', '合成乙', '合成丙', '合成丁'].map(name => prisma.student.create({ data: { teacherId, name, grade: '高一' } })));
  const conversations = createConversationService({ prisma, cipher });
  const pending = createPendingActionService({ prisma, cipher, actionTokenSigner: signer,
    conversationOwner: { getOwnedConversation: input => conversations.getConversation(input) } });
  const transaction = createConfirmationTransactionPort({ rawPrisma: prisma });
  const confirm = createConfirmPendingActionUseCase({ actionTokenSigner: signer, transaction });
  async function prepare(name = 'scheduling.prepare', args: unknown = { day: '2090-09-23', start: '10:00', end: '12:00',
    participants: [students[0].id], format: '一对一', location: '合成教室', recurrence: 'once' }) {
    const received = await tasks.receiveMessage({ teacherId, conversationId, clientRequestId: randomUUID(), message: '准备已明确日期的课程与备忘' });
    if (!received.ok) throw new Error('receipt');
    const driver: TeachingRuntimeDriver = { availability: 'test', runtimeVersion: 'dsh-v1', async run(input) {
      const prepared = await input.tools.execute(name, args);
      if (!prepared.ok) return { ok: false, error: { ...prepared.error, retryable: false } };
      return { ok: true, value: { reply: '请逐项核对确认卡，尚未保存。', sessionRef: `synthetic:${input.taskId}`,
        status: 'waiting_input', checkpoint: null,
        cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 1, synthetic: true } } };
    } };
    const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks, driver, actionTokenSigner: signer });
    const result = await runner.run({ teacherId, taskId: received.value.task.id });
    return { result, taskId: received.value.task.id };
  }
  async function card() {
    const rows = await conversations.listConversationTurnsPage({ teacherId, conversationId }); if (!rows.ok) throw new Error('turns');
    const actions = await pending.listForConversationToolCalls({ teacherId, conversationId, toolCallIds: extractToolCallIds(rows.value.items) });
    if (!actions.ok) throw new Error('pending');
    const latestToolCallId = extractToolCallIds(rows.value.items).at(-1);
    const action = actions.value.find(item => item.pendingAction.toolCallId === latestToolCallId);
    if (!action) throw new Error('no confirmation card');
    const dtos = toAgentTurnDtos(rows.value.items, actions.value);
    expect(dtos.some(turn => turn.kind === 'confirmation')).toBe(true);
    return { action, input: { teacherId, pendingActionId: action.pendingAction.id, actionToken: action.actionToken } };
  }
  return { teacherId, students, prepare, card, confirm, transaction, pending, conversationId, conversations };
}

async function createConfirmedShareableRecord(input: {
  teacherId: string;
  studentId: string;
  summary: string;
  structuredData?: Record<string, unknown>;
}) {
  const records = createStudentRecordsService({ getClient: async () => prisma, cipher });
  const created = await records.createRecord({ teacherId: input.teacherId, studentId: input.studentId,
    category: 'lesson_observation', summary: input.summary, visibility: 'needs_review', structuredData: input.structuredData });
  if (!created.ok) throw new Error(created.error.message);
  const reviewed = await records.reviewRecord({ teacherId: input.teacherId, studentId: input.studentId,
    recordId: created.value.id, reviewStatus: 'confirmed', visibility: 'parent_shareable' });
  if (!reviewed.ok) throw new Error(reviewed.error.message);
  return reviewed.value.id;
}

describe('CHAT-003 proposal to teacher confirmation', () => {
  it('keeps a feedback draft inert until confirmation and persists the approved evidence snapshot', async () => {
    const s = await setup();
    const registry = createTeachingRegistry(async () => prisma);
    const studentId = s.students[0].id;
    const args = { studentId, title: '课堂反馈', content: '今天能独立完成基础题。' };
    expect(registry.list().map(tool => tool.name)).not.toContain('feedback.draft.create');
    const records = createStudentRecordsService({ getClient: async () => prisma, cipher });
    const created = await records.createRecord({ teacherId: s.teacherId, studentId,
      category: 'lesson_observation', summary: '今天能独立完成基础题。', visibility: 'needs_review' });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const reviewed = await records.reviewRecord({ teacherId: s.teacherId, studentId,
      recordId: created.value.id, reviewStatus: 'confirmed', visibility: 'parent_shareable' });
    expect(reviewed.ok).toBe(true);
    const context = await registry.execute('feedback.context', { studentId, recordIds: [created.value.id] }, { teacherId: s.teacherId });
    expect(context.ok && (context.value as { evidence: unknown[] }).evidence).toHaveLength(1);
    expect((await s.prepare('feedback.draft.create.prepare', { ...args, recordIds: [created.value.id] })).result.ok).toBe(true);
    expect(await prisma.parentFeedback.count({ where: { teacherId: s.teacherId, studentId } })).toBe(0);
    const card = await s.card();
    expect(card.action.pendingAction.actionName).toBe('feedback.draft.create');
    const parameters = card.action.pendingAction.parameters as { recordIds?: unknown; lessonIds?: unknown; trustedContext?: { evidence?: Array<{ id: string }> } };
    expect(parameters.recordIds).toBeUndefined();
    expect(parameters.lessonIds).toBeUndefined();
    expect(parameters.trustedContext?.evidence?.map(item => item.id)).toEqual([created.value.id]);
    expect((await s.confirm.confirm(card.input)).ok).toBe(true);
    expect(await prisma.parentFeedback.count({ where: { teacherId: s.teacherId, studentId } })).toBe(1);
    const draft = await prisma.parentFeedback.findFirstOrThrow({ where: { teacherId: s.teacherId, studentId } });
    expect(draft).toMatchObject({ status: 'draft', sentAtTs: null });
    const snapshot = await prisma.feedbackContextSnapshot.findUniqueOrThrow({ where: { feedbackId: draft.id } });
    expect(await prisma.feedbackEvidence.count({ where: { teacherId: s.teacherId, snapshotId: snapshot.id, recordId: created.value.id } })).toBe(1);
    expect((await s.confirm.confirm(card.input)).ok).toBe(false);
    expect(await prisma.parentFeedback.count({ where: { teacherId: s.teacherId, studentId } })).toBe(1);
    const page = await s.conversations.listConversationTurnsPage({ teacherId: s.teacherId, conversationId: s.conversationId });
    if (!page.ok) throw new Error('turns');
    expect(draft).toMatchObject({ status: 'draft', sentAtTs: null });
    expect(toAgentTurnDtos(page.value.items, (await s.pending.listForConversationToolCalls({ teacherId: s.teacherId,
      conversationId: s.conversationId, toolCallIds: extractToolCallIds(page.value.items) })).value)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'confirmation', actionName: 'feedback.draft.create', status: 'consumed' }),
    ]));
  });
  it.each([
    { label: 'lessonIds', includeRecord: false },
    { label: 'lessonIds and recordIds', includeRecord: true },
  ])('prepares and confirms a feedback draft with $label as trusted evidence', async ({ includeRecord }) => {
    const s = await setup();
    const studentId = s.students[0].id;
    const schedule = await prisma.schedule.create({ data: { teacherId: s.teacherId, studentId, type: 'lesson', title: '合成课',
      scheduledStartTs: new Date('2090-09-23T10:00:00+08:00'), scheduledEndTs: new Date('2090-09-23T11:00:00+08:00') } });
    const lesson = await prisma.lesson.create({ data: { teacherId: s.teacherId, studentId, scheduleId: schedule.id,
      dateTs: schedule.scheduledStartTs, status: 'attended', progress: '合成课程进度' } });
    const lessonRecordId = await createConfirmedShareableRecord({ teacherId: s.teacherId, studentId, summary: '本节完成练习',
      structuredData: { lessonId: lesson.id, scheduleId: schedule.id } });
    const selectedRecordId = await createConfirmedShareableRecord({ teacherId: s.teacherId, studentId, summary: '课堂观察补充' });
    const expectedRecordIds = includeRecord ? [lessonRecordId, selectedRecordId] : [lessonRecordId];
    const selection = { lessonIds: [lesson.id], ...(includeRecord ? { recordIds: [selectedRecordId] } : {}) };

    expect((await s.prepare('feedback.draft.create.prepare', { studentId, title: '指定依据反馈', content: '教师编写的合成反馈。', ...selection })).result.ok).toBe(true);
    expect(await prisma.parentFeedback.count({ where: { teacherId: s.teacherId, studentId } })).toBe(0);
    const card = await s.card();
    expect(card.action.pendingAction.actionName).toBe('feedback.draft.create');
    const parameters = card.action.pendingAction.parameters as {
      lessonIds?: unknown; recordIds?: unknown;
      trustedContext?: { lessonIds?: string[]; evidence?: Array<{ id: string }> };
    };
    expect(parameters.lessonIds).toBeUndefined();
    expect(parameters.recordIds).toBeUndefined();
    expect(parameters.trustedContext?.lessonIds).toEqual([lesson.id]);
    expect(parameters.trustedContext?.evidence?.map(item => item.id).sort()).toEqual(expectedRecordIds.sort());

    expect((await s.confirm.confirm(card.input)).ok).toBe(true);
    expect((await s.confirm.confirm(card.input)).ok).toBe(false);
    expect(await prisma.parentFeedback.count({ where: { teacherId: s.teacherId, studentId } })).toBe(1);
    const draft = await prisma.parentFeedback.findFirstOrThrow({ where: { teacherId: s.teacherId, studentId } });
    expect(draft).toMatchObject({ lessonId: lesson.id, status: 'draft', sentAtTs: null });
    const snapshot = await prisma.feedbackContextSnapshot.findUniqueOrThrow({ where: { feedbackId: draft.id } });
    const evidence = await prisma.feedbackEvidence.findMany({ where: { teacherId: s.teacherId, snapshotId: snapshot.id } });
    expect(evidence.map(item => item.recordId).sort()).toEqual(expectedRecordIds.sort());
  });

  it('prepares a sourced student record, confirms once, and reads the candidate back', async () => {
    const s = await setup();
    const args = { studentId: s.students[0].id, category: 'lesson_observation', summary: '本节能独立完成基础题',
      sourceText: '教师原话：今天基础题可以独立完成。' };
    expect((await s.prepare('students.records.capture.prepare', args)).result.ok).toBe(true);
    expect(await prisma.studentRecord.count({ where: { teacherId: s.teacherId } })).toBe(0);
    const card = await s.card();
    expect(card.action.pendingAction.actionName).toBe('students.records.capture');
    expect((await s.confirm.confirm(card.input)).ok).toBe(true);
    const saved = await prisma.studentRecord.findFirstOrThrow({ where: { teacherId: s.teacherId } });
    expect(saved).toMatchObject({ studentId: s.students[0].id, category: 'lesson_observation', reviewStatus: 'candidate', visibility: 'needs_review' });
    expect(await prisma.studentSourceRecord.count({ where: { teacherId: s.teacherId, studentId: s.students[0].id } })).toBe(1);
    expect((await s.prepare('students.records.capture.prepare', args)).result.ok).toBe(true);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await prisma.studentRecord.count({ where: { teacherId: s.teacherId } })).toBe(1);
  });

  it('keeps a payment proposal inert until confirmation and rejects a stale student version', async () => {
    const s = await setup();
    const args = { studentId: s.students[0].id, amount: 3900, lessonCount: 15, paidAt: '2026-09-30T10:00:00+08:00' };
    expect((await s.prepare('payments.create.prepare', args)).result.ok).toBe(true);
    expect(await prisma.payment.count({ where: { teacherId: s.teacherId } })).toBe(0);
    const stale = await s.card();
    await prisma.student.update({ where: { id: s.students[0].id }, data: { updatedAtTs: new Date('2091-01-01') } });
    expect((await s.confirm.confirm(stale.input)).ok).toBe(false);
    expect(await prisma.payment.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect((await s.prepare('payments.create.prepare', args)).result.ok).toBe(true);
    const fresh = await s.card();
    expect(fresh.input.pendingActionId).not.toBe(stale.input.pendingActionId);
    expect((await s.confirm.confirm(fresh.input)).ok).toBe(true);
    expect(await prisma.payment.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId } })).toBe(1);
  });

  it('edits the same student identity after a one-card confirmation', async () => {
    const s = await setup();
    expect((await s.prepare('students.updateProfile.prepare', { studentId: s.students[0].id,
      changes: { grade: '高二' } })).result.ok).toBe(true);
    const card = await s.card();
    expect(card.action.pendingAction.actionName).toBe('students.updateProfile');
    expect((await s.confirm.confirm(card.input)).ok).toBe(true);
    expect(await prisma.student.findUniqueOrThrow({ where: { id: s.students[0].id } })).toMatchObject({ grade: '高二' });
    expect(await prisma.student.count({ where: { teacherId: s.teacherId } })).toBe(4);
  });

  it('pauses a student and cancels a planned lesson only after separate confirmations', async () => {
    const s = await setup();
    expect((await s.prepare('students.updateStatus.prepare', { studentId: s.students[0].id, status: 'paused' })).result.ok).toBe(true);
    const studentCard = await s.card();
    expect(await prisma.student.findUniqueOrThrow({ where: { id: s.students[0].id } })).toMatchObject({ currentStatus: 'active' });
    expect((await s.confirm.confirm(studentCard.input)).ok).toBe(true);
    expect(await prisma.student.findUniqueOrThrow({ where: { id: s.students[0].id } })).toMatchObject({ currentStatus: 'paused' });
    const schedule = await prisma.schedule.create({ data: { teacherId: s.teacherId, type: 'lesson', title: '合成课',
      scheduledStartTs: new Date('2090-09-23T10:00:00+08:00'), scheduledEndTs: new Date('2090-09-23T12:00:00+08:00') } });
    expect((await s.prepare('scheduling.cancel.prepare', { scheduleId: schedule.id })).result.ok).toBe(true);
    const scheduleCard = await s.card();
    expect(await prisma.schedule.findUniqueOrThrow({ where: { id: schedule.id } })).toMatchObject({ status: 'planned' });
    expect((await s.confirm.confirm(scheduleCard.input)).ok).toBe(true);
    expect(await prisma.schedule.findUniqueOrThrow({ where: { id: schedule.id } })).toMatchObject({ status: 'cancelled' });
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });

  it('prepares weekly group lessons without interrogating for date, location or format, then confirms once', async () => {
    const s = await setup();
    const args = { recurrence: 'weekly', weekdays: [6], start: '16:00', end: '18:00', participants: s.students.map(student => student.id) };
    expect((await s.prepare('scheduling.prepare', args)).result.ok).toBe(true);
    expect(await prisma.recurrenceRule.count({where:{teacherId:s.teacherId}})).toBe(0);
    const { action, input } = await s.card();
    expect(action.pendingAction.afterSummary).toContain('每周六');
    expect(action.pendingAction.afterSummary).toContain('地点：待补充');
    expect(action.pendingAction.afterSummary).toContain('未设置结束日期');
    expect(action.pendingAction.afterSummary).toContain('保存不扣课');
    const result = await s.confirm.confirm(input);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('weekly confirmation failed');
    const rule = await prisma.recurrenceRule.findFirstOrThrow({where:{teacherId:s.teacherId},include:{participants:true}});
    expect(rule).toMatchObject({weekdays:[6],startTime:'16:00',endTime:'18:00',classFormat:'small_group',endDate:null});
    expect(rule.participants).toHaveLength(4);
    expect(result.value.result.references).toContainEqual({type:'RecurrenceRule',id:rule.id});
    expect((await s.confirm.confirm(input)).ok).toBe(false);
    expect((await s.prepare('scheduling.prepare', args)).result.ok).toBe(true);
    expect(await prisma.pendingAction.count({where:{teacherId:s.teacherId}})).toBe(1);
    expect(await prisma.recurrenceRule.count({where:{teacherId:s.teacherId}})).toBe(1);
    expect(await Promise.all([
      prisma.schedule.count({where:{teacherId:s.teacherId}}), prisma.lesson.count({where:{teacherId:s.teacherId}}),
      prisma.lessonLedgerEntry.count({where:{teacherId:s.teacherId}}), prisma.payment.count({where:{teacherId:s.teacherId}}),
    ])).toEqual([0,0,0,0]);
    const scheduling = createSchedulingWebService({getClient:async()=>prisma,cipher,completionFactory:()=>({completeSchedule:async()=>{throw new Error('must not complete');}})});
    const state = await scheduling.state(s.teacherId);
    expect(state.ok && state.value.recurrenceRules).toEqual([expect.objectContaining({id:rule.id,weekdays:[6],location:'待补充',format:'小班'})]);
  });

  it('rechecks weekly conflicts and preserves the pending card without any ledger write', async () => {
    const s = await setup();
    const args = {day:'2090-09-23',recurrence:'weekly',weekdays:[6],start:'16:00',end:'18:00',participants:s.students.map(student=>student.id)};
    expect((await s.prepare('scheduling.prepare',args)).result.ok).toBe(true);
    const card = await s.card();
    const scheduling = createSchedulingWebService({getClient:async()=>prisma,cipher,completionFactory:()=>({completeSchedule:async()=>{throw new Error('must not complete');}})});
    expect((await scheduling.createRule(s.teacherId,{startDate:args.day,weekdays:[6],start:'17:00',end:'19:00',participants:args.participants,format:'小班',location:'合成教室',clientRequestId:randomUUID()})).ok).toBe(true);
    expect((await s.confirm.confirm(card.input)).ok).toBe(false);
    expect(await prisma.pendingAction.findUnique({where:{id:card.input.pendingActionId}})).toMatchObject({status:'pending'});
    expect(await prisma.recurrenceRule.count({where:{teacherId:s.teacherId}})).toBe(1);
    expect(await prisma.lessonLedgerEntry.count({where:{teacherId:s.teacherId}})).toBe(0);
  });

  it('prepares a persisted card without writing, then saves once without deducting lessons', async () => {
    const s = await setup(); expect((await s.prepare()).result.ok).toBe(true);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(0);
    const { input } = await s.card();
    expect((await s.confirm.confirm(input)).ok).toBe(true);
    expect((await s.confirm.confirm(input)).ok).toBe(false);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await prisma.lesson.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.changeLog.count({ where: { teacherId: s.teacherId, source: 'agent-confirmed' } })).toBe(1);
    // Repeating the candidate in a later chat turn reuses its durable proposal.
    expect((await s.prepare()).result.ok).toBe(true);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(1);
    const repeated = await s.conversations.listConversationTurnsPage({ teacherId: s.teacherId, conversationId: s.conversationId });
    if (!repeated.ok) throw new Error('turns');
    const pending = await s.pending.listForConversationToolCalls({ teacherId: s.teacherId, conversationId: s.conversationId,
      toolCallIds: extractToolCallIds(repeated.value.items) });
    if (!pending.ok) throw new Error('actions');
    const cards = toAgentTurnDtos(repeated.value.items, pending.value).filter(turn => turn.kind === 'confirmation');
    expect(cards).toHaveLength(2);
    expect(new Set(cards.map(card => card.id)).size).toBe(2);
    expect(cards.every(card => card.kind === 'confirmation' && card.status === 'consumed')).toBe(true);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(1);
  });

  it('preserves an explicitly requested small group with one child through confirmation, without charging', async () => {
    const s = await setup();
    expect((await s.prepare('scheduling.prepare', { day: '2090-09-23', start: '10:00', end: '12:00',
      participants: [s.students[0].id], format: '小班', recurrence: 'once' })).result.ok).toBe(true);
    const { input } = await s.card();
    expect((await s.confirm.confirm(input)).ok).toBe(true);
    expect(await prisma.schedule.findFirst({ where: { teacherId: s.teacherId } })).toMatchObject({ classFormat: 'small_group' });
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });

  it('prepares and confirms a memo with no invented reminder time', async () => {
    const s = await setup();
    expect((await s.prepare('memos.prepare', { title: '联系家长', content: '周一下午联系合成甲的家长，具体时间待定' })).result.ok).toBe(true);
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(0);
    const { input } = await s.card(); expect((await s.confirm.confirm(input)).ok).toBe(true);
    expect(await prisma.memo.findFirst({ where: { teacherId: s.teacherId } })).toMatchObject({ dueAtTs: null });
    expect((await s.confirm.confirm(input)).ok).toBe(false);
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(1);
  });

  it('completes a memo through a separate confirmation and rejects a stale version', async () => {
    const s = await setup();
    const memo = await prisma.memo.create({ data: { teacherId: s.teacherId, title: '合成待办', content: '联系家长' } });
    expect((await s.prepare('memos.updateStatus.prepare', { memoId: memo.id, status: 'done' })).result.ok).toBe(true);
    const stale = await s.card();
    expect(await prisma.memo.findUniqueOrThrow({ where: { id: memo.id } })).toMatchObject({ status: 'active' });
    await prisma.memo.update({ where: { id: memo.id }, data: { updatedAtTs: new Date('2091-01-01') } });
    expect((await s.confirm.confirm(stale.input)).ok).toBe(false);
    expect(await prisma.memo.findUniqueOrThrow({ where: { id: memo.id } })).toMatchObject({ status: 'active' });
    expect((await s.prepare('memos.updateStatus.prepare', { memoId: memo.id, status: 'done' })).result.ok).toBe(true);
    const fresh = await s.card();
    expect(fresh.input.pendingActionId).not.toBe(stale.input.pendingActionId);
    expect((await s.confirm.confirm(fresh.input)).ok).toBe(true);
    expect(await prisma.memo.findUniqueOrThrow({ where: { id: memo.id } })).toMatchObject({ status: 'done' });
  });

  it('rejects empty group membership, ambiguous recurrence and foreign students', async () => {
    const s = await setup(); const fields = { day: '2090-09-23', start: '10:00', end: '12:00', location: '教室', recurrence: 'once' };
    expect((await s.prepare('scheduling.prepare', { ...fields, participants: [], format: '小班' })).result.ok).toBe(false);
    expect((await s.prepare('scheduling.prepare', { ...fields, participants: [s.students[0].id], format: '一对一', recurrence: 'monthly' })).result.ok).toBe(false);
    const other = await setup();
    expect((await s.prepare('scheduling.prepare', { ...fields, participants: [other.students[0].id], format: '一对一' })).result.ok).toBe(false);
    expect((await s.prepare('scheduling.prepare', { ...fields, recurrence: 'weekly', weekdays: [6], participants: [s.students[0].id, other.students[0].id] })).result.ok).toBe(false);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.recurrenceRule.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });

  it('rejects token, identity, cancelled and expired actions with no business writes', async () => {
    const s = await setup(); await s.prepare(); const { input } = await s.card();
    expect((await s.confirm.confirm({ ...input, actionToken: 'bad-token' })).ok).toBe(false);
    expect((await s.confirm.confirm({ ...input, teacherId: 'other-teacher' })).ok).toBe(false);
    await createCancelPendingActionUseCase({ transaction: s.transaction }).cancel(input);
    expect((await s.confirm.confirm(input)).ok).toBe(false);
    const e = await setup(); await e.prepare(); const ec = await e.card();
    await prisma.pendingAction.update({ where: { id: ec.input.pendingActionId }, data: { expiresAtTs: new Date('2000-01-01') } });
    expect((await e.confirm.confirm(ec.input)).ok).toBe(false);
    expect(await prisma.schedule.count({ where: { teacherId: { in: [s.teacherId, e.teacherId] } } })).toBe(0);
  });

  it('rechecks student versions and schedule conflicts at confirmation', async () => {
    const s = await setup(); await s.prepare(); const { input } = await s.card();
    await prisma.student.update({ where: { id: s.students[0].id }, data: { updatedAtTs: new Date('2090-01-01') } });
    expect((await s.confirm.confirm(input)).ok).toBe(false);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(0);
    const c = await setup(); await c.prepare(); const cc = await c.card();
    await prisma.schedule.create({ data: { teacherId: c.teacherId, type: 'lesson', title: '冲突课程',
      scheduledStartTs: new Date('2090-09-23T10:00:00+08:00'), scheduledEndTs: new Date('2090-09-23T12:00:00+08:00') } });
    expect((await c.confirm.confirm(cc.input)).ok).toBe(false);
    expect(await prisma.schedule.count({ where: { teacherId: c.teacherId } })).toBe(1);
    expect((await c.pending.getPendingAction(cc.input)).ok).toBe(true);
    expect(await prisma.pendingAction.findUnique({ where: { id: cc.input.pendingActionId } })).toMatchObject({ status: 'pending' });
  });

  it('allows a fresh proposal after cancellation, expiry, or a student version change', async () => {
    for (const state of ['cancelled', 'expired', 'changed'] as const) {
      const s = await setup(); await s.prepare(); const old = await s.card();
      if (state === 'changed') await prisma.student.update({ where: { id: s.students[0].id }, data: { updatedAtTs: new Date('2091-01-01') } });
      else await prisma.pendingAction.update({ where: { id: old.input.pendingActionId }, data: state === 'expired'
        ? { expiresAtTs: new Date('2000-01-01') } : { status: 'cancelled' } });
      expect((await s.confirm.confirm(old.input)).ok).toBe(false);
      expect((await s.prepare()).result.ok).toBe(true);
      const fresh = await s.card(); expect(fresh.input.pendingActionId).not.toBe(old.input.pendingActionId);
      expect((await s.confirm.confirm(fresh.input)).ok).toBe(true);
      expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(1);
    }
  });

  it('keeps student creation pending until a teacher confirms it, then projects the saved record', async () => {
    const s = await setup();
    expect((await s.prepare('students.create.prepare', { name: '合成新生', grade: '初二' })).result.ok).toBe(true);
    expect(await prisma.student.count({ where: { teacherId: s.teacherId, name: '合成新生' } })).toBe(0);
    const card = await s.card();
    expect(card.action.pendingAction.actionName).toBe('students.create');
    expect((await s.confirm.confirm(card.input)).ok).toBe(true);
    expect((await s.prepare('students.create.prepare', { name: '合成新生', grade: '初二' })).result.ok).toBe(true);
    expect(await prisma.student.count({ where: { teacherId: s.teacherId, name: '合成新生' } })).toBe(1);
    const page = await s.conversations.listConversationTurnsPage({ teacherId: s.teacherId, conversationId: s.conversationId });
    if (!page.ok) throw new Error('turns');
    const student = await prisma.student.findFirstOrThrow({ where: { teacherId: s.teacherId, name: '合成新生' } });
    expect(toAgentTurnDtos(page.value.items)).toEqual(expect.arrayContaining([expect.objectContaining({
      kind: 'tool', toolName: 'students.create', status: 'success', resultSummary: '学生 合成新生 已保存',
      references: [{ type: 'Student', id: student.id, label: '查看学生 合成新生', route: `students/${student.id}` }],
    })]));
  });

  it('does not register a direct student write on the DSH registry', async () => {
    const s = await setup();
    const registry = createTeachingRegistry(async () => prisma);
    expect(registry.list().map(tool => tool.name)).not.toContain('students.create');
    expect(await prisma.student.count({ where: { teacherId: s.teacherId, name: '合成并发学生', grade: '初一' } })).toBe(0);
  });

  it('does not admit model-supplied identity or malformed dates', () => {
    expect(parseCreateCandidate('memos.create', { title: '合成', content: '合成', teacherId: 'other' }).ok).toBe(false);
    expect(parseCreateCandidate('scheduling.create', { day: '2090-02-30' }).ok).toBe(false);
    expect(parseCreateCandidate('memos.create', { title: '合成', content: '合成', dueAt: '2090-02-30T10:00:00+08:00' }).ok).toBe(false);
  });
});
