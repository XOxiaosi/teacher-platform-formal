import { describe, expect, it } from 'vitest';
import { createFeedbackV2Service } from '../../../src/features/feedback/feedback-v2-service.js';
import { createFeedbackService } from '../../../src/features/feedback/feedback-service.js';
import { createFeedbackLifecycle } from '../../../src/app/use-cases/feedback-lifecycle.js';
import { createFeedbackDraftTaskService } from '../../../src/features/feedback/feedback-draft-task-service.js';
import { createToolRegistry } from '../../../src/shared/tool-registry/tool-registry.js';
import { registerFeedbackV2Tools } from '../../../src/app/teaching-runtime/feedback-v2-tools.js';
import { createStudentRecordsService } from '../../../src/features/student-records/student-record-service.js';
import { createAssembleParentFeedbackContextUseCase } from '../../../src/app/use-cases/assemble-parent-feedback-context/assemble-parent-feedback-context-use-case.js';
import { cipher, createStudentFixture, prisma, seedAuthoritativeEvidence, TEACHER_A, TEACHER_B } from './feedback-service.fixtures.js';

const factContext = () => createAssembleParentFeedbackContextUseCase({ prisma, cipher });
function v2() { return createFeedbackV2Service({ getClient: async () => prisma, cipher, context: factContext() }); }
async function seeded() {
  const student = await createStudentFixture(TEACHER_A, '反馈2.0合成学生');
  await seedAuthoritativeEvidence(student.id, TEACHER_A, [
    { id: 'v2-old', type: 'record', category: 'lesson_observation', occurredAt: '2026-10-16T08:00:00Z', summary: '前天没有带作业' },
    { id: 'v2-current', type: 'record', category: 'lesson_observation', occurredAt: '2026-10-17T08:00:00Z', summary: '今天主动检查两道计算题' },
  ]);
  await prisma.studentRecord.create({ data: { id: 'v2-private', teacherId: TEACHER_A, studentId: student.id, category: 'general_note',
    summary: cipher.encrypt('内部备注不能写给家长'), occurredAtTs: new Date('2026-10-17T08:00:00Z'), reviewStatus: 'confirmed', visibility: 'internal_only' } });
  return student;
}
async function saved(studentId: string, requestId = 'v2-new') {
  const context = await v2().context(TEACHER_A, studentId, { recordIds: ['v2-current'] });
  if (!context.ok) throw new Error('prepare failed');
  const result = await v2().saveDraft({ teacherId: TEACHER_A, studentId, clientRequestId: requestId, recordIds: ['v2-current'],
    title: '检查习惯', content: '今天主动检查了两道计算题，检查意识在增强，建议下次继续保留验算步骤。',
    evidenceVersions: context.value.evidence.map(item => ({ id: item.id, type: item.type, sourceVersion: item.sourceVersion! })) });
  expect(result.ok).toBe(true); if (!result.ok || !result.value.feedback) throw new Error('save failed');
  return result.value.feedback;
}

