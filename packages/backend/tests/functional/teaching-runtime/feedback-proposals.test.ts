import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { encryptFieldValue } from '../../../src/shared/field-encryption/index.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';
import { extractToolCallIds, toAgentTurnDtos } from '../../../src/app/routes/conversation-response.js';
import { createTeachingRegistry } from '../../../src/app/teaching-runtime/create-teaching-registry.js';
import { createStudentRecordsService } from '../../../src/features/student-records/index.js';

import { cipher, signer, setupProposal } from './teaching-proposal-fixture.js';

let database: IsolatedPostgres;
let prisma: PrismaClient;
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });
const setup = () => setupProposal(prisma);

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

async function feedbackProposalSideEffectCounts(input: {
  teacherId: string;
  studentId: string;
  conversationId: string;
  pendingActionId: string;
}) {
  const [drafts, snapshots, evidence, receipts] = await Promise.all([
    prisma.parentFeedback.count({ where: { teacherId: input.teacherId, studentId: input.studentId } }),
    prisma.feedbackContextSnapshot.count({ where: { teacherId: input.teacherId } }),
    prisma.feedbackEvidence.count({ where: { teacherId: input.teacherId } }),
    prisma.conversationTurn.count({ where: { conversationId: input.conversationId,
      eventKey: `pending-action-result:${input.pendingActionId}`, eventKind: 'pending_action_confirmation_result' } }),
  ]);
  return { drafts, snapshots, evidence, receipts };
}

async function expectNoFeedbackProposalWrites(input: {
  teacherId: string;
  studentId: string;
  conversationId: string;
  pendingActionId?: string;
}) {
  expect(await feedbackProposalSideEffectCounts({ ...input, pendingActionId: input.pendingActionId ?? 'no-action' }))
    .toEqual({ drafts: 0, snapshots: 0, evidence: 0, receipts: 0 });
  expect(await prisma.changeLog.count({ where: { teacherId: input.teacherId, targetType: 'ParentFeedback' } })).toBe(0);
}

