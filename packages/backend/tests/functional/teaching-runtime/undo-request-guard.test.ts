import { describe, expect, it } from 'vitest';
import { correctionArguments, correctionDeductionMatchesMessage, explicitUndoRequest, singleLatestUndoRequest } from '../../../src/app/teaching-runtime/task-runtime-runner.js';

describe('explicit undo authorization', () => {
  it.each(['撤回刚才那条', '把王五和赵六刚才的都撤回', '帮我撤销上次操作', 'undo'])('allows explicit request: %s', message => {
    expect(explicitUndoRequest(message)).toBe(true);
  });
  it.each(['把赵六那节课改成出勤', '不要撤回刚才的操作', '别撤销这笔'])('blocks unrelated or negated request: %s', message => {
    expect(explicitUndoRequest(message)).toBe(false);
  });
});

describe('correction count must have an explicit source', () => {
  it('leaves an absence refund to the ledger and preserves a new attendance deduction', () => {
    expect(correctionArguments({ targetStatus: 'absent', lessonId: 'lesson-1', deductionUnits: 1 }))
      .toEqual({ targetStatus: 'absent', lessonId: 'lesson-1' });
    expect(correctionArguments({ targetStatus: 'attended', lessonId: 'lesson-1', deductionUnits: 1 }))
      .toEqual({ targetStatus: 'attended', lessonId: 'lesson-1', deductionUnits: 1 });
  });
  it('permits omitting the count for ledger-derived correction', () => {
    expect(correctionDeductionMatchesMessage('把赵六改为出勤', {})).toBe(true);
  });
  it('accepts only the count actually given by the teacher', () => {
    expect(correctionDeductionMatchesMessage('改为出勤，扣一节', { deductionUnits: 1 })).toBe(true);
    expect(correctionDeductionMatchesMessage('改为出勤，扣一节', { deductionUnits: 0 })).toBe(false);
    expect(correctionDeductionMatchesMessage('把赵六改为出勤', { deductionUnits: 0 })).toBe(false);
  });
});

describe('single latest undo scope', () => {
  it.each(['撤回刚才那条', '把刚才那笔撤回', '撤销上一条'])('identifies %s', message => { expect(singleLatestUndoRequest(message)).toBe(true); });
  it.each(['不要撤回', '撤回王五和赵六的操作', '撤回刚才那条，再查余额', '撤回张三的缴费'])('does not widen scope to %s', message => { expect(singleLatestUndoRequest(message)).toBe(false); });
});
