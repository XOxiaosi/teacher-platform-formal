import { render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { AssistantWorkspace } from './AssistantWorkspace';
import { detail } from './assistant-test-support';

const api = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn(), turns: vi.fn(), confirm: vi.fn(), cancel: vi.fn(), get: vi.fn() }));
vi.mock('../../api/conversations', () => ({ listConversations: api.list, getConversation: api.detail,
  listConversationTurns: api.turns, confirmPendingAction: api.confirm, cancelPendingAction: api.cancel, getPendingAction: api.get }));
beforeEach(() => { vi.clearAllMocks(); sessionStorage.clear(); });
it('shows the full saved receipt once with navigation and no second confirmation after loading the conversation', async () => {
  const summary = '已保存 8 堂历史小班课及逐人出勤；合成甲已扣 9 次，剩余 -9 次；合成乙已扣 10 次，剩余 5 次。已存在的相同完课未重复扣课。';
  api.list.mockResolvedValue({ items: [detail('persistent')], nextCursor: null });
  api.detail.mockResolvedValue({ conversation: detail('persistent') });
  const base = { conversationId: 'persistent', executionId: 'execution-a', taskId: 'task-a', createdAt: '2026-10-28T00:00:00Z' };
  api.turns.mockResolvedValue({ items: [
    { ...base, id: 'saved', kind: 'tool', eventKind: 'agent_auto_save_result', toolCallId: 'call-1', toolName: 'lessons.backfillGroupComplete.prepare',
      displayName: '历史课', sideEffect: 'create', status: 'success', inputSummary: {}, resultSummary: summary,
      references: [{ type: 'Schedule', id: 'course-a', label: '打开课程安排', route: 'schedules' }], error: null },
    { ...base, id: 'reply', kind: 'assistant', content: summary, references: [] },
  ], previousCursor: null });
  render(<AssistantWorkspace teacherId="synthetic-direct-teacher" />);
  expect(await screen.findAllByText(summary)).toHaveLength(1);
  expect(screen.getByRole('link', { name: '打开课程安排' })).toHaveAttribute('href', '#/schedules');
  expect(screen.queryByText(/尚未保存/u)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /确认/u })).not.toBeInTheDocument();
  expect(api.confirm).not.toHaveBeenCalled();
});
