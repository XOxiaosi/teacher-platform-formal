import { err, internalError, ok } from '@teacher-platform/contracts';
import { describe, expect, it, vi } from 'vitest';
import { createFeedbackDraftTaskService } from '../../../src/features/feedback/feedback-draft-task-service.js';
import { createFeedbackWriter } from '../../../src/features/feedback/create-feedback.js';
import { createFeedbackService } from '../../../src/features/feedback/feedback-service.js';
import { createFeedbackServices } from '../../../src/app/composition/feedback-services-assembly.js';
import type { TeachingRuntimeDriver } from '../../../src/app/teaching-runtime/runtime-driver.js';
import { feedbackRecordInclude, projectFeedbackEvidence } from '../../../src/features/feedback/feedback-evidence-resolver.js';
import type { FeedbackDraftEvidence, FeedbackDraftGeneratorExecutor } from '../../../src/features/feedback/types.js';
import { cipher, createLessonFixture, createStudentFixture, prisma, seedAuthoritativeEvidence, TEACHER_A, TEACHER_B } from './feedback-service.fixtures.js';

function setup(evidence: FeedbackDraftEvidence[] = [], failSave = false) {
  const context = { execute: vi.fn(async ({ studentId }: { studentId: string }) => ok({ studentId, lessonIds: [], evidence,
    windowStart: '2026-09-01T00:00:00.000Z', windowEnd: '2026-09-02T00:00:00.000Z' })) };
  const generator = { execute: vi.fn<FeedbackDraftGeneratorExecutor['execute']>(async ({ studentId }) => ok({ studentId, lessonIds: [], evidence,
    title: '自动草稿', content: '课堂主动验算', rationale: '真实课堂事实', source: 'ai' as const,
    windowStart: '2026-09-01T00:00:00.000Z', windowEnd: '2026-09-02T00:00:00.000Z' })) };
  // Fail only the formal text write, after encrypted generation is durable.
  let rejectSave = failSave;
  const taskCipher = { ...cipher, encrypt(value: string) {
    if (rejectSave && value === '自动草稿') throw new Error('SYNTHETIC_SAVE_FAILURE');
    return cipher.encrypt(value);
  } };
  return { context, generator, tasks: createFeedbackDraftTaskService({ prisma, cipher: taskCipher, context, generator }),
    allowSave() { rejectSave = false; } };
}

