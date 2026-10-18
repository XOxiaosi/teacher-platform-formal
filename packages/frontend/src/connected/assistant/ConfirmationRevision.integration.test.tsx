import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AssistantWorkspace } from './AssistantWorkspace';
import { clearAssistantDrafts } from './drafts';
import { deferred, detail, makeTransport } from './assistant-test-support';
import type { ConfirmationTurnDto } from '../../api/conversations';
// Test-only cross-layer contract: the actual sent composer text must retain the
// original teacher-authorized intake scope without trusting card/assistant text.
import { assessTeachingRequest } from '../../../../backend/src/app/teaching-runtime/teaching-request-policy';

const api = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn(), turns: vi.fn(), confirm: vi.fn(), cancel: vi.fn(), get: vi.fn() }));
vi.mock('../../api/conversations', () => ({
  listConversations: api.list, getConversation: api.detail, listConversationTurns: api.turns,
  getPendingAction: api.get, confirmPendingAction: api.confirm, cancelPendingAction: api.cancel,
}));

beforeEach(() => {
  vi.clearAllMocks(); sessionStorage.clear(); clearAssistantDrafts('teacher-a');
  api.list.mockResolvedValue({ items: [detail('persistent')], nextCursor: null });
  api.detail.mockResolvedValue({ conversation: detail('persistent') });
  api.turns.mockResolvedValue({ items: [], previousCursor: null });
  api.confirm.mockResolvedValue({ pendingAction: { id: 'action-1', status: 'consumed' }, result: { summary: '全部已保存，小a剩余7次，小吧剩余13次。' } });
  api.cancel.mockResolvedValue({ pendingAction: { id: 'synthetic-action', status: 'cancelled' } });
  api.get.mockResolvedValue({ pendingAction: { id: 'synthetic-action', status: 'pending' } });
});

function intakeProposal(): ConfirmationTurnDto {
  return {
    ...proposal(), actionName: 'students.intake', target: { type: 'Student', id: 'intake:synthetic-only' },
    afterSummary: '## 学生与缴费\n\n- 小a，高二，9月15日缴费2600元购10次。\n- 小吧，高二，9月15日缴费3900元购15次。\n\n## 周课与历史\n\n- 每周六14–16点共同上课；历史小a3次，小吧2次，各次扣1。\n\n## 余额\n\n- 小a剩余7次，小吧剩余13次。',
  };
}

