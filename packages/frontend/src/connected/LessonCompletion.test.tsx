import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LessonCompletion } from './LessonCompletion';

const mock = vi.hoisted(() => ({ balance: vi.fn() }));
vi.mock('../api/students', () => ({ getStudentBalance: mock.balance }));

const students = [
  { id: 's1', name: '林同学', grade: '初二', balance: 0, notes: [] },
  { id: 's2', name: '周同学', grade: '初三', balance: 0, notes: [] },
];
const schedule = {
  id: 'schedule-1', day: '2026-10-05', start: '09:00', end: '10:30', location: '教室 A',
  participants: ['s1', 's2'], format: '小班' as const, note: '', status: '已排期' as const, version: 'v1', updatedAt: 'v1',
};

beforeEach(() => {
  vi.resetAllMocks();
  mock.balance.mockImplementation(async (_teacherId: string, studentId: string) => ({
    purchased: studentId === 's1' ? 8 : 5,
    attended: 0,
    adjustments: 0,
    remaining: studentId === 's1' ? 8 : 5,
  }));
});

describe('LessonCompletion', () => {
  it('requires explicit per-student attendance and deduction, then verifies saved balances', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    render(<LessonCompletion teacherId="teacher-a" schedule={schedule} students={students} onClose={vi.fn()} onConfirm={onConfirm} />);

    const first = await screen.findByRole('group', { name: '林同学' });
    const second = screen.getByRole('group', { name: '周同学' });
    expect(within(first).getByRole('radio', { name: '出勤' })).not.toBeChecked();
    expect(within(first).getByRole('radio', { name: '缺勤' })).not.toBeChecked();
    expect(screen.getByRole('button', { name: '确认完课并保存' })).toBeDisabled();

    fireEvent.click(within(first).getByRole('radio', { name: '出勤' }));
    fireEvent.change(within(first).getByLabelText('林同学本次扣课次数'), { target: { value: '3' } });
    fireEvent.click(within(second).getByRole('radio', { name: '缺勤' }));
    expect(within(first).getByText(/当前余额 8 次 → 拟扣 3 次 → 确认后 5 次/)).toBeInTheDocument();
    expect(within(second).getByText(/缺勤，本次不扣，确认后仍为 5 次/)).toBeInTheDocument();

    mock.balance.mockImplementation(async (_teacherId: string, studentId: string) => ({
      purchased: studentId === 's1' ? 8 : 5,
      attended: studentId === 's1' ? 3 : 0,
      adjustments: 0,
      remaining: studentId === 's1' ? 5 : 5,
    }));

    fireEvent.click(screen.getByRole('button', { name: '确认完课并保存' }));
    await screen.findByText('完课已保存，当前余额已重新读取。核对上方余额后可关闭。');
    expect(onConfirm).toHaveBeenCalledWith([
      { studentId: 's1', status: 'attended', deductionUnits: 3, expectedBalance: 8 },
      { studentId: 's2', status: 'absent', deductionUnits: 0, expectedBalance: 5 },
    ]);
    expect(mock.balance).toHaveBeenCalledTimes(4);
  });

  it('shows the committed deduction with the reread balance instead of recomputing a negative preview', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const singleStudentSchedule = { ...schedule, participants: ['s1'] };
    mock.balance
      .mockResolvedValueOnce({ purchased: 5, attended: 0, adjustments: 0, remaining: 5 })
      .mockResolvedValueOnce({ purchased: 5, attended: 3, adjustments: 0, remaining: 2 });
    render(<LessonCompletion teacherId="teacher-a" schedule={singleStudentSchedule} students={students} onClose={vi.fn()} onConfirm={onConfirm} />);

    const row = await screen.findByRole('group', { name: '林同学' });
    fireEvent.click(within(row).getByRole('radio', { name: '出勤' }));
    fireEvent.change(within(row).getByLabelText('林同学本次扣课次数'), { target: { value: '3' } });
    expect(within(row).getByText('当前余额 5 次 → 拟扣 3 次 → 确认后 2 次。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认完课并保存' }));

    expect(await within(row).findByText('当前余额 2 次；本次已扣 3 次。')).toBeInTheDocument();
    expect(screen.queryByText(/确认后 -1/)).not.toBeInTheDocument();
    expect(screen.queryByText('余额不足，不能确认这项扣课。')).not.toBeInTheDocument();
    expect(await screen.findByText('完课已保存，当前余额已重新读取。核对上方余额后可关闭。')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认完课并保存' })).not.toBeInTheDocument();
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('keeps a committed save non-resubmittable when readback fails and after rereading succeeds', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const singleStudentSchedule = { ...schedule, participants: ['s1'] };
    mock.balance
      .mockResolvedValueOnce({ purchased: 5, attended: 0, adjustments: 0, remaining: 5 })
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockResolvedValueOnce({ purchased: 5, attended: 3, adjustments: 0, remaining: 2 });
    render(<LessonCompletion teacherId="teacher-a" schedule={singleStudentSchedule} students={students} onClose={vi.fn()} onConfirm={onConfirm} />);

    const row = await screen.findByRole('group', { name: '林同学' });
    fireEvent.click(within(row).getByRole('radio', { name: '出勤' }));
    fireEvent.change(within(row).getByLabelText('林同学本次扣课次数'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: '确认完课并保存' }));

    expect(await within(row).findByText('完课已提交；本次已扣 3 次，当前余额待回读。')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('完课已保存，但余额回读失败');
    expect(screen.queryByText(/确认后 -1/)).not.toBeInTheDocument();
    expect(screen.queryByText('余额不足，不能确认这项扣课。')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认完课并保存' })).not.toBeInTheDocument();
    expect(onConfirm).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '重新读取余额' }));
    expect(await within(row).findByText('当前余额 2 次；本次已扣 3 次。')).toBeInTheDocument();
    expect(await screen.findByText('完课已保存，当前余额已重新读取。核对上方余额后可关闭。')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认完课并保存' })).not.toBeInTheDocument();
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('does not report success or allow resubmission when the committed balance readback differs', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    mock.balance
      .mockResolvedValueOnce({ purchased: 8, attended: 0, adjustments: 0, remaining: 8 })
      .mockResolvedValueOnce({ purchased: 5, attended: 0, adjustments: 0, remaining: 5 })
      .mockResolvedValueOnce({ purchased: 8, attended: 0, adjustments: 0, remaining: 8 })
      .mockResolvedValueOnce({ purchased: 5, attended: 0, adjustments: 0, remaining: 5 });
    render(<LessonCompletion teacherId="teacher-a" schedule={schedule} students={students} onClose={vi.fn()} onConfirm={onConfirm} />);

    const first = await screen.findByRole('group', { name: '林同学' });
    const second = screen.getByRole('group', { name: '周同学' });
    fireEvent.click(within(first).getByRole('radio', { name: '出勤' }));
    fireEvent.change(within(first).getByLabelText('林同学本次扣课次数'), { target: { value: '3' } });
    fireEvent.click(within(second).getByRole('radio', { name: '缺勤' }));
    fireEvent.click(screen.getByRole('button', { name: '确认完课并保存' }));

    const alerts = await screen.findAllByRole('alert');
    expect(alerts.some((alert) => alert.textContent?.includes('余额回读与确认预览不一致'))).toBe(true);
    expect(screen.queryByText('完课已保存，当前余额已重新读取。核对上方余额后可关闭。')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认完课并保存' })).not.toBeInTheDocument();
    expect(onConfirm).toHaveBeenCalledTimes(1);

    mock.balance
      .mockResolvedValueOnce({ purchased: 8, attended: 3, adjustments: 0, remaining: 5 })
      .mockResolvedValueOnce({ purchased: 5, attended: 0, adjustments: 0, remaining: 5 });
    fireEvent.click(screen.getByRole('button', { name: '重新读取余额' }));
    await screen.findByText('完课已保存，当前余额已重新读取。核对上方余额后可关闭。');
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
  });
});
