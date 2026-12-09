import { describe, expect, it } from 'vitest';
import { toAgentTurnDtos } from '../../../src/app/routes/conversation-response.js';
import type { ConversationTurnData } from '../../../src/features/conversation/index.js';

const baseTurn: ConversationTurnData = {
  id: 'turn-1', conversationId: 'conversation-1', teacherId: 'teacher-1', role: 'user',
  content: 'legacy message', toolCalls: null, toolResults: null, audioFileRef: null,
  createdAt: new Date('2026-09-15T00:00:00.000Z'),
};

describe('A01 conversation turn association compatibility', () => {
  it('keeps legacy turns readable with nullable runtime fields', () => {
    const [dto] = toAgentTurnDtos([baseTurn]);
    expect(dto).toMatchObject({ taskId: null, executionId: null, seq: null, eventKind: null });
    expect(dto).toMatchObject({ id: 'turn-1', conversationId: 'conversation-1', kind: 'user', content: 'legacy message' });
  });

  it('projects task and execution receipt associations on new turns', () => {
    const [dto] = toAgentTurnDtos([{
      ...baseTurn,
      id: 'turn-2',
      content: 'runtime message',
      taskId: 'task-1',
      executionId: 'execution-1',
      seq: 7,
      eventKind: 'message_received',
    }]);
    expect(dto).toMatchObject({
      taskId: 'task-1', executionId: 'execution-1', seq: 7, eventKind: 'message_received',
      content: 'runtime message',
    });
  });

  it('renders persisted confirmation receipts as readable results without an orphan tool call', () => {
    const summary = `已完成登记。\n${'已保存课次，学员出勤与课时已核对。\n'.repeat(7)}最后一名学员剩余 -10 次。`;
    const [dto] = toAgentTurnDtos([{
      ...baseTurn,
      id: 'turn-confirmation-result',
      role: 'tool',
      content: summary,
      eventKind: 'pending_action_confirmation_result',
      toolResults: { version: 1, pendingActionId: 'private-action-id', result: { summary, references: [
        { type: 'Student', id: 'student/private-id' },
        { type: 'Schedule', id: 'schedule-private-id' },
        { type: 'Lesson', id: 'lesson-private-id' },
        { type: 'Payment', id: 'payment-private-id' },
        { type: 'Memo', id: 'memo-private-id' },
        { type: 'ParentFeedback', id: 'feedback-private-id' },
        { type: 'StudentRecord', id: 'record-private-id' },
        { type: 'InternalAction', id: 'unsupported-private-id' },
      ] } },
    }]);
    expect(dto).toMatchObject({
      kind: 'tool', toolName: 'confirmation.result', displayName: '确认操作结果',
      sideEffect: 'read', status: 'success', resultSummary: summary,
      inputSummary: { pendingActionId: 'private-action-id' },
      references: [
        { type: 'Student', id: 'student/private-id', label: '查看学生', route: 'students/student%2Fprivate-id' },
        { type: 'Schedule', id: 'schedule-private-id', label: '打开课程安排', route: 'schedules' },
        { type: 'Lesson', id: 'lesson-private-id', label: '打开课程安排', route: 'schedules' },
        { type: 'Payment', id: 'payment-private-id', label: '打开缴费记录', route: 'finance' },
        { type: 'Memo', id: 'memo-private-id', label: '打开今日工作台', route: 'today' },
        { type: 'ParentFeedback', id: 'feedback-private-id', label: '查看家长反馈草稿', route: 'feedback' },
        { type: 'StudentRecord', id: 'record-private-id', label: '查看教学记录', route: 'students' },
      ],
      eventKind: 'pending_action_confirmation_result',
    });
    expect(dto).not.toHaveProperty('toolResults');
    expect(dto).not.toHaveProperty('pendingActionId');
  });

  it('keeps error-turn execution fallback while preferring the persisted association', () => {
    const [legacy] = toAgentTurnDtos([{
      ...baseTurn,
      id: 'turn-error-legacy',
      role: 'error',
      content: '旧错误',
      toolResults: { executionId: 'legacy-execution', error: { code: 'INTERNAL_ERROR', message: '旧错误' } },
    }]);
    expect(legacy).toMatchObject({ kind: 'error', executionId: 'legacy-execution', taskId: null });

    const [associated] = toAgentTurnDtos([{
      ...baseTurn,
      id: 'turn-error-associated',
      role: 'error',
      content: '新错误',
      executionId: 'persisted-execution',
      taskId: 'task-1',
      seq: 8,
      eventKind: 'task_error',
      toolResults: { executionId: 'legacy-execution', error: { code: 'INTERNAL_ERROR', message: '新错误' } },
    }]);
    expect(associated).toMatchObject({ kind: 'error', executionId: 'persisted-execution', taskId: 'task-1', seq: 8, eventKind: 'task_error' });
  });
});
