import { describe, expect, it } from 'vitest';
import { buildFeedbackDraftConfirmationArgs, parseFeedbackDraftProposalArgs } from '../../../src/app/teaching-runtime/feedback-draft-proposal-arguments.js';
import { registerTeachingDataProposals } from '../../../src/app/teaching-runtime/teaching-data-proposals.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';
import { createFieldCipher } from '../../../src/shared/field-encryption/index.js';
import { createToolRegistry } from '../../../src/shared/tool-registry/tool-registry.js';
import type { AssembleParentFeedbackContextResult, FeedbackEvidenceItem } from '../../../src/app/use-cases/assemble-parent-feedback-context/types.js';

function evidence(id: string, occurredAt: string): FeedbackEvidenceItem {
  return { id, type: 'record', occurredAt, category: 'lesson_observation', summary: id,
    examName: null, subject: null, score: null, fullScore: null, previousScore: null };
}

function context(overrides: Partial<AssembleParentFeedbackContextResult> = {}): AssembleParentFeedbackContextResult {
  return { studentId: 'student-1', windowStart: '2026-09-01T00:00:00.000Z', windowEnd: '2026-09-30T00:00:00.000Z',
    lessonIds: [], evidence: [], ...overrides };
}

describe('feedback draft proposal arguments', () => {
  it('rejects malformed raw proposal values before opening a database client', async () => {
    let getClientCalls = 0;
    const registry = createToolRegistry();
    registerTeachingDataProposals(registry, {
      async getClient() { getClientCalls += 1; throw new Error('database access should not be reached'); },
      teacherId: 'synthetic-teacher', conversationId: 'synthetic-conversation',
      signer: createActionTokenSigner({ secret: 'synthetic-test-secret-at-least-32-bytes-long' }),
      cipher: createFieldCipher(Buffer.alloc(32, 7)),
    });

    for (const args of [
      null,
      { studentId: 'student-1', title: '标题', content: '正文', trustedContext: { evidence: [] } },
      { studentId: 'student-1', title: '标题', content: '正文', recordIds: [] },
    ]) {
      const result = await registry.execute('feedback.draft.create.prepare', args, { teacherId: 'synthetic-teacher' });
      expect(result).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    }
    expect(getClientCalls).toBe(0);
  });

  it('keeps the gateway allowlist and merges evidence contexts selected by course and record', () => {
    const proposal = parseFeedbackDraftProposalArgs({ studentId: 'student-1', title: '合成标题', content: '合成正文',
      lessonIds: ['model-course-id'], recordIds: ['model-record-id'] });
    expect(proposal.ok).toBe(true);
    if (!proposal.ok) return;
    const built = buildFeedbackDraftConfirmationArgs(proposal.value, [
      context({ lessonIds: ['lesson-b'], evidence: [evidence('record-b', '2026-09-29T00:00:00.000Z'), evidence('record-a', '2026-09-28T00:00:00.000Z')] }),
      context({ windowStart: '2026-08-31T00:00:00.000Z', windowEnd: '2026-10-01T00:00:00.000Z',
        lessonIds: ['lesson-a', 'lesson-b'], evidence: [evidence('record-a', '2026-09-28T00:00:00.000Z')] }),
    ]);

    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const result = built.value;
    expect(Object.keys(result).sort()).toEqual(['content', 'studentId', 'title', 'trustedContext']);
    expect(result).toMatchObject({ studentId: 'student-1', title: '合成标题', content: '合成正文' });
    expect(result.trustedContext).toEqual({ studentId: 'student-1', windowStart: '2026-08-31T00:00:00.000Z',
      windowEnd: '2026-10-01T00:00:00.000Z', lessonIds: ['lesson-a', 'lesson-b'],
      evidence: [evidence('record-b', '2026-09-29T00:00:00.000Z'), evidence('record-a', '2026-09-28T00:00:00.000Z')] });
  });

  it('keeps a record-only context usable and excludes the selected recordIds from the gateway input', () => {
    const proposal = parseFeedbackDraftProposalArgs({ studentId: 'student-1', title: '反馈', content: '正文', recordIds: ['record-a'] });
    expect(proposal.ok).toBe(true);
    if (!proposal.ok) return;
    const built = buildFeedbackDraftConfirmationArgs(proposal.value, [
      context({ evidence: [evidence('record-a', '2026-09-28T00:00:00.000Z')] }),
    ]);

    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const result = built.value;
    expect(result).not.toHaveProperty('recordIds');
    expect(result).not.toHaveProperty('lessonIds');
    expect(result.trustedContext).toMatchObject({ evidence: [expect.objectContaining({ id: 'record-a' })] });
  });

  it('keeps selectors optional while accepting either selector or both', () => {
    for (const input of [
      { studentId: 'student-1', title: '标题', content: '正文' },
      { studentId: 'student-1', title: '标题', content: '正文', lessonIds: ['lesson-1'] },
      { studentId: 'student-1', title: '标题', content: '正文', recordIds: ['record-1'] },
      { studentId: 'student-1', title: '标题', content: '正文', lessonIds: ['lesson-1'], recordIds: ['record-1'] },
    ]) expect(parseFeedbackDraftProposalArgs(input).ok).toBe(true);
  });

  it.each([
    { label: 'null selector', args: { lessonIds: null }, field: 'lessonIds' },
    { label: 'non-array selector', args: { recordIds: 'record-1' }, field: 'recordIds' },
    { label: 'empty selector', args: { lessonIds: [] }, field: 'lessonIds' },
    { label: 'blank id', args: { recordIds: [' '] }, field: 'recordIds' },
    { label: 'whitespace-padded id', args: { lessonIds: [' lesson-1 '] }, field: 'lessonIds' },
    { label: 'non-string id', args: { recordIds: [null] }, field: 'recordIds' },
    { label: 'duplicate ids', args: { lessonIds: ['lesson-1', 'lesson-1'] }, field: 'lessonIds' },
  ])('rejects $label before evidence assembly', ({ args, field }) => {
    const result = parseFeedbackDraftProposalArgs({ studentId: 'student-1', title: '标题', content: '正文', ...args });
    expect(result).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR', field } });
  });

  it.each([
    { label: 'unlisted confirmation field', args: { trustedContext: { evidence: [] } } },
    { label: 'unlisted identity field', args: { teacherId: 'model-selected-teacher' } },
    { label: 'missing studentId', args: { studentId: undefined } },
    { label: 'malformed studentId', args: { studentId: 123 } },
    { label: 'malformed title', args: { title: null } },
    { label: 'blank title', args: { title: '  ' } },
    { label: 'malformed content', args: { content: false } },
    { label: 'blank content', args: { content: '' } },
  ])('rejects $label in raw proposal input', ({ args }) => {
    const result = parseFeedbackDraftProposalArgs({ studentId: 'student-1', title: '标题', content: '正文', ...args });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('VALIDATION_ERROR');
  });
});