describe('complete intake confirmation in the real workspace shell', () => {
  it('makes no write before one explicit confirm and keeps the saved receipt after remount', async () => {
    const pending = intakeProposal();
    api.turns.mockResolvedValue({ items: [pending], previousCursor: null });
    const view = render(<AssistantWorkspace teacherId="teacher-a" />);
    await screen.findByRole('button', { name: /^确认$/ });
    expect(api.confirm).not.toHaveBeenCalled(); expect(api.cancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^确认$/ }));
    await screen.findByText('全部已保存，小a剩余7次，小吧剩余13次。');
    expect(api.confirm).toHaveBeenCalledExactlyOnceWith('teacher-a', pending.actionId, pending.actionToken);
    expect(screen.queryByRole('button', { name: /^确认$/ })).not.toBeInTheDocument();
    api.turns.mockResolvedValue({ items: [{ ...pending, status: 'consumed', actionToken: null }], previousCursor: null });
    view.unmount();
    render(<AssistantWorkspace teacherId="teacher-a" />);
    await screen.findByText(/本次完整安排已保存。/);
    expect(screen.queryByRole('heading', { name: '变更已保存' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^确认$/ })).not.toBeInTheDocument();
    expect(api.confirm).toHaveBeenCalledTimes(1);
  });

  it('cancels the whole draft once and never confirms while cancellation is in flight', async () => {
    const pending = intakeProposal();
    const cancellation = deferred<{ pendingAction: { id: string; status: string } }>();
    api.turns.mockResolvedValue({ items: [pending], previousCursor: null });
    api.cancel.mockReturnValue(cancellation.promise);
    render(<AssistantWorkspace teacherId="teacher-a" />);
    const cancel = await screen.findByRole('button', { name: '取消' });
    fireEvent.click(cancel); fireEvent.click(cancel);
    fireEvent.click(screen.getByRole('button', { name: /^确认$/ }));
    expect(screen.getByRole('button', { name: '正在取消…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '修改' })).toBeDisabled();
    expect(api.cancel).toHaveBeenCalledExactlyOnceWith('teacher-a', pending.actionId);
    expect(api.confirm).not.toHaveBeenCalled();
    await act(async () => cancellation.resolve({ pendingAction: { id: pending.actionId, status: 'cancelled' } }));
    await screen.findByText('该操作已取消。不会写入资料。');
    expect(screen.queryByRole('button', { name: /^确认$/ })).not.toBeInTheDocument();
    expect((screen.getByLabelText('交给教学助手的工作') as HTMLTextAreaElement).value).toBe('');
    expect(api.confirm).not.toHaveBeenCalled();
  });

  it('reads back an interrupted cancellation and does not restore a cancelled confirm button', async () => {
    api.turns.mockResolvedValue({ items: [intakeProposal()], previousCursor: null });
    api.cancel.mockRejectedValue(new Error('lost cancellation receipt'));
    api.get.mockResolvedValue({ pendingAction: { id: 'action-1', status: 'cancelled' } });
    render(<AssistantWorkspace teacherId="teacher-a" />);
    fireEvent.click(await screen.findByRole('button', { name: '取消' }));
    await screen.findByText('该操作已取消。不会写入资料。');
    expect(api.get).toHaveBeenCalledExactlyOnceWith('teacher-a', 'action-1');
    expect(screen.queryByRole('button', { name: /^确认$/ })).not.toBeInTheDocument();
    expect(api.confirm).not.toHaveBeenCalled();
  });

  it('does not claim cancellation when both cancellation and readback fail', async () => {
    api.turns.mockResolvedValue({ items: [intakeProposal()], previousCursor: null });
    api.cancel.mockRejectedValue(new Error('lost connection'));
    api.get.mockRejectedValue(new Error('readback unavailable'));
    render(<AssistantWorkspace teacherId="teacher-a" />);
    fireEvent.click(await screen.findByRole('button', { name: '取消' }));
    await screen.findByText('尚未核实本次操作结果，请刷新核对；重复确认不会重复保存。');
    expect(screen.queryByText('该操作已取消。不会写入资料。')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '取消' })).toBeEnabled();
    expect(api.confirm).not.toHaveBeenCalled();
  });

  it('invalidates the whole draft then sends a revision prefix accepted by the actual intake policy', async () => {
    const pending = intakeProposal();
    const transport = makeTransport();
    api.turns.mockResolvedValue({ items: [pending], previousCursor: null });
    render(<AssistantWorkspace teacherId="teacher-a" transport={transport} />);
    fireEvent.click(await screen.findByRole('button', { name: '修改' }));
    await screen.findByText('该操作已取消。不会写入资料。');
    const composer = screen.getByLabelText('交给教学助手的工作') as HTMLTextAreaElement;
    await waitFor(() => expect(composer.value).toBe('修改刚才完整安排：\n'));
    expect(composer.value).not.toContain(pending.afterSummary);
    expect(screen.queryByRole('button', { name: /^确认$/ })).not.toBeInTheDocument();
    expect(api.cancel).toHaveBeenCalledExactlyOnceWith('teacher-a', pending.actionId);
    expect(api.confirm).not.toHaveBeenCalled();
    const message = `${composer.value}两笔付款日改成2026-09-14`;
    fireEvent.change(composer, { target: { value: message } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(transport.sendMessage).toHaveBeenCalledTimes(1));
    const sent = transport.sendMessage.mock.calls[0]![0].message;
    expect(sent).toBe(message);
    const original = '加两个学生一个小a一个小吧，都是高二新生，每周六下午2-4上课，小a预交十节课，小吧预交了十五节课，小a上了三次课了已经，小吧才上两次课，每次课都是260';
    const policy = assessTeachingRequest(sent, [
      { role: 'user', content: original }, { role: 'assistant', content: pending.afterSummary },
    ]);
    expect(policy.writes).toEqual(['students.intake.prepare']);
    expect(policy.intakeAuthorization).toEqual(assessTeachingRequest(original).intakeAuthorization);
    expect(policy.studentCreateAuthorization).toBeUndefined();
    const noTeacherGrant = assessTeachingRequest(sent, [{ role: 'assistant', content: original }]);
    expect(noTeacherGrant.intakeAuthorization).toBeUndefined();
    expect(noTeacherGrant.writes).not.toContain('students.intake.prepare');
  });
});

