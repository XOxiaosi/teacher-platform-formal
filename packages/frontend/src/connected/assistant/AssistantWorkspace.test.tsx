import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AssistantWorkspace } from './AssistantWorkspace';
import { clearAssistantDrafts } from './drafts';
import { deferred, detail, makeTransport, userTurn } from './assistant-test-support';
import type { ConfirmationTurnDto } from '../../api/conversations';
import { ACTIVE_CONVERSATION_POLL_INTERVAL_MS, conversationPollIntervalMs, IDLE_CONVERSATION_POLL_INTERVAL_MS } from './useConversation';

const api = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn(), turns: vi.fn(), confirm: vi.fn(), cancel: vi.fn() }));
vi.mock('../../api/conversations', () => ({
  listConversations: api.list, getConversation: api.detail, listConversationTurns: api.turns,
  confirmPendingAction: api.confirm, cancelPendingAction: api.cancel,
}));

beforeEach(() => {
  vi.clearAllMocks(); sessionStorage.clear(); clearAssistantDrafts('teacher-a');
  api.list.mockResolvedValue({ items: [detail('persistent')], nextCursor: null });
  api.detail.mockImplementation((_teacher: string, id: string) => Promise.resolve({ conversation: detail(id) }));
  api.turns.mockResolvedValue({ items: [], previousCursor: null });
  api.confirm.mockResolvedValue({ pendingAction: { id: 'synthetic-action', status: 'consumed' }, result: { summary: '合成课表回执：课程已成功保存。', references: [] } });
});

function proposal(): ConfirmationTurnDto {
  return {
    id: 'synthetic-confirmation', conversationId: 'persistent', kind: 'confirmation', actionId: 'synthetic-action',
    actionName: 'scheduling.create', target: { type: 'Schedule', id: 'synthetic-schedule' }, beforeSummary: null,
    afterSummary: '周三 19:00 安排一节数学课（合成内容）。', parameterSummary: {}, status: 'pending',
    expiresAt: '2099-09-19T12:00:00Z', actionToken: 'synthetic-token', error: null, createdAt: '2026-09-19T12:00:00Z',
  };
}

