import { describe, expect, it } from 'vitest';
import { createAssembleParentFeedbackContextUseCase } from '../../../src/app/use-cases/assemble-parent-feedback-context/assemble-parent-feedback-context-use-case.js';
import { createFeedbackV2Service } from '../../../src/features/feedback/feedback-v2-service.js';
import { cipher, createStudentFixture, prisma, seedAuthoritativeEvidence, TEACHER_A } from './feedback-service.fixtures.js';

const context = () => createAssembleParentFeedbackContextUseCase({ prisma, cipher });
const service = () => createFeedbackV2Service({ getClient: async () => prisma, cipher, context: context() });

describe('A32 feedback admission boundaries', () => {
  it('includes all 18 selected phase records and reports excess instead of truncating', async () => {
    const student = await createStudentFixture(TEACHER_A, '阶段范围合成');
    const entries = Array.from({ length: 101 }, (_, i) => ({ id: `phase-boundary-${i}`, type: 'record' as const,
      category: 'lesson_observation', occurredAt: '2026-10-17T08:00:00Z', summary: `阶段记录 ${i}` }));
    await seedAuthoritativeEvidence(student.id, TEACHER_A, entries.slice(0, 18));
    const selection = { period: { from: '2026-10-17', to: '2026-10-17' } };
    const result = await service().context(TEACHER_A, student.id, selection);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.evidence).toHaveLength(18);
    expect(result.value.evidence.map(item => item.id)).toContain('phase-boundary-0');
    await seedAuthoritativeEvidence(student.id, TEACHER_A, entries.slice(18));
    expect(await service().context(TEACHER_A, student.id, selection)).toMatchObject({ ok: false, error: { message: expect.stringContaining('101 条') } });
  });
  it('rejects model control text at assistant save and revision boundaries', async () => {
    expect(await service().saveDraft({ teacherId: TEACHER_A, studentId: 'unused', clientRequestId: 'control-1', title: '标题', content: '<|assistant|>泄漏' }))
      .toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    expect(await service().reviseDraft({ teacherId: TEACHER_A, feedbackId: 'unused', clientRequestId: 'control-2', expectedUpdatedAt: '', title: '标题', content: '<tool_call>内容' }))
      .toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
  });
});