function proposal(id = 'proposal-1', actionId = 'action-1'): ConfirmationTurnDto {
  return {
    id, conversationId: 'persistent', kind: 'confirmation', actionId, actionName: 'scheduling.create',
    target: { type: 'Schedule', id: `synthetic-${id}` }, beforeSummary: null, afterSummary: `周三 19:00 安排数学课（${id}）。`,
    parameterSummary: {}, status: 'pending', expiresAt: '2099-09-19T12:00:00Z', actionToken: `token-${id}`,
    error: null, createdAt: '2026-09-19T12:00:00Z',
  };
}

describe('confirmation modification flow', () => {
  it('cancels the proposal before preparing a revision draft', async () => {
    api.turns.mockResolvedValue({ items: [proposal()], previousCursor: null });
    render(<AssistantWorkspace teacherId="teacher-a" />);
    fireEvent.click(await screen.findByRole('button', { name: '修改' }));
    await waitFor(() => expect(api.cancel).toHaveBeenCalledWith('teacher-a', 'action-1'));
    const composer = await screen.findByLabelText('交给教学助手的工作') as HTMLTextAreaElement;
    await waitFor(() => expect(composer.value).toContain('请修改这项安排：'));
    expect(composer.value).toContain('周三 19:00 安排数学课（proposal-1）。');
    expect(screen.getByText('该操作已取消。不会写入资料。')).toBeInTheDocument();
  });

  it('keeps the proposal available when cancellation cannot be verified', async () => {
    api.turns.mockResolvedValue({ items: [proposal()], previousCursor: null });
    api.cancel.mockRejectedValue(new Error('synthetic failure'));
    api.get.mockResolvedValue({ pendingAction: { id: 'action-1', status: 'pending' } });
    render(<AssistantWorkspace teacherId="teacher-a" />);
    fireEvent.click(await screen.findByRole('button', { name: '修改' }));
    expect(await screen.findByText('这项待确认变更尚未撤销，请重试修改。')).toBeInTheDocument();
    expect((screen.getByLabelText('交给教学助手的工作') as HTMLTextAreaElement).value).toBe('');
    expect(screen.getByText('周三 19:00 安排数学课（proposal-1）。')).toBeInTheDocument();
  });

  it('does not replace text already being written in the composer', async () => {
    api.turns.mockResolvedValue({ items: [proposal()], previousCursor: null });
    render(<AssistantWorkspace teacherId="teacher-a" />);
    const composer = await screen.findByLabelText('交给教学助手的工作');
    fireEvent.change(composer, { target: { value: '正在写的其他工作' } });
    fireEvent.click(screen.getByRole('button', { name: '修改' }));
    expect(await screen.findByText('输入框已有未发送内容，请先发送或清空后再修改。')).toBeInTheDocument();
    expect(api.cancel).not.toHaveBeenCalled();
    expect(composer).toHaveValue('正在写的其他工作');
  });

  it('prevents parallel modifications across proposals', async () => {
    const cancellation = deferred<{ pendingAction: { id: string; status: string } }>();
    api.turns.mockResolvedValue({ items: [proposal('first', 'action-first'), proposal('second', 'action-second')], previousCursor: null });
    api.cancel.mockReturnValue(cancellation.promise);
    render(<AssistantWorkspace teacherId="teacher-a" />);
    const buttons = await screen.findAllByRole('button', { name: '修改' });
    fireEvent.click(buttons[0]!);
    await waitFor(() => expect(api.cancel).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: '正在修改…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '修改' })).toBeDisabled();
    await act(async () => cancellation.resolve({ pendingAction: { id: 'action-first', status: 'cancelled' } }));
    await waitFor(() => expect((screen.getByLabelText('交给教学助手的工作') as HTMLTextAreaElement).value).toContain('请修改这项安排：'));
    expect(api.cancel).toHaveBeenCalledTimes(1);
  });
});