describe('teacher feedback generation saves a draft automatically', () => {
  it('does not save raw DeepSeek tool calls in place of a parent draft', async () => {
    const student = await createStudentFixture(TEACHER_A, '反馈测试学生');
    const reply = '<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="feedback.methodology">\n\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>';
    const run = vi.fn<TeachingRuntimeDriver['run']>().mockResolvedValue(ok({ sessionRef: 'invalid-provider-text', status: 'succeeded', checkpoint: null, reply,
      cost: { modelCalls: 1, inputTokens: 100, outputTokens: 40, toolCalls: 0, synthetic: true } }));
    const { feedbackDraftTasks } = createFeedbackServices(prisma, async () => prisma, cipher, { availability: 'test', runtimeVersion: 'dsh-v1', run });
    const result = await feedbackDraftTasks.create({ teacherId: TEACHER_A, studentId: student.id,
      clientRequestId: 'reject-provider-control-markup', teacherObservation: '教师补充：本节课讲了受力分析', autoSave: true });
    expect(result).toMatchObject({ ok: true, value: { task: { status: 'failed', savedFeedbackId: null, error: { message: '本次未生成可保存的反馈正文，请新建反馈后再试。' } } } });
    expect(JSON.stringify(result)).not.toContain('DSML');
    expect(run).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ writingMode: 'feedback_draft', tools: expect.objectContaining({ definitions: [] }) }));
    expect(await prisma.parentFeedback.count({ where: { teacherId: TEACHER_A } })).toBe(0);
  });

  it.each([
    { observations: '', note: '今天讲了受力分析，作业是讲义第二页。',
      reply: '今天测验满分，上次作业准确率很高。',
      expected: ['听得很专注', '今天讲了受力分析，作业是讲义第二页。'], excluded: ['测验', '上次作业', '满分'] },
    { observations: '课堂小测：未安排小测\n上次作业：还有题目需要订正\n本次作业：本次未布置作业\n', note: '今天讲了受力分析。',
      reply: '孩子今天的小测得了98分，作业全部正确。另布置讲义第二页，请家长监督。',
      expected: ['今天讲了受力分析。', '没有安排小测', '上次作业还有题目需要订正', '没有布置作业'],
      excluded: ['98分', '全部正确', '讲义第二页', '家长监督'] },
  ])('drafts from the selected classroom facts even when the model invents or reverses them', async ({ observations, note, reply, expected, excluded }) => {
    const student = await createStudentFixture(TEACHER_A, '反馈测试学生');
    await seedAuthoritativeEvidence(student.id, TEACHER_A, [{ id: 'old-observation', type: 'record', occurredAt: '2026-09-01T00:00:00.000Z', category: 'lesson_observation', summary: '上周讲了欧姆定律' }]);
    const run = vi.fn<TeachingRuntimeDriver['run']>().mockResolvedValue(ok({ sessionRef: 'observation-draft', status: 'succeeded', checkpoint: null,
      reply: `标题：模型拟的标题\n内容：${reply}\n所以这样写：来自老师本次勾选和补充。`,
      cost: { modelCalls: 1, inputTokens: 100, outputTokens: 40, toolCalls: 0, synthetic: true } }));
    const { feedbackDraftTasks } = createFeedbackServices(prisma, async () => prisma, cipher, { availability: 'test', runtimeVersion: 'dsh-v1', run });
    const teacherObservation = `课堂表现：听课专注\n${observations}教师补充：${note}`;
    const result = await feedbackDraftTasks.create({ teacherId: TEACHER_A, studentId: student.id, clientRequestId: 'observations-alone', autoSave: true, teacherObservation });
    expect(result).toMatchObject({ ok: true, value: { task: { status: 'saved', savedFeedbackId: expect.any(String) } } });
    if (!result.ok || !result.value.task.savedFeedbackId) throw new Error('no saved feedback');
    expect(run).toHaveBeenCalledOnce();
    expect(run.mock.calls[0][0].message).toContain(note);
    expect(run.mock.calls[0][0].message).not.toContain('上周讲了欧姆定律');
    const service = createFeedbackService({ prisma, cipher });
    const feedbackId = result.value.task.savedFeedbackId;
    const saved = await service.getFeedback({ teacherId: TEACHER_A, feedbackId });
    expect(saved).toMatchObject({ ok: true, value: { title: '反馈测试学生课后反馈', status: 'draft', sentAt: null } });
    if (!saved.ok) throw new Error(saved.error.message);
    for (const fact of expected) expect(saved.value.content).toContain(fact);
    for (const unsupported of excluded) expect(saved.value.content).not.toContain(unsupported);
    expect(await service.getFeedbackSnapshot({ teacherId: TEACHER_A, feedbackId })).toMatchObject({ ok: true, value: { evidence: [{ type: 'teacher_observation', summary: teacherObservation }] } });
    expect(await service.getFeedbackSnapshot({ teacherId: TEACHER_B, feedbackId })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });

  it.each([true, false])('keeps linked older facts separate from current observations (observed: %s)', async observed => {
    const student = await createStudentFixture(TEACHER_A, '关联记录学生');
    const lesson = await createLessonFixture(TEACHER_A, student.id);
    const older = '本节课小测得了98分，布置讲义第二页。';
    await seedAuthoritativeEvidence(student.id, TEACHER_A, [{ id: 'linked-older-observation', type: 'record',
      occurredAt: '2026-08-24T16:30:00.000Z', category: 'lesson_observation', summary: older }]);
    await prisma.studentRecord.update({ where: { id: 'linked-older-observation' },
      data: { structuredData: cipher.encryptJson({ lessonId: lesson.id }) } });
    const run = vi.fn<TeachingRuntimeDriver['run']>().mockResolvedValue(ok({ sessionRef: 'linked-fact-draft', status: 'succeeded', checkpoint: null,
      reply: '标题：关联课堂\n内容：{"records":[1],"lead":"notes"}\n所以这样写：按记录组织。',
      cost: { modelCalls: 1, inputTokens: 100, outputTokens: 40, toolCalls: 0, synthetic: true } }));
    const { feedbackDraftTasks } = createFeedbackServices(prisma, async () => prisma, cipher, { availability: 'test', runtimeVersion: 'dsh-v1', run });
    const teacherObservation = observed ? '课堂小测：未安排小测\n本次作业：本次未布置作业\n教师补充：本节课练习了摩擦力。' : '';
    const result = await feedbackDraftTasks.create({ teacherId: TEACHER_A, studentId: student.id, lessonIds: [lesson.id],
      clientRequestId: 'linked-observation', autoSave: true, teacherObservation });
    expect(result).toMatchObject({ ok: true, value: { task: { status: 'saved', savedFeedbackId: expect.any(String) } } });
    if (!result.ok || !result.value.task.savedFeedbackId) throw new Error('no saved draft');
    const feedbackId = result.value.task.savedFeedbackId;
    const service = createFeedbackService({ prisma, cipher });
    const saved = await service.getFeedback({ teacherId: TEACHER_A, feedbackId });
    expect(saved).toMatchObject({ ok: true, value: { status: 'draft', sentAt: null } });
    if (!saved.ok) throw new Error(saved.error.message);
    const modelInput = run.mock.calls[0][0].message;
    if (observed) {
      expect(saved.value.content).toContain('本节课没有安排小测。');
      expect(saved.value.content).toContain('这次没有布置作业。');
      expect(saved.value.content).toContain('本节课练习了摩擦力。');
      expect(saved.value.content).not.toMatch(/98分|讲义第二页/u);
      expect(modelInput).not.toContain(older);
    } else {
      expect(saved.value.content).toContain(`2026年8月25日的记录：${older}`);
      expect(modelInput).toContain(older);
    }
    expect(await service.getFeedbackSnapshot({ teacherId: TEACHER_A, feedbackId })).toMatchObject({ ok: true, value: {
      evidence: expect.arrayContaining([expect.objectContaining({ id: 'linked-older-observation', summary: older })]),
    } });
  });

  it('selects phase records by number without saving a fabricated plan field or out-of-range record', async () => {
    const student = await createStudentFixture(TEACHER_A, '阶段反馈学生');
    await seedAuthoritativeEvidence(student.id, TEACHER_A, [
      { id: 'phase-earlier-observation', type: 'record', occurredAt: '2026-09-01T08:00:00Z', category: 'lesson_observation', summary: '会检查图像横轴单位' },
      { id: 'phase-later-observation', type: 'record', occurredAt: '2026-09-02T08:00:00Z', category: 'lesson_observation', summary: '受力图还需要多练' },
      { id: 'phase-outside-observation', type: 'record', occurredAt: '2026-08-31T08:00:00Z', category: 'lesson_observation', summary: '范围外学了动量' },
    ]);
    const run = vi.fn<TeachingRuntimeDriver['run']>().mockResolvedValue(ok({ sessionRef: 'phase-fact-draft', status: 'succeeded', checkpoint: null,
      reply: '标题：擅自拟标题\n内容：{"records":[2],"lead":"observation","extra":"物理听写得98分"}\n所以这样写：家长需要督促每天两小时。',
      cost: { modelCalls: 1, inputTokens: 100, outputTokens: 40, toolCalls: 0, synthetic: true } }));
    const { feedbackDraftTasks } = createFeedbackServices(prisma, async () => prisma, cipher, { availability: 'test', runtimeVersion: 'dsh-v1', run });
    const result = await feedbackDraftTasks.create({ teacherId: TEACHER_A, studentId: student.id, clientRequestId: 'phase-facts', autoSave: true,
      period: { from: '2026-09-01', to: '2026-09-02' } });
    expect(result).toMatchObject({ ok: true, value: { task: { status: 'saved', savedFeedbackId: expect.any(String) } } });
    if (!result.ok || !result.value.task.savedFeedbackId) throw new Error('no saved phase feedback');
    const service = createFeedbackService({ prisma, cipher });
    const saved = await service.getFeedback({ teacherId: TEACHER_A, feedbackId: result.value.task.savedFeedbackId });
    expect(saved).toMatchObject({ ok: true, value: { title: '阶段反馈学生阶段反馈', status: 'draft', sentAt: null } });
    if (!saved.ok) throw new Error(saved.error.message);
    expect(saved.value.content).toContain('9月1日，会检查图像横轴单位。');
    expect(saved.value.content).not.toMatch(/受力图|动量|98分|两小时/u);
    expect(run.mock.calls[0][0].message).not.toContain('范围外学了动量');
    const snapshot = await service.getFeedbackSnapshot({ teacherId: TEACHER_A, feedbackId: result.value.task.savedFeedbackId });
    expect(snapshot).toMatchObject({ ok: true, value: { evidence: [{ id: 'phase-later-observation' }, { id: 'phase-earlier-observation' }] } });
  });

  it('does not call the model or fall back to stale records when the classroom observation is empty', async () => {
    const student = await createStudentFixture(TEACHER_A, '没有观察的学生');
    await seedAuthoritativeEvidence(student.id, TEACHER_A, [{ id: 'old-fact', type: 'record',
      occurredAt: '2026-09-01T08:00:00Z', category: 'lesson_observation', summary: '以前做了光学实验' }]);
    const run = vi.fn<TeachingRuntimeDriver['run']>();
    const { feedbackDraftTasks } = createFeedbackServices(prisma, async () => prisma, cipher, { availability: 'test', runtimeVersion: 'dsh-v1', run });
    expect(await feedbackDraftTasks.create({ teacherId: TEACHER_A, studentId: student.id,
      clientRequestId: 'no-lesson-fact', teacherObservation: '', autoSave: true }))
      .toMatchObject({ ok: true, value: { task: { status: 'failed', savedFeedbackId: null, error: { code: 'VALIDATION_ERROR' } } } });
    expect(run).not.toHaveBeenCalled();
    expect(await prisma.parentFeedback.count({ where: { teacherId: TEACHER_A } })).toBe(0);
  });

  it('saves one encrypted draft and evidence snapshot, never reviewed or sent; repeated creation returns the same receipt', async () => {
    const student = await createStudentFixture(TEACHER_A, '自动保存合成学生');
    await seedAuthoritativeEvidence(student.id, TEACHER_A, [{ id: 'autosave-record', type: 'record', occurredAt: '2026-09-01T00:00:00.000Z', category: 'lesson_observation', summary: '课堂主动验算' }]);
    const record = await prisma.studentRecord.findUniqueOrThrow({ where: { id: 'autosave-record' }, include: feedbackRecordInclude });
    const { tasks, generator } = setup([projectFeedbackEvidence(record, cipher)]);
    const input = { teacherId: TEACHER_A, studentId: student.id, clientRequestId: 'autosave-one', autoSave: true };
    const result = await tasks.create(input);
    expect(result.ok).toBe(true); if (!result.ok) return;
    expect(result.value.task).toMatchObject({ status: 'saved', retryable: false, savedFeedbackId: expect.any(String), draft: { title: '', content: '' }, generation: null });
    const saved = await prisma.parentFeedback.findUniqueOrThrow({ where: { id: result.value.task.savedFeedbackId! } });
    expect(saved).toMatchObject({ studentId: student.id, status: 'draft', sentAtTs: null });
    expect(saved.title).toMatch(/^enc:v1:/);
    expect(cipher.decrypt(saved.content)).toBe('课堂主动验算');
    const snapshot = await prisma.feedbackContextSnapshot.findUniqueOrThrow({ where: { feedbackId: saved.id } });
    expect(await prisma.feedbackEvidence.count({ where: { snapshotId: snapshot.id, recordId: record.id } })).toBe(1);
    expect(await tasks.create(input)).toMatchObject({ ok: true, value: { replayed: true, task: { savedFeedbackId: saved.id } } });
    expect(await tasks.list({ teacherId: TEACHER_A })).toMatchObject({ ok: true, value: { items: [] } });
    expect(await prisma.parentFeedback.count({ where: { teacherId: TEACHER_A } })).toBe(1);
    expect(generator.execute).toHaveBeenCalledTimes(1);
    const readback = await tasks.get({ teacherId: TEACHER_A, taskId: result.value.task.id });
    expect(readback).toMatchObject({ ok: true, value: { status: 'saved', draft: { title: '', content: '' }, generation: null, request: { autoSave: true, studentId: student.id } } });
    expect(JSON.stringify(readback)).not.toContain('课堂主动验算');
    expect(JSON.stringify(readback)).not.toContain(record.id);
    expect(await tasks.get({ teacherId: TEACHER_B, taskId: result.value.task.id })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });

  it('retains generated text after save failure and concurrent retries only save once without another generation', async () => {
    const student = await createStudentFixture(TEACHER_A, '保存重试学生');
    const { tasks, generator, allowSave } = setup([], true);
    const result = await tasks.create({ teacherId: TEACHER_A, studentId: student.id, clientRequestId: 'autosave-fail', autoSave: true });
    expect(result).toMatchObject({ ok: true, value: { task: { status: 'succeeded', retryable: true, savedFeedbackId: null,
      draft: { title: '自动草稿', content: '课堂主动验算' }, error: { code: 'AUTOSAVE_FAILED' } } } });
    if (!result.ok) return;
    expect(await prisma.parentFeedback.count({ where: { teacherId: TEACHER_A } })).toBe(0);
    const edited = await tasks.updateDraft({ teacherId: TEACHER_A, taskId: result.value.task.id, expectedVersion: result.value.task.version, title: '教师修改标题', content: '教师保留的正文' });
    expect(edited.ok).toBe(true); if (!edited.ok) return;
    allowSave();
    const input = { teacherId: TEACHER_A, taskId: edited.value.id, expectedVersion: edited.value.version, clientRequestId: 'save-only-retry' };
    const retried = await Promise.all([tasks.retry(input), tasks.retry(input)]);
    for (const item of retried) expect(item).toMatchObject({ ok: true, value: { task: { status: 'saved' } } });
    const saved = await prisma.parentFeedback.findFirstOrThrow({ where: { teacherId: TEACHER_A } });
    expect(cipher.decrypt(saved.content)).toBe('教师保留的正文');
    expect(saved.status).toBe('draft'); expect(saved.sentAtTs).toBeNull();
    expect(await prisma.parentFeedback.count({ where: { teacherId: TEACHER_A } })).toBe(1);
    expect(await prisma.feedbackDraftAttempt.count({ where: { taskId: edited.value.id } })).toBe(1);
    expect(generator.execute).toHaveBeenCalledTimes(1);
    expect(await tasks.retry(input)).toMatchObject({ ok: true, value: { replayed: true, task: { savedFeedbackId: saved.id } } });
  });

  it('recovers a process gap after generation with succeeded/retryable=false by save-only retry', async () => {
    const student = await createStudentFixture(TEACHER_A, '完成窗口恢复学生');
    const { tasks, generator } = setup();
    const task = await prisma.feedbackDraftTask.create({ data: {
      teacherId: TEACHER_A, studentId: student.id, clientRequestId: 'autosave-crash-gap', requestFingerprint: 'synthetic',
      status: 'succeeded', retryable: false, attemptCount: 1,
      requestCiphertext: cipher.encryptJson({ studentId: student.id, autoSave: true }),
      draftCiphertext: cipher.encryptJson({ title: '已生成标题', content: '已生成正文' }),
      generationCiphertext: cipher.encryptJson({ evidence: [], lessonIds: [], rationale: '依据', windowStart: '2026-09-01T00:00:00.000Z', windowEnd: '2026-09-02T00:00:00.000Z' }),
    } });
    expect(await tasks.retry({ teacherId: TEACHER_A, taskId: task.id, clientRequestId: 'resume-save-gap', expectedVersion: task.version }))
      .toMatchObject({ ok: true, value: { task: { status: 'saved' } } });
    expect(generator.execute).not.toHaveBeenCalled();
    expect(await prisma.parentFeedback.count({ where: { teacherId: TEACHER_A, status: 'draft', sentAtTs: null } })).toBe(1);
  });

  it('generation failure never creates a feedback and a later generation retry auto-saves', async () => {
    const student = await createStudentFixture(TEACHER_A, '生成失败学生');
    const { tasks, generator } = setup();
    generator.execute.mockResolvedValueOnce(err(internalError('合成模型失败')));
    const result = await tasks.create({ teacherId: TEACHER_A, studentId: student.id, clientRequestId: 'autosave-generation-fail', autoSave: true });
    expect(result).toMatchObject({ ok: true, value: { task: { status: 'failed', retryable: true } } });
    if (!result.ok) return;
    expect(await prisma.parentFeedback.count({ where: { teacherId: TEACHER_A } })).toBe(0);
    expect(await tasks.retry({ teacherId: TEACHER_A, taskId: result.value.task.id, clientRequestId: 'retry-model', expectedVersion: result.value.task.version }))
      .toMatchObject({ ok: true, value: { task: { status: 'saved' } } });
    expect(generator.execute).toHaveBeenCalledTimes(2);
  });

  it('stale draft version rolls back the formal write and leaves the newer draft intact', async () => {
    const student = await createStudentFixture(TEACHER_A, '版本保护学生');
    const { tasks, allowSave } = setup([], true);
    const result = await tasks.create({ teacherId: TEACHER_A, studentId: student.id, clientRequestId: 'autosave-cas', autoSave: true });
    expect(result.ok).toBe(true); if (!result.ok) return;
    const previous = result.value.task;
    await tasks.updateDraft({ teacherId: TEACHER_A, taskId: previous.id, expectedVersion: previous.version, title: '新版本标题', content: '不可覆盖的新正文' });
    allowSave();
    const stale = await createFeedbackWriter({ prisma, cipher })({ teacherId: TEACHER_A, studentId: student.id,
      generationTaskId: previous.id, generationTaskVersion: previous.version, title: previous.draft.title, content: previous.draft.content,
      clientRequestId: `feedback-draft:${previous.id}` });
    expect(stale.ok).toBe(false);
    expect(await prisma.parentFeedback.count({ where: { teacherId: TEACHER_A } })).toBe(0);
    expect(await tasks.get({ teacherId: TEACHER_A, taskId: previous.id })).toMatchObject({ ok: true, value: { draft: { content: '不可覆盖的新正文' } } });
  });

  it('does not claim a saved draft when its source changes after generation', async () => {
    const student = await createStudentFixture(TEACHER_A, '依据变化学生');
    await seedAuthoritativeEvidence(student.id, TEACHER_A, [{ id: 'autosave-changed-record', type: 'record', occurredAt: '2026-09-01T00:00:00.000Z', category: 'lesson_observation', summary: '原始课堂事实' }]);
    const record = await prisma.studentRecord.findUniqueOrThrow({ where: { id: 'autosave-changed-record' }, include: feedbackRecordInclude });
    const evidence = [projectFeedbackEvidence(record, cipher)];
    const { tasks, generator } = setup(evidence);
    generator.execute.mockImplementationOnce(async ({ studentId }) => {
      await prisma.studentRecord.update({ where: { id: record.id }, data: { summary: cipher.encrypt('已修正课堂事实'), updatedAtTs: new Date(record.updatedAtTs.getTime() + 1000) } });
      return ok({ studentId, lessonIds: [], evidence, title: '自动草稿', content: '生成但未保存的正文', rationale: '课堂事实', source: 'ai',
        windowStart: '2026-09-01T00:00:00.000Z', windowEnd: '2026-09-02T00:00:00.000Z' });
    });
    const result = await tasks.create({ teacherId: TEACHER_A, studentId: student.id, clientRequestId: 'autosave-evidence-changed', autoSave: true });
    expect(result).toMatchObject({ ok: true, value: { task: { status: 'evidence_changed', retryable: false, savedFeedbackId: null,
      draft: { content: '生成但未保存的正文' }, error: { code: 'EVIDENCE_CHANGED' } } } });
    expect(await prisma.parentFeedback.count({ where: { teacherId: TEACHER_A } })).toBe(0);
    expect(generator.execute).toHaveBeenCalledTimes(1);
  });
});