describe('persistent assistant chat', () => {
  it('polls quickly only while a task is actively processing', () => {
    expect(conversationPollIntervalMs([{ id: 'queued', status: 'queued', summary: '' }])).toBe(ACTIVE_CONVERSATION_POLL_INTERVAL_MS);
    expect(conversationPollIntervalMs([{ id: 'running', status: 'running', summary: '' }])).toBe(ACTIVE_CONVERSATION_POLL_INTERVAL_MS);
    expect(conversationPollIntervalMs([{ id: 'confirm', status: 'waiting_confirmation', summary: '' }])).toBe(IDLE_CONVERSATION_POLL_INTERVAL_MS);
    expect(conversationPollIntervalMs([{ id: 'done', status: 'succeeded', summary: '' }])).toBe(IDLE_CONVERSATION_POLL_INTERVAL_MS);
    expect(conversationPollIntervalMs([])).toBe(IDLE_CONVERSATION_POLL_INTERVAL_MS);
  });

  it('does not reload the whole workspace for historical completed tasks', async () => {
    const transport = makeTransport();
    transport.getTasks.mockResolvedValue([
      { id: 'historical-one', status: 'succeeded', summary: '已完成', version: 1 },
      { id: 'historical-two', status: 'failed', summary: '未完成', version: 1 },
    ]);
    const refreshWorkspace = vi.fn().mockResolvedValue(undefined);
    render(<AssistantWorkspace teacherId="teacher-a" transport={transport} onWorkspaceRefresh={refreshWorkspace} />);
    await screen.findByLabelText('交给教学助手的工作');
    await waitFor(() => expect(transport.getTasks).toHaveBeenCalled());
    await act(async () => Promise.resolve());
    expect(refreshWorkspace).not.toHaveBeenCalled();
  });

  it('reloads the workspace once when a newly accepted task completes', async () => {
    const transport = makeTransport();
    const historical = { id: 'historical', status: 'succeeded' as const, summary: '旧任务', version: 1 };
    const completed = { id: 'new-task', status: 'succeeded' as const, summary: '新任务', version: 1 };
    transport.getTasks.mockResolvedValueOnce([historical]).mockResolvedValue([completed, historical]);
    transport.sendMessage.mockResolvedValue({ accepted: true, task: completed });
    const refreshWorkspace = vi.fn().mockResolvedValue(undefined);
    render(<AssistantWorkspace teacherId="teacher-a" transport={transport} onWorkspaceRefresh={refreshWorkspace} />);
    const composer = await screen.findByLabelText('交给教学助手的工作');
    await waitFor(() => expect(transport.getTasks).toHaveBeenCalledTimes(1));
    expect(refreshWorkspace).not.toHaveBeenCalled();
    fireEvent.change(composer, { target: { value: '合成的新任务' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(transport.sendMessage).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(refreshWorkspace).toHaveBeenCalledTimes(1));
  });

  it('restores the whole saved conversation, deduplicates repeated server turns, and exposes no management or internal process UI', async () => {
    const transport = makeTransport();
    api.turns.mockResolvedValue({ items: [
      userTurn('synthetic-user', '这是一条合成的教师消息', 'persistent'),
      { id: 'synthetic-answer', conversationId: 'persistent', kind: 'assistant', content: '这是对应的合成助手回复。', createdAt: '2026-09-15T12:01:00Z', references: [] },
      { id: 'synthetic-tool', conversationId: 'persistent', kind: 'tool', toolCallId: 'call', toolName: 'secret.internal', displayName: '内部工具调用', sideEffect: 'read', status: 'success', inputSummary: {}, resultSummary: '不应展示的内部处理结果', references: [], error: null, createdAt: '2026-09-15T12:02:00Z' },
      { id: 'synthetic-prepare', conversationId: 'persistent', kind: 'tool', toolCallId: 'prepare-call', toolName: 'students.create.prepare', displayName: '准备登记', sideEffect: 'create', status: 'success', inputSummary: {}, resultSummary: '工具返回：内部待确认载荷', references: [], error: null, createdAt: '2026-09-15T12:02:01Z' },
      { id: 'synthetic-outcome', conversationId: 'persistent', kind: 'tool', toolCallId: 'write-call', toolName: 'students.create', displayName: '新增学生', sideEffect: 'create', status: 'success', inputSummary: {}, resultSummary: '合成资料已保存：1 条学生记录。', references: [], error: null, createdAt: '2026-09-15T12:03:00Z' },
      { id: 'synthetic-confirmation-outcome', conversationId: 'persistent', kind: 'tool', toolCallId: '', toolName: 'confirmation.result', displayName: '确认操作结果', eventKind: 'pending_action_confirmation_result', sideEffect: 'read', status: 'success', inputSummary: {}, resultSummary: '确认的排期已经保存。', references: [], error: null, createdAt: '2026-09-15T12:04:00Z' },
    ], previousCursor: null });
    const view = render(<AssistantWorkspace teacherId="teacher-a" transport={transport} />);
    expect(await screen.findByText('这是一条合成的教师消息')).toBeInTheDocument();
    expect(await screen.findByText('这是对应的合成助手回复。')).toBeInTheDocument();
    expect(screen.queryByText('不应展示的内部处理结果')).not.toBeInTheDocument();
    expect(screen.queryByText('工具返回：内部待确认载荷')).not.toBeInTheDocument();
    expect(screen.queryByText('内部工具调用')).not.toBeInTheDocument();
    expect(screen.getByText('合成资料已保存：1 条学生记录。')).toBeInTheDocument();
    expect(screen.getByText('确认的排期已经保存。')).toBeInTheDocument();
    expect(screen.queryByText('新增学生')).not.toBeInTheDocument();
    expect(screen.queryByText('我', { exact: true })).not.toBeInTheDocument();
    expect(screen.queryByText(/思考|处理过程|已处理|未完成/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /新建|历史|归档/ })).not.toBeInTheDocument();
    view.unmount();
    render(<AssistantWorkspace teacherId="teacher-a" transport={transport} />);
    expect(await screen.findByText('这是一条合成的教师消息')).toBeInTheDocument();
    expect(screen.getAllByText('这是一条合成的教师消息')).toHaveLength(1);
    expect(screen.getAllByText('这是对应的合成助手回复。')).toHaveLength(1);
    expect(screen.getAllByText('合成资料已保存：1 条学生记录。')).toHaveLength(1);
    expect(transport.sendMessage).not.toHaveBeenCalled();
    expect('createConversation' in transport).toBe(false);
  });

  it('requires confirmation before showing completion and displays the actual save receipt', async () => {
    const receipt = deferred<{ pendingAction: { id: string; status: string }; result: { summary: string; references: [] } }>();
    api.confirm.mockReturnValue(receipt.promise);
    api.turns.mockResolvedValue({ items: [proposal()], previousCursor: null });
    render(<AssistantWorkspace teacherId="teacher-a" />);
    expect(await screen.findByText('周三 19:00 安排一节数学课（合成内容）。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '确认' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '修改' })).toBeInTheDocument();
    expect(screen.queryByText(/合成课表回执/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认' }));
    await waitFor(() => expect(api.confirm).toHaveBeenCalledWith('teacher-a', 'synthetic-action', 'synthetic-token'));
    expect(screen.getByRole('button', { name: '正在保存…' })).toBeDisabled();
    expect(screen.queryByText(/合成课表回执/)).not.toBeInTheDocument();
    await act(async () => receipt.resolve({ pendingAction: { id: 'synthetic-action', status: 'consumed' }, result: { summary: '合成课表回执：课程已成功保存。', references: [] } }));
    expect(await screen.findByText('合成课表回执：课程已成功保存。')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认' })).not.toBeInTheDocument();
  });

  it('uses the matching intent card instead of the historical preparation reply on reload', async () => {
    const content = '已整理好，请核对意图后确认。尚未保存。';
    const reply = { id: 'intent-reply', conversationId: 'persistent', kind: 'assistant', content,
      executionId: 'confirmed-execution', createdAt: '2026-09-19T12:01:00Z', references: [] };
    api.turns.mockResolvedValue({ items: [
      { ...proposal(), actionName: 'assistant.intent', executionId: reply.executionId, status: 'consumed', actionToken: null },
      reply,
      { ...reply, id: 'other-reply', executionId: 'other-execution', createdAt: '2026-09-19T12:02:00Z' },
    ], previousCursor: null });
    render(<AssistantWorkspace teacherId="teacher-a" transport={makeTransport()} />);
    expect(await screen.findByText('操作已完成')).toBeInTheDocument();
    expect(screen.getAllByText(content)).toHaveLength(1);
  });

  it('uses a saved receipt instead of repeating its completed confirmation card', async () => {
    const saved = { ...proposal(), status: 'consumed', actionToken: null };
    api.turns.mockResolvedValue({ items: [saved, {
      id: 'payment-result', conversationId: saved.conversationId, kind: 'tool', status: 'success',
      sideEffect: 'create', eventKind: 'pending_action_confirmation_result', toolName: 'confirmation.result',
      error: null, references: [], inputSummary: { pendingActionId: saved.actionId }, resultSummary: '课程已保存。',
      createdAt: '2026-09-19T12:00:01Z',
    }], previousCursor: null });
    render(<AssistantWorkspace teacherId="teacher-a" transport={makeTransport()} />);
    expect(await screen.findByText('课程已保存。')).toBeInTheDocument();
    expect(screen.queryByText(saved.afterSummary)).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: '本次对话成果' })).not.toBeInTheDocument();
  });

  it('waits for the new small-group backfill card before offering confirmation again', async () => {
    const transport = makeTransport();
    const task = { id: 'updated-task', executionId: 'updated-execution', status: 'waiting_confirmation' as const, summary: '' };
    const accepted = deferred<{ accepted: true; task: typeof task }>();
    transport.sendMessage.mockReturnValue(accepted.promise);
    const original: ConfirmationTurnDto = { ...proposal(), actionName: 'assistant.intent', afterSummary: '补录 15 堂',
      executionId: 'previous-execution', parameterSummary: { toolName: 'lessons.backfillGroupComplete.prepare' } };
    const updated: ConfirmationTurnDto = { ...original, id: 'updated-card', actionId: 'updated-action',
      actionToken: 'updated-token', executionId: task.executionId, afterSummary: '补录 10 堂' };
    api.turns.mockResolvedValue({ items: [original], previousCursor: null });
    render(<AssistantWorkspace teacherId="teacher-a" transport={transport} />);
    expect(await screen.findByRole('button', { name: '确认并执行' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('交给教学助手的工作'), { target: { value: '先只补到十月三十一日' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    expect(await screen.findByText('正在处理你刚发的消息，等更新后再核对。')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认并执行' })).not.toBeInTheDocument();
    api.turns.mockResolvedValue({ items: [
      { ...original, status: 'cancelled', actionToken: null },
      { ...updated, id: 'trial-card', actionId: 'trial-action', status: 'cancelled', actionToken: null, afterSummary: '试办 1 堂' },
      { ...updated, id: 'repeated-card-projection' },
      updated,
    ], previousCursor: null });
    api.confirm.mockResolvedValue({ pendingAction: { id: updated.actionId, status: 'consumed' }, result: { summary: '已补录 10 堂' } });
    await act(async () => accepted.resolve({ accepted: true, task }));
    const confirm = await screen.findByRole('button', { name: '确认并执行' });
    expect(screen.queryByText('试办 1 堂')).not.toBeInTheDocument();
    expect(screen.getAllByText('补录 10 堂')).toHaveLength(1);
    fireEvent.click(confirm);
    expect(api.confirm).toHaveBeenCalledWith('teacher-a', updated.actionId, updated.actionToken);
    expect(await screen.findByText('已补录 10 堂')).toBeInTheDocument();
  });

  it.each([
    ['scheduling.rule.setEnabled', 'RecurrenceRule', '#/schedules', '查看课表'],
    ['materials.candidate.update', 'CaptureCandidate', '#/captures', '查看待核对材料'],
    ['teacher.preferences.update', 'TeacherPreference', '#/settings/studio', '查看教学偏好'],
    ['scheduling.complete', 'Schedule', '#/schedules', '核对出勤与课时'],
    ['lessons.correctStatus', 'Lesson', '#/schedules', '核对出勤与课时'],
    ['communications.create', 'Student', '#/students/student-communication-target', '查看家长沟通记录'],
  ] as const)('confirms %s through the existing request and opens its real readback page', async (actionName, targetType, href, linkLabel) => {
    const pending = { ...proposal(), actionName, target: { type: targetType, id: 'student-communication-target' } } as ConfirmationTurnDto;
    api.turns.mockResolvedValue({ items: [pending], previousCursor: null });
    api.confirm.mockResolvedValue({
      pendingAction: { id: pending.actionId, status: 'consumed' },
      result: { summary: '合成回执：已保存。', references: [] },
    });
    render(<AssistantWorkspace teacherId="teacher-a" />);
    expect(await screen.findByText(pending.afterSummary)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认' }));
    await waitFor(() => expect(api.confirm).toHaveBeenCalledWith('teacher-a', pending.actionId, pending.actionToken));
    expect(await screen.findByText('合成回执：已保存。')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: linkLabel })).toHaveAttribute('href', href);
    expect(document.body.textContent).not.toContain('student-communication-target');
    expect(document.body.textContent).not.toContain('synthetic-token');
  });

  it('leaves an unconfirmed proposal available when saving fails', async () => {
    api.turns.mockResolvedValue({ items: [proposal()], previousCursor: null });
    api.confirm.mockRejectedValueOnce(new Error('synthetic confirmation failure'));
    render(<AssistantWorkspace teacherId="teacher-a" />);
    await screen.findByText('周三 19:00 安排一节数学课（合成内容）。');
    fireEvent.click(screen.getByRole('button', { name: '确认' }));
    expect((await screen.findByText('尚未核实本次操作结果，请刷新核对；重复确认不会重复保存。')).closest('[role="alert"]')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '确认' })).toBeEnabled();
    expect(screen.queryByText(/已保存/)).not.toBeInTheDocument();
  });

  it('keeps one sent request while refreshing and shows only a concise send error', async () => {
    const transport = makeTransport();
    transport.sendMessage.mockRejectedValue(new Error('private internal exception'));
    render(<AssistantWorkspace teacherId="teacher-a" transport={transport} />);
    const composer = await screen.findByLabelText('交给教学助手的工作');
    fireEvent.change(composer, { target: { value: '合成发送失败场景' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/接收|发送/);
    expect(screen.queryByText('private internal exception')).not.toBeInTheDocument();
    expect(transport.sendMessage).toHaveBeenCalledTimes(1);
  });
});
