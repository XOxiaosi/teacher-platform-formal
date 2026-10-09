import { describe, expect, it, vi } from 'vitest';
import { ok } from '@teacher-platform/contracts';
import { CONFIRMABLE_ACTION_NAMES } from '../../../src/features/pending-action/index.js';
import { createConfirmableActionRegistry } from '../../../src/app/confirmation/confirmable-action-registry.js';
import type {
  ConfirmableActionExecutor,
  ConfirmableActionExecutorMap,
} from '../../../src/app/confirmation/types.js';

function executor(label: string): ConfirmableActionExecutor {
  return {
    execute: vi.fn(async () => ok({ summary: label, references: [] })),
  };
}

function completeMap(): ConfirmableActionExecutorMap {
  return {
    'assistant.batch': executor('mixed-confirmation'),
    'assistant.intent': executor('deferred-intent-confirmation'),
    'students.create': executor('student-create'),
    'students.intake': executor('student-intake'),
    'feedback.draft.create': executor('feedback-draft-create'),
    'scheduling.complete': executor('complete'),
    'lessons.correctStatus': executor('correct-status'),
    'scheduling.cancel': executor('cancel'),
    'lessons.updateStatus': executor('lesson'),
    'students.updateStatus': executor('student'),
    'students.updateProfile': executor('student-profile'),
    'scheduling.reschedule': executor('schedule-reschedule'),
    'lessons.updateRecord': executor('lesson-record'),
    'payments.update': executor('payment'),
    'memos.update': executor('memo'),
    'memos.updateStatus': executor('memo-status'),
    'feedback.updateContent': executor('feedback-content'),
    'feedback.updateStatus': executor('feedback-status'),
    'payments.create': executor('payment-create'),
    'students.records.capture': executor('records-capture'),
    'scheduling.create': executor('schedule-create'),
    'lessons.backfillComplete': executor('historical-completion'),
    'lessons.backfillGroupComplete': executor('shared-historical-completion'),
    'lessons.backfillMemberZero': executor('historical-member-zero'),
    'scheduling.rule.setEnabled': executor('rule-enabled'),
    'scheduling.rule.replaceFrom': executor('rule-replaced'),
    'scheduling.rule.endFrom': executor('rule-ended'),
    'scheduling.restore': executor('schedule-restored'),
    'teacher.preferences.update': executor('preferences-updated'),
    'materials.candidate.update': executor('material-candidate'),
    'communications.create': executor('communication-create'),
    'memos.create': executor('memo-create'),
  };
}

describe('ConfirmableActionRegistry', () => {
  it('显式映射且只能取得全部已批准动作', () => {
    const executors = completeMap();
    const registry = createConfirmableActionRegistry(executors);

    for (const actionName of CONFIRMABLE_ACTION_NAMES) {
      expect(registry.get(actionName)).toEqual({ ok: true, value: executors[actionName] });
    }
    expect(registry.get('payments.delete')).toEqual({
      ok: false,
      error: { code: 'INTERNAL_ERROR', message: '待确认操作类型未注册' },
    });
  });

  it.each(['scheduling.cancel', 'assistant.batch', 'assistant.intent'])('构造时拒绝缺失动作 %s', (actionName) => {
    const incomplete = { ...completeMap() } as Record<string, ConfirmableActionExecutor>;
    delete incomplete[actionName];

    expect(() => createConfirmableActionRegistry(
      incomplete as unknown as ConfirmableActionExecutorMap,
    )).toThrow('ConfirmableActionRegistry 必须完整映射全部已批准动作');
  });

  it('构造时拒绝额外动作', () => {
    const extra = {
      ...completeMap(),
      'payments.delete': executor('unexpected'),
    } as unknown as ConfirmableActionExecutorMap;

    expect(() => createConfirmableActionRegistry(extra)).toThrow(
      'ConfirmableActionRegistry 只能映射已批准动作',
    );
  });

  it('复制并冻结映射，构造后的外部修改不能替换 executor', () => {
    const source = completeMap();
    const original = source['students.updateStatus'];
    const registry = createConfirmableActionRegistry(source);
    const mutableSource = source as Record<string, ConfirmableActionExecutor>;

    mutableSource['students.updateStatus'] = executor('replacement');

    expect(registry.get('students.updateStatus')).toEqual({ ok: true, value: original });
    expect(Object.isFrozen(registry)).toBe(true);
  });
});
