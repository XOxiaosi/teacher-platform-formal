import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AssistantWorkspace } from './AssistantWorkspace';
import { TurnContent } from './TurnContent';
import { deferred, detail } from './assistant-test-support';
import { ApiError } from '../../api/client';
import type { ConfirmationTurnDto } from '../../api/conversations';

const api = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn(), turns: vi.fn(), confirm: vi.fn(), cancel: vi.fn(), get: vi.fn() }));
vi.mock('../../api/conversations', () => ({ listConversations: api.list, getConversation: api.detail,
  listConversationTurns: api.turns, confirmPendingAction: api.confirm, cancelPendingAction: api.cancel, getPendingAction: api.get }));
const proposal = (): ConfirmationTurnDto => ({ id: 'intent-turn', conversationId: 'persistent', kind: 'confirmation',
  actionId: 'intent-v1', actionName: 'assistant.intent', target: { type: 'TeacherPreference', id: 'teacher-a' },
  beforeSummary: null, afterSummary: '为林安建档并安排周日16:00–18:00课程。\n完整内容：\n学生姓名：林安\n年级：高三\n备注：第一行 | 第二行\n最后一项：不登记缴费',
  parameterSummary: {}, status: 'pending', expiresAt: '2099-01-01T00:00:00Z', actionToken: 'intent-v1-token', error: null,
  createdAt: '2026-10-09T00:00:00Z' });
beforeEach(() => {
  vi.clearAllMocks(); sessionStorage.clear();
  api.list.mockResolvedValue({ items: [detail('persistent')], nextCursor: null });
  api.detail.mockResolvedValue({ conversation: detail('persistent') });
  api.turns.mockResolvedValue({ items: [proposal()], previousCursor: null });
});
describe('AI intent confirmation presentation', () => {
  it('shows every line verbatim and executes only the exact reviewed intent after clicking', async () => {
    const response = deferred<unknown>(); api.confirm.mockReturnValue(response.promise);
    render(<AssistantWorkspace teacherId="teacher-a" />);
    const button = await screen.findByRole('button', { name: '确认并执行' });
    expect(screen.getByLabelText('本次执行意图与内容').textContent).toBe(proposal().afterSummary);
    expect(api.confirm).not.toHaveBeenCalled();
    fireEvent.click(button); fireEvent.click(button);
    expect(api.confirm).toHaveBeenCalledExactlyOnceWith('teacher-a', 'intent-v1', 'intent-v1-token');
    expect(screen.getByRole('button', { name: '正在执行…' })).toBeDisabled();
    expect(screen.queryByText('操作已完成')).not.toBeInTheDocument();
    await act(async () => response.resolve({ pendingAction: { id: 'intent-v1', status: 'consumed' }, result: { summary: '已保存林安的档案与周课。', references: [] } }));
    expect(await screen.findByText('已保存林安的档案与周课。')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '操作已完成' })).toBeInTheDocument();
  });
  it('shows the actual validation failure and keeps modification available without claiming saved', async () => {
    api.confirm.mockRejectedValue(new ApiError({ code: 'VALIDATION_ERROR', message: '请补充学生年级（1 至 40 字）', field: 'grade' }, 400));
    render(<AssistantWorkspace teacherId="teacher-a" />);
    fireEvent.click(await screen.findByRole('button', { name: '确认并执行' }));
    expect((await screen.findByText('尚未保存：请补充学生年级（1 至 40 字）。请修改意图后再确认。')).closest('[role="alert"]')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '修改' })).toBeEnabled();
    expect(screen.queryByText('操作已完成')).not.toBeInTheDocument();
  });
  it('does not turn an accepted-but-unconsumed response into a completed execution', async () => {
    api.confirm.mockResolvedValue({ pendingAction: { id: 'intent-v1', status: 'pending' } });
    render(<AssistantWorkspace teacherId="teacher-a" />);
    fireEvent.click(await screen.findByRole('button', { name: '确认并执行' }));
    await screen.findByText('尚未核实本次操作结果，请刷新核对；重复确认不会重复保存。');
    expect(screen.queryByText('操作已完成')).not.toBeInTheDocument();
  });
  it('cancels the bound revision before offering a modification', async () => {
    api.cancel.mockResolvedValue({ pendingAction: { id: 'intent-v1', status: 'cancelled' } });
    render(<AssistantWorkspace teacherId="teacher-a" />);
    fireEvent.click(await screen.findByRole('button', { name: '修改' }));
    await waitFor(() => expect(api.cancel).toHaveBeenCalledExactlyOnceWith('teacher-a', 'intent-v1'));
    await screen.findByText('该操作已取消。不会写入资料。');
    expect(api.confirm).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '确认并执行' })).not.toBeInTheDocument();
  });
  it.each(['cancelled', 'expired', 'running'] as const)('does not offer confirmation in %s state', status => {
    render(<TurnContent turn={{ ...proposal(), status, actionToken: null }} />);
    expect(screen.queryByRole('button', { name: '确认并执行' })).not.toBeInTheDocument();
  });
});