describe('Feedback proposal to teacher confirmation', () => {
  it('rejects an oversized feedback snapshot before creating a confirmation card', async () => {
    const s = await setup();
    const studentId = s.students[0].id;
    const recordId = await createConfirmedShareableRecord({ teacherId: s.teacherId, studentId, summary: '范围内依据' });
    const prepared = await s.prepare('feedback.draft.create.prepare', { studentId, title: '过长正文',
      content: '文'.repeat(65_537), recordIds: [recordId] });
    expect(prepared.result).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR', field: 'parameters',
      message: '反馈正文与依据内容过长，请缩小依据范围或分次整理' } });
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(0);
    await expectNoFeedbackProposalWrites({ teacherId: s.teacherId, studentId, conversationId: s.conversationId });
  });

  it.each([100, 101])('checks the %i item evidence union before creating a feedback card', async count => {
    const s = await setup();
    const studentId = s.students[0].id;
    const schedule = await prisma.schedule.create({ data: { teacherId: s.teacherId, studentId, type: 'lesson', title: '',
      scheduledStartTs: new Date('2026-09-25T10:00:00+08:00'), scheduledEndTs: new Date('2026-09-25T11:00:00+08:00') } });
    const lesson = await prisma.lesson.create({ data: { teacherId: s.teacherId, studentId, scheduleId: schedule.id,
      dateTs: schedule.scheduledStartTs, status: 'attended' } });
    const ids: string[] = [];
    for (let i = 0; i < count; i += 1) {
      ids.push(await createConfirmedShareableRecord({ teacherId: s.teacherId, studentId,
        summary: `范围边界依据 ${i}`, ...(i < 60 && { structuredData: { lessonId: lesson.id } }) }));
    }
    // Ten records are selected by both selectors; only the deduplicated union counts.
    const prepared = await s.prepare('feedback.draft.create.prepare', { studentId, title: '范围边界反馈',
      content: '合成反馈正文', lessonIds: [lesson.id], recordIds: ids.slice(50) });
    if (count > 100) {
      expect(prepared.result).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR', field: 'evidence' } });
      expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(0);
      await expectNoFeedbackProposalWrites({ teacherId: s.teacherId, studentId, conversationId: s.conversationId });
    } else {
      expect(prepared.result.ok).toBe(true);
      const card = await s.card();
      expect(JSON.stringify(card.preparedActions[0]!.parameters).length).toBeGreaterThan(16_384);
      expect((await s.confirm.confirm(card.input)).ok).toBe(true);
      expect(await prisma.feedbackEvidence.count({ where: { teacherId: s.teacherId } })).toBe(100);
    }
  }, 20_000);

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
    expect(card.action.pendingAction.actionName).toBe('assistant.batch');
    expect(card.preparedActions).toHaveLength(2);
    expect(card.preparedActions[0]!.actionName).toBe('feedback.draft.create');
    const parameters = card.preparedActions[0]!.parameters as { recordIds?: unknown; lessonIds?: unknown; trustedContext?: { evidence?: Array<{ id: string }> } };
    expect(parameters.recordIds).toBeUndefined();
    expect(parameters.lessonIds).toBeUndefined();
    expect(parameters.trustedContext?.evidence?.map(item => item.id)).toEqual([created.value.id]);
    const confirmation = await s.confirm.confirm(card.input);
    expect(confirmation.ok).toBe(true);
    expect(await prisma.parentFeedback.count({ where: { teacherId: s.teacherId, studentId } })).toBe(1);
    const draft = await prisma.parentFeedback.findFirstOrThrow({ where: { teacherId: s.teacherId, studentId } });
    expect(draft).toMatchObject({ status: 'draft', sentAtTs: null });
    const snapshot = await prisma.feedbackContextSnapshot.findUniqueOrThrow({ where: { feedbackId: draft.id } });
    expect(await prisma.feedbackEvidence.count({ where: { teacherId: s.teacherId, snapshotId: snapshot.id, recordId: created.value.id } })).toBe(1);
    const countsBeforeReplay = await feedbackProposalSideEffectCounts({ teacherId: s.teacherId, studentId,
      conversationId: s.conversationId, pendingActionId: card.input.pendingActionId });
    expect(countsBeforeReplay).toEqual({ drafts: 1, snapshots: 1, evidence: 1, receipts: 1 });
    const replay = await s.confirm.confirm(card.input);
    expect(replay).toEqual(confirmation);
    expect(await feedbackProposalSideEffectCounts({ teacherId: s.teacherId, studentId,
      conversationId: s.conversationId, pendingActionId: card.input.pendingActionId })).toEqual(countsBeforeReplay);
    const page = await s.conversations.listConversationTurnsPage({ teacherId: s.teacherId, conversationId: s.conversationId });
    if (!page.ok) throw new Error('turns');
    const actions = await s.pending.listForConversationToolCalls({ teacherId: s.teacherId,
      conversationId: s.conversationId, toolCallIds: extractToolCallIds(page.value.items) });
    if (!actions.ok) throw new Error('pending actions');
    expect(draft).toMatchObject({ status: 'draft', sentAtTs: null });
    expect(toAgentTurnDtos(page.value.items, actions.value)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'confirmation', actionName: 'assistant.batch', status: 'consumed' }),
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
    expect(card.action.pendingAction.actionName).toBe('assistant.batch');
    expect(card.preparedActions).toHaveLength(2);
    expect(card.preparedActions[0]!.actionName).toBe('feedback.draft.create');
    const parameters = card.preparedActions[0]!.parameters as {
      lessonIds?: unknown; recordIds?: unknown;
      trustedContext?: { lessonIds?: string[]; evidence?: Array<{ id: string }> };
    };
    expect(parameters.lessonIds).toBeUndefined();
    expect(parameters.recordIds).toBeUndefined();
    expect(parameters.trustedContext?.lessonIds).toEqual([lesson.id]);
    expect(parameters.trustedContext?.evidence?.map(item => item.id).sort()).toEqual(expectedRecordIds.sort());

    const confirmation = await s.confirm.confirm(card.input);
    expect(confirmation.ok).toBe(true);
    const countsBeforeReplay = await feedbackProposalSideEffectCounts({ teacherId: s.teacherId, studentId,
      conversationId: s.conversationId, pendingActionId: card.input.pendingActionId });
    expect(countsBeforeReplay).toEqual({ drafts: 1, snapshots: 1, evidence: expectedRecordIds.length, receipts: 1 });
    const replay = await s.confirm.confirm(card.input);
    expect(replay).toEqual(confirmation);
    expect(await feedbackProposalSideEffectCounts({ teacherId: s.teacherId, studentId,
      conversationId: s.conversationId, pendingActionId: card.input.pendingActionId })).toEqual(countsBeforeReplay);
    const draft = await prisma.parentFeedback.findFirstOrThrow({ where: { teacherId: s.teacherId, studentId } });
    expect(draft).toMatchObject({ lessonId: lesson.id, status: 'draft', sentAtTs: null });
    const snapshot = await prisma.feedbackContextSnapshot.findUniqueOrThrow({ where: { feedbackId: draft.id } });
    const evidence = await prisma.feedbackEvidence.findMany({ where: { teacherId: s.teacherId, snapshotId: snapshot.id } });
    expect(evidence.map(item => item.recordId).sort()).toEqual(expectedRecordIds.sort());
  });

  it('rejects foreign, unconfirmed, and internal-only records before creating a confirmation card', async () => {
    const s = await setup();
    const otherTeacher = await setup();
    const studentId = s.students[0].id;
    const foreignRecordId = await createConfirmedShareableRecord({ teacherId: otherTeacher.teacherId,
      studentId: otherTeacher.students[0].id, summary: '另一教师的合成记录' });
    const records = createStudentRecordsService({ getClient: async () => prisma, cipher });
    const unconfirmed = await records.createRecord({ teacherId: s.teacherId, studentId,
      category: 'lesson_observation', summary: '尚未确认的合成记录', visibility: 'needs_review' });
    expect(unconfirmed.ok).toBe(true);
    if (!unconfirmed.ok) return;
    const internal = await records.createRecord({ teacherId: s.teacherId, studentId,
      category: 'lesson_observation', summary: '仅内部可见的合成记录', visibility: 'needs_review' });
    expect(internal.ok).toBe(true);
    if (!internal.ok) return;
    const reviewedInternal = await records.reviewRecord({ teacherId: s.teacherId, studentId,
      recordId: internal.value.id, reviewStatus: 'confirmed', visibility: 'internal_only' });
    expect(reviewedInternal.ok).toBe(true);

    for (const [label, recordId] of [
      ['foreign', foreignRecordId],
      ['unconfirmed', unconfirmed.value.id],
      ['internal-only', internal.value.id],
    ] as const) {
      const prepared = await s.prepare('feedback.draft.create.prepare', { studentId, title: `${label}依据`,
        content: '依据拒绝回归使用的合成反馈。', recordIds: [recordId] });
      expect(prepared.result.ok).toBe(false);
      expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(0);
      await expectNoFeedbackProposalWrites({ teacherId: s.teacherId, studentId, conversationId: s.conversationId });
    }
  });

  it('rolls back confirmation when selected evidence changes after the card is prepared', async () => {
    const s = await setup();
    const studentId = s.students[0].id;
    const recordId = await createConfirmedShareableRecord({ teacherId: s.teacherId, studentId,
      summary: '确认卡生成时的合成依据' });
    expect((await s.prepare('feedback.draft.create.prepare', { studentId, title: '依据失效反馈',
      content: '合成反馈正文。', recordIds: [recordId] })).result.ok).toBe(true);
    const card = await s.card();

    await prisma.studentRecord.update({ where: { id: recordId }, data: { summary: encryptFieldValue(cipher, '确认卡之后变化的合成依据') } });

    const result = await s.confirm.confirm(card.input);
    expect(result.ok).toBe(false);
    expect((await prisma.pendingAction.findUniqueOrThrow({ where: { id: card.input.pendingActionId } })).status).toBe('pending');
    await expectNoFeedbackProposalWrites({ teacherId: s.teacherId, studentId, conversationId: s.conversationId,
      pendingActionId: card.input.pendingActionId });
  });

  it.each(['evidence-save', 'receipt-save'] as const)('rolls back the complete confirmation transaction when %s fails', async failurePoint => {
    const s = await setup();
    const studentId = s.students[0].id;
    const recordId = await createConfirmedShareableRecord({ teacherId: s.teacherId, studentId,
      summary: '保存失败回滚测试的合成依据' });
    expect((await s.prepare('feedback.draft.create.prepare', { studentId, title: '回滚反馈',
      content: '合成反馈正文。', recordIds: [recordId] })).result.ok).toBe(true);
    const card = await s.card();

    let confirm = s.confirm;
    if (failurePoint === 'evidence-save') {
      const executed: string[] = [];
      const faultingPrisma = prisma.$extends({ query: { feedbackEvidence: {
        async createMany({ args, query }) {
          executed.push('feedbackEvidence.createMany');
          const data = Array.isArray(args.data) ? args.data : [args.data];
          if (data.length > 0) throw new Error('synthetic evidence save failure');
          return query(args);
        },
      } } }) as unknown as PrismaClient;
      confirm = createConfirmPendingActionUseCase({ actionTokenSigner: signer,
        transaction: createConfirmationTransactionPort({ rawPrisma: faultingPrisma, cipher }) });
      const result = await confirm.confirm(card.input);
      expect(result.ok).toBe(false);
      expect(executed).toContain('feedbackEvidence.createMany');
    } else {
      await prisma.conversationTurn.create({ data: { conversationId: s.conversationId, teacherId: s.teacherId, role: 'tool',
        content: 'synthetic unique-key blocker', eventKey: `pending-action-result:${card.input.pendingActionId}`,
        eventKind: 'synthetic_non_receipt' } });
      const result = await confirm.confirm(card.input);
      expect(result.ok).toBe(false);
    }

    expect((await prisma.pendingAction.findUniqueOrThrow({ where: { id: card.input.pendingActionId } })).status).toBe('pending');
    await expectNoFeedbackProposalWrites({ teacherId: s.teacherId, studentId, conversationId: s.conversationId,
      pendingActionId: card.input.pendingActionId });
  });

});
