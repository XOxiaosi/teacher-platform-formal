import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectedWorkspace } from './ConnectedWorkspace';
import { createDemoData } from '../preview/data';

const mock = vi.hoisted(() => ({ load: vi.fn(), command: vi.fn() }));
vi.mock('../app/teacher-context', () => ({ useAuth: () => ({ teacherId: 'delete-test-teacher', email: 'delete@example.test', logout: vi.fn() }) }));
vi.mock('./workspace-api', () => ({ loadWorkspace: mock.load, schedulingCommand: mock.command, workspaceCommand: vi.fn() }));
vi.mock('../api/teaching-tasks', () => ({ getTeachingRuntimeAvailability: vi.fn().mockResolvedValue({ runtimeAvailability: 'unavailable' }) }));
vi.mock('./assistant', () => ({ AssistantWorkspace: () => null }));
const version = '2026-10-29T00:00:00.000Z';
function snapshot() {
  const data = createDemoData();
  data.schedules = [{ ...data.schedules[0], version }]; data.recurrenceRules = [];
  return { data, studentVersions: {}, feedbackVersions: {}, memoVersions: {}, preferenceVersion: null };
}
beforeEach(() => { vi.clearAllMocks(); location.hash = '#/schedules'; mock.load.mockResolvedValue(snapshot()); });

describe('connected course deletion request and readback', () => {
  it('retains the request key after a lost reply and then reports the saved receipt', async () => {
    mock.command.mockRejectedValueOnce(new Error('回执未收到')).mockResolvedValue({ summary: '已删除 1 堂课程；李雨桐已退回 1 次，剩余 7 次。' });
    render(<ConnectedWorkspace />);
    await screen.findByRole('heading', { name: '日程安排' });
    fireEvent.click(screen.getByRole('button', { name: /查看 09:00 至 10:30/ }));
    fireEvent.click(screen.getByRole('button', { name: '删除课程' }));
    await screen.findByText('回执未收到');
    expect(mock.load).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '删除课程' }));
    await screen.findByText('已删除 1 堂课程；李雨桐已退回 1 次，剩余 7 次。');
    expect(mock.command).toHaveBeenCalledTimes(2);
    expect(mock.command.mock.calls[0][0]).toEqual({ kind: 'delete-completed', before: { id: 'sc1', version }, clientRequestId: expect.any(String) });
    expect(mock.command.mock.calls[1][0]).toEqual(mock.command.mock.calls[0][0]);
    expect(mock.load).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('reports the successful deletion even if refreshing the workspace fails', async () => {
    mock.load.mockResolvedValueOnce(snapshot()).mockRejectedValue(new Error('读取失败'));
    mock.command.mockResolvedValue({ summary: '课程已删除，实际退回 1 次。' });
    render(<ConnectedWorkspace />);
    await screen.findByRole('heading', { name: '日程安排' });
    fireEvent.click(screen.getByRole('button', { name: /查看 09:00 至 10:30/ }));
    fireEvent.click(screen.getByRole('button', { name: '删除课程' }));
    await screen.findByText('课程已删除，实际退回 1 次。');
    expect(screen.getByRole('alert')).toHaveTextContent('操作已保存，但最新资料加载失败');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});