describe('parent feedback 2.0 automatic durable drafts', () => {
  it('requires an explicitly selected lesson or record instead of guessing the latest', async () => {
    const student = await seeded();
    expect(await v2().context(TEACHER_A, student.id)).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    expect(await v2().context(TEACHER_A, student.id, { recordIds: ['v2-old'] })).toMatchObject({ ok: true, value: { evidence: [{ id: 'v2-old' }] } });
  });

  it('prepares and saves stage feedback using only shareable records inside the Beijing dates', async () => {
    const student = await seeded();
    await seedAuthoritativeEvidence(student.id, TEACHER_A, [
      { id: 'v2-phase-start', type: 'record', category: 'lesson_observation', occurredAt: '2026-10-16T16:00:00Z', summary: '北京当天零点的课堂记录' },
      { id: 'v2-phase-end', type: 'record', category: 'lesson_observation', occurredAt: '2026-10-17T16:00:00Z', summary: '下一天的课堂记录' },
    ]);
    const period = { from: '2026-10-17', to: '2026-10-17' };
    const prepared = await v2().context(TEACHER_A, student.id, { period });
    if (!prepared.ok) throw new Error(prepared.error.message);
    expect(prepared.value.evidence.map(item => item.id)).toEqual(['v2-current', 'v2-phase-start']);
    expect(prepared.value.methodology).toContain('阶段反馈');
    const command = { teacherId: TEACHER_A, studentId: student.id, clientRequestId: 'v2-period-feedback', period,
      title: '阶段反馈', content: '这一阶段能主动检查计算题。',
      evidenceVersions: prepared.value.evidence.map(item => ({ id: item.id, type: item.type, sourceVersion: item.sourceVersion! })) };
    const result = await v2().saveDraft(command);
    expect(result).toMatchObject({ ok: true, value: { saved: true, feedback: { status: 'draft', sentAt: null, lessonId: null } } });
    expect(await v2().saveDraft(command)).toMatchObject(result);
    expect(await v2().saveDraft({ ...command, period: { ...period, to: '2026-10-18' } })).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
  });

  it('scrubs saved revision material on evidence deletion while preserving its final saved result linkage', async () => {
    const student = await seeded(); const initial = await saved(student.id);
    const revised = await v2().reviseDraft({ teacherId: TEACHER_A, feedbackId: initial.id, clientRequestId: 'v2-revision-delete-source',
      expectedUpdatedAt: initial.updatedAt.toISOString(), title: initial.title, content: '今天主动检查了两道计算题。' });
    expect(revised.ok).toBe(true);
    const task = await prisma.feedbackDraftTask.findFirstOrThrow({ where: { teacherId: TEACHER_A, resultFeedbackId: initial.id, savedFeedbackId: null } });
    const record = await prisma.studentRecord.findUniqueOrThrow({ where: { id: 'v2-current' } });
    const records = createStudentRecordsService({ getClient: async () => prisma, cipher, deletionCallbacks: {
      redactCommunicationCreateReceipts: async () => undefined,
      redactCaptureSources: async () => ({ eventIds: [], candidateIds: [] }),
    } });
    expect(await records.deleteRecord({ teacherId: TEACHER_A, studentId: student.id, recordId: record.id,
      expectedUpdatedAt: record.updatedAtTs.toISOString(), idempotencyKey: 'v2-revision-evidence-deletion' })).toMatchObject({ ok: true });
    const scrubbed = await prisma.feedbackDraftTask.findUniqueOrThrow({ where: { id: task.id } });
    expect(scrubbed).toMatchObject({ status: 'saved', savedFeedbackId: null, resultFeedbackId: initial.id,
      errorCiphertext: null, draftCiphertext: null, generationCiphertext: null, retryable: false });
    expect(await prisma.parentFeedback.findUnique({ where: { id: initial.id } })).toMatchObject({ id: initial.id, deletedAtTs: null });
  });
  it('loads latest teaching facts and separate history/methodology, excludes internal and foreign data', async () => {
    const student = await seeded();
    await prisma.parentFeedback.create({ data: { teacherId: TEACHER_A, studentId: student.id, title: cipher.encrypt('历史'), content: cipher.encrypt('曾经拿过满分') } });
    const context = await v2().context(TEACHER_A, student.id, { recordIds: ['v2-current'] });
    expect(context.ok).toBe(true); if (!context.ok) return;
    expect(context.value.evidence.map(item => item.id)).toEqual(['v2-current']);
    expect(context.value.history[0].content).toBe('曾经拿过满分');
    expect(context.value.historyUse).toContain('不能当作本次课堂事实');
    expect(context.value.methodology).toContain('未确定的后续措施');
    expect(JSON.stringify(context.value.evidence)).not.toContain('满分');
    expect(JSON.stringify(context.value)).not.toContain('内部备注不能写给家长');
    expect(context.value.evidence.map(item => item.id)).not.toContain('v2-private');
    expect(await v2().context(TEACHER_B, student.id)).toMatchObject({ ok: false });
  });

  it('saves once without review or send, same-draft revisions preserve encrypted version history', async () => {
    const student = await seeded(); const initial = await saved(student.id);
    const repeated = await v2().saveDraft({ teacherId: TEACHER_A, studentId: student.id, clientRequestId: 'v2-new', recordIds: ['v2-current'], title: initial.title, content: initial.content });
    expect(repeated).toMatchObject({ ok: true, value: { saved: true, feedback: { id: initial.id, status: 'draft', sentAt: null } } });
    const input = { teacherId: TEACHER_A, feedbackId: initial.id, clientRequestId: 'v2-short', expectedUpdatedAt: initial.updatedAt.toISOString(),
      title: initial.title, content: '今天主动检查了两道计算题，建议继续保留验算步骤。' };
    const revision = await v2().reviseDraft(input);
    expect(revision).toMatchObject({ ok: true, value: { saved: true, feedback: { id: initial.id, content: input.content } } });
    expect(await v2().reviseDraft(input)).toMatchObject({ ok: true, value: { saved: true, feedback: { id: initial.id } } });
    expect(await prisma.parentFeedback.count({ where: { teacherId: TEACHER_A } })).toBe(1);
    const history = await createFeedbackLifecycle({ getClient: async () => prisma, cipher }).history(TEACHER_A, initial.id);
    expect(history.ok).toBe(true); if (!history.ok) return;
    expect(history.value.items.some(item => item.before?.content === initial.content && item.after?.content === input.content)).toBe(true);
    expect((await prisma.parentFeedback.findUniqueOrThrow({ where: { id: initial.id } })).content).toMatch(/^enc:v1:/);
    expect((await prisma.feedbackDraftTask.findMany({ where: { teacherId: TEACHER_A } })).every(task => task.requestCiphertext.startsWith('enc:v1:'))).toBe(true);
  });

  it.each(['reviewed', 'sent'] as const)('keeps the %s original and its sending fact while creating a fresh unreviewed draft', async status => {
    const student = await seeded(); const original = await saved(student.id);
    const sentAt = status === 'sent' ? new Date('2026-10-17T10:00:00Z') : null;
    const before = await prisma.parentFeedback.update({ where: { id: original.id }, data: { status, sentAtTs: sentAt } });
    const changed = await v2().reviseDraft({ teacherId: TEACHER_A, feedbackId: original.id, clientRequestId: `v2-${status}`,
      expectedUpdatedAt: before.updatedAtTs.toISOString(), title: original.title, content: '今天主动检查两道计算题，建议继续验算。' });
    expect(changed.ok).toBe(true); if (!changed.ok || !changed.value.feedback) return;
    expect(changed.value.feedback.id).not.toBe(original.id);
    expect(changed.value.feedback).toMatchObject({ status: 'draft', sentAt: null });
    expect(await prisma.parentFeedback.findUniqueOrThrow({ where: { id: original.id } })).toMatchObject({ status, sentAtTs: sentAt, content: before.content, updatedAtTs: before.updatedAtTs });
    const originalSnapshot = await prisma.feedbackContextSnapshot.findUniqueOrThrow({ where: { feedbackId: original.id }, include: { evidence: true } });
    const nextSnapshot = await prisma.feedbackContextSnapshot.findUniqueOrThrow({ where: { feedbackId: changed.value.feedback.id }, include: { evidence: true } });
    expect(nextSnapshot.evidence.map(item => item.recordId)).toEqual(originalSnapshot.evidence.map(item => item.recordId));
  });

  it('rejects tenant access and stale revisions, retains recoverable text without overwriting another edit', async () => {
    const student = await seeded(); const initial = await saved(student.id);
    expect(await v2().reviseDraft({ teacherId: TEACHER_B, feedbackId: initial.id, clientRequestId: 'v2-foreign', expectedUpdatedAt: initial.updatedAt.toISOString(), title: initial.title, content: '跨账号' }))
      .toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    await prisma.parentFeedback.update({ where: { id: initial.id }, data: { content: cipher.encrypt('另一个页面的更新'), updatedAtTs: new Date(initial.updatedAt.getTime() + 1000) } });
    const result = await v2().reviseDraft({ teacherId: TEACHER_A, feedbackId: initial.id, clientRequestId: 'v2-stale', expectedUpdatedAt: initial.updatedAt.toISOString(), title: initial.title, content: '不应覆盖的正文' });
    expect(result).toMatchObject({ ok: true, value: { saved: false, recoverableDraft: { content: '不应覆盖的正文' }, error: { code: 'AUTOSAVE_FAILED' } } });
    expect(cipher.decrypt((await prisma.parentFeedback.findUniqueOrThrow({ where: { id: initial.id } })).content)).toBe('另一个页面的更新');
  });

  it('removes drafts durably and exact save retries never recreate or expose a deleted draft', async () => {
    const student = await seeded(); const initial = await saved(student.id, 'v2-delete-source');
    const command = { clientRequestId: 'v2-delete-command', expectedUpdatedAt: initial.updatedAt.toISOString() };
    expect(await v2().deleteDraft(TEACHER_B, initial.id, command)).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await v2().deleteDraft(TEACHER_A, initial.id, command)).toMatchObject({ ok: true, value: { deleted: true, replayed: false } });
    expect(await v2().deleteDraft(TEACHER_A, initial.id, command)).toMatchObject({ ok: true, value: { deleted: true, replayed: true } });
    const service = createFeedbackService({ prisma, cipher });
    expect(await service.getFeedback({ teacherId: TEACHER_A, feedbackId: initial.id })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await service.listFeedbacks({ teacherId: TEACHER_A })).toMatchObject({ ok: true, value: { items: [], total: 0 } });
    expect(await v2().saveDraft({ teacherId: TEACHER_A, studentId: student.id, clientRequestId: 'v2-delete-source', recordIds: ['v2-current'], title: initial.title, content: initial.content })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await prisma.parentFeedback.count({ where: { teacherId: TEACHER_A } })).toBe(1);
  });

  it('requires a current execution lease in both durable preparation and the final write', async () => {
    const student = await seeded(); let guards = 0;
    const prepared = await v2().context(TEACHER_A, student.id, { recordIds: ['v2-current'] }); if (!prepared.ok) throw new Error('prepare failed');
    const service = createFeedbackV2Service({ getClient: async () => prisma, cipher, context: factContext(), writeGuard: async () => { if (++guards > 1) throw new Error('LEASE_LOST'); } });
    const result = await service.saveDraft({ teacherId: TEACHER_A, studentId: student.id, clientRequestId: 'v2-lease-lost', recordIds: ['v2-current'], title: '原稿', content: '课堂主动检查',
      evidenceVersions: prepared.value.evidence.map(item => ({ id: item.id, type: item.type, sourceVersion: item.sourceVersion! })) });
    expect(result).toMatchObject({ ok: true, value: { saved: false, recoverableDraft: { content: '课堂主动检查' } } });
    expect(guards).toBe(2);
    expect(await prisma.parentFeedback.count({ where: { teacherId: TEACHER_A } })).toBe(0);
    const task = await prisma.feedbackDraftTask.findFirstOrThrow({ where: { teacherId: TEACHER_A } });
    const context = { execute: async () => { throw new Error('must not generate'); } };
    const tasks = createFeedbackDraftTaskService({ prisma, cipher, context, generator: context });
    expect(await tasks.retry({ teacherId: TEACHER_A, taskId: task.id, expectedVersion: task.version, clientRequestId: 'v2-recover-lease' }))
      .toMatchObject({ ok: true, value: { task: { status: 'saved' } } });
  });

  it('registers explicit draft-only automatic write tools with strict arguments', async () => {
    const registry = createToolRegistry(); registerFeedbackV2Tools(registry, { getClient: async () => prisma, cipher });
    expect(registry.list().filter(item => item.sideEffect !== 'read').map(item => [item.name, item.confirmation])).toEqual([
      ['feedback.saveDraft', 'none'], ['feedback.reviseDraft', 'none'],
    ]);
    expect(await registry.execute('feedback.saveDraft', { studentId: 'unknown', title: '标题', content: '正文', clientRequestId: 'x', status: 'sent' }, { teacherId: TEACHER_A }))
      .toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
  });

  it.each(['before-preparation', 'in-durable-transaction', 'in-final-transaction'])('binds the exact prepared evidence version when it changes %s', async phase => {
    const student = await seeded();
    const prepared = await v2().context(TEACHER_A, student.id, { recordIds: ['v2-current'] }); if (!prepared.ok) throw new Error('prepare failed');
    const references = prepared.value.evidence.map(item => ({ id: item.id, type: item.type, sourceVersion: item.sourceVersion! }));
    const change = async (tx = prisma) => tx.studentRecord.update({ where: { id: 'v2-current' }, data: { summary: cipher.encrypt('老师已经修正：实际只检查一道题') } });
    if (phase === 'before-preparation') await change();
    let guards = 0;
    const service = createFeedbackV2Service({ getClient: async () => prisma, cipher, context: factContext(), writeGuard: async tx => {
      guards++;
      if (phase === 'in-durable-transaction' && guards === 1 || phase === 'in-final-transaction' && guards === 2) await change(tx as typeof prisma);
    } });
    const result = await service.saveDraft({ teacherId: TEACHER_A, studentId: student.id, clientRequestId: `v2-evidence-${phase}`, recordIds: ['v2-current'],
      title: '旧版本', content: '主动检查两道题', evidenceVersions: references });
    expect(result).toMatchObject({ ok: true, value: { saved: false, recoverableDraft: { content: '主动检查两道题' }, error: { code: 'EVIDENCE_CHANGED' } } });
    expect(await prisma.parentFeedback.count({ where: { teacherId: TEACHER_A } })).toBe(0);
    expect(await prisma.feedbackDraftTask.findFirst({ where: { teacherId: TEACHER_A } })).toMatchObject({ status: 'evidence_changed', retryable: false });
  });
});
