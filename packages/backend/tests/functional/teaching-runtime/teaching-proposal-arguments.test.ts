import { describe, expect, it } from 'vitest';
import { buildFeedbackDraftConfirmationArgs } from '../../../src/app/teaching-runtime/feedback-draft-proposal-arguments.js';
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
  it('keeps the gateway allowlist and merges evidence contexts selected by course and record', () => {
    const result = buildFeedbackDraftConfirmationArgs({ studentId: 'student-1', title: '合成标题', content: '合成正文',
      lessonIds: ['model-course-id'], recordIds: ['model-record-id'], unexpected: 'discard me' }, [
      context({ lessonIds: ['lesson-b'], evidence: [evidence('record-b', '2026-09-29T00:00:00.000Z'), evidence('record-a', '2026-09-28T00:00:00.000Z')] }),
      context({ windowStart: '2026-08-31T00:00:00.000Z', windowEnd: '2026-10-01T00:00:00.000Z',
        lessonIds: ['lesson-a', 'lesson-b'], evidence: [evidence('record-a', '2026-09-28T00:00:00.000Z')] }),
    ]);

    expect(Object.keys(result).sort()).toEqual(['content', 'studentId', 'title', 'trustedContext']);
    expect(result).toMatchObject({ studentId: 'student-1', title: '合成标题', content: '合成正文' });
    expect(result.trustedContext).toEqual({ studentId: 'student-1', windowStart: '2026-08-31T00:00:00.000Z',
      windowEnd: '2026-10-01T00:00:00.000Z', lessonIds: ['lesson-a', 'lesson-b'],
      evidence: [evidence('record-b', '2026-09-29T00:00:00.000Z'), evidence('record-a', '2026-09-28T00:00:00.000Z')] });
  });

  it('keeps a record-only context usable and excludes the selected recordIds from the gateway input', () => {
    const result = buildFeedbackDraftConfirmationArgs({ studentId: 'student-1', title: '反馈', content: '正文', recordIds: ['record-a'] }, [
      context({ evidence: [evidence('record-a', '2026-09-28T00:00:00.000Z')] }),
    ]);

    expect(result).not.toHaveProperty('recordIds');
    expect(result).not.toHaveProperty('lessonIds');
    expect(result.trustedContext).toMatchObject({ evidence: [expect.objectContaining({ id: 'record-a' })] });
  });
});
