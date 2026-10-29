import { fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { createDemoData, type DemoData } from './data';
import type { PreviewActions } from './PreviewApp';
import { NewScheduleForm, RuleEditor } from './ScheduleForm';
import { SchedulesPage } from './SchedulePage';

function setup(overrides: Partial<DemoData> = {}) {
  let opened: ReactNode;
  const actions: PreviewActions = {
    connected: true, data: { ...createDemoData(), businessDate: '2026-10-03', refreshedAt: '2026-10-03T04:00:00Z', schedules: [], recurrenceRules: [], ...overrides },
    setData: vi.fn(), open: vi.fn((_title, node) => { opened = node; }), close: vi.fn(), toast: vi.fn(),
    complete: vi.fn(), saveSchedule: vi.fn(), saveCompletedSchedule: vi.fn(), saveRule: vi.fn(), replaceRuleFrom: vi.fn(), endRuleBefore: vi.fn(), setRuleEnabled: vi.fn(), cancelSchedule: vi.fn(), addPayment: vi.fn(),
  };
  return { actions, dialog: () => render(<>{opened}</>) };
}

describe('schedule entry business flows', () => {
  it('past weekly dates show the existing restriction instead of promising a deduction', () => {
    const { actions } = setup();
    render(<NewScheduleForm actions={actions} initialDay="2026-10-02" initialStudentId="s1" />);
    expect(screen.getByRole('note')).toHaveTextContent('保存即确认完课');
    fireEvent.click(screen.getByRole('radio', { name: '每周重复' }));
    expect(screen.getByRole('note')).toHaveTextContent('每周重复请使用尚未开始的时间');
    expect(screen.getByRole('note')).not.toHaveTextContent('保存即确认完课');
    expect(actions.saveRule).not.toHaveBeenCalled();
    expect(actions.saveCompletedSchedule).not.toHaveBeenCalled();
  });
  it('keeps the calendar CSS fallback at the same 34 px hourly scale as the rendered hit targets', () => {
    const scheduleStyles = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'schedule.css'), 'utf8');
    expect(scheduleStyles).toMatch(/--schedule-hour-height:\s*34px;/);
    const { actions } = setup();
    const { container } = render(<SchedulesPage actions={actions} />);
    expect(container.querySelector('.week-frame')).toHaveStyle('--schedule-hour-height: 34px');
    expect(container.querySelector('.week-column')).toHaveStyle({ height: '442px' });
  });

  it.each([0, 1, 17, 33])('clicking anywhere in the hour cell (offset %s) keeps its start time without saving', (offset) => {
    const { actions, dialog } = setup(); render(<SchedulesPage actions={actions} />);
    const slot = screen.getByRole('button', { name: '在 2026-10-02 10:00 至 10:30 新增排期' });
    expect(slot).toHaveStyle({ top: '68px', height: '17px' });
    expect(slot.closest('.week-frame')?.getAttribute('style')).toContain('--schedule-hour-height: 34px');
    vi.spyOn(slot, 'getBoundingClientRect').mockReturnValue({ top: 100 } as DOMRect);
    fireEvent.click(slot, { clientY: 100 + offset, detail: 1 }); dialog();
    expect(screen.getByLabelText('日期')).toHaveValue('2026-10-02');
    expect(screen.getByLabelText('开始时间')).toHaveValue('10:00');
    expect(screen.getByLabelText('结束时间')).toHaveValue('12:00');
    expect(actions.saveSchedule).not.toHaveBeenCalled(); expect(actions.saveCompletedSchedule).not.toHaveBeenCalled();
  });

  it('activating the eight oclock cell with the keyboard uses eight oclock', () => {
    const { actions, dialog } = setup(); render(<SchedulesPage actions={actions} />);
    const slot = screen.getByRole('button', { name: '在 2026-10-02 08:00 至 08:30 新增排期' });
    slot.focus();
    expect(slot).toHaveFocus();
    fireEvent.click(slot, { detail: 0 }); dialog();
    expect(screen.getByLabelText('日期')).toHaveValue('2026-10-02');
    expect(screen.getByLabelText('开始时间')).toHaveValue('08:00');
    expect(actions.saveSchedule).not.toHaveBeenCalled();
  });

  it('historical quantity is editable before the single atomic save, including same-day ended lessons', () => {
    const { actions } = setup(); render(<NewScheduleForm actions={actions} initialDay="2026-10-03" initialStart="08:00" initialEnd="09:30" initialStudentId="s1" />);
    fireEvent.change(screen.getByLabelText('地点'), { target: { value: '合成教室' } });
    fireEvent.change(screen.getByLabelText('李雨桐本次扣课次数'), { target: { value: '2' } });
    expect(screen.getByText('调整前 6 次 → 本次 -2 次 → 保存后 4 次')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存补录并扣课' }));
    expect(actions.saveCompletedSchedule).toHaveBeenCalledOnce();
    expect(actions.saveCompletedSchedule).toHaveBeenCalledWith(expect.objectContaining({ start: '08:00', end: '09:30' }), [{ studentId: 's1', status: 'attended', deductionUnits: 2, expectedBalance: 6 }]);
    expect(actions.saveSchedule).not.toHaveBeenCalled(); expect(actions.complete).not.toHaveBeenCalled();
  });

  it('historical deduction may create debt only after explicit save and retains the expected balance', () => {
    const { actions } = setup(); render(<NewScheduleForm actions={actions} initialDay="2026-10-02" initialStudentId="s1" />);
    fireEvent.change(screen.getByLabelText('地点'), { target: { value: '合成教室' } });
    fireEvent.change(screen.getByLabelText('李雨桐本次扣课次数'), { target: { value: '7' } });
    expect(screen.getByText('调整前 6 次 → 本次 -7 次 → 保存后 -1 次')).toBeInTheDocument();
    expect(screen.getByText('保存后将欠 1 次课时，可继续登记。')).toBeInTheDocument();
    expect(actions.saveCompletedSchedule).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '保存补录并扣课' }));
    expect(actions.saveCompletedSchedule).toHaveBeenCalledOnce();
    expect(actions.saveCompletedSchedule).toHaveBeenCalledWith(expect.objectContaining({ day: '2026-10-02' }), [{ studentId: 's1', status: 'attended', deductionUnits: 7, expectedBalance: 6 }]);
    expect(actions.saveSchedule).not.toHaveBeenCalled(); expect(actions.complete).not.toHaveBeenCalled();
    expect(actions.data.students.find(student => student.id === 's1')?.balance).toBe(6);
  });

  it('absence explicitly saves zero deduction even after entering a quantity above the balance', () => {
    const { actions } = setup(); render(<NewScheduleForm actions={actions} initialDay="2026-10-02" initialStudentId="s1" />);
    fireEvent.change(screen.getByLabelText('地点'), { target: { value: '合成教室' } });
    fireEvent.change(screen.getByLabelText('李雨桐本次扣课次数'), { target: { value: '7' } });
    fireEvent.change(screen.getByLabelText('李雨桐出勤'), { target: { value: 'absent' } });
    expect(screen.getByLabelText('李雨桐本次扣课次数')).toBeDisabled();
    expect(screen.getByText('调整前 6 次 → 本次 -0 次 → 保存后 6 次')).toBeInTheDocument();
    expect(actions.saveCompletedSchedule).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '保存补录并扣课' }));
    expect(actions.saveCompletedSchedule).toHaveBeenCalledOnce();
    expect(actions.saveCompletedSchedule).toHaveBeenCalledWith(expect.anything(), [{ studentId: 's1', status: 'absent', deductionUnits: 0, expectedBalance: 6 }]);
    expect(actions.saveSchedule).not.toHaveBeenCalled(); expect(actions.complete).not.toHaveBeenCalled();
  });

  it('new recurring member starts after today when the current slot has started; past history is excluded in confirmation', () => {
    const rule = { id: 'rule', startDate: '2026-09-01', start: '10:00', end: '11:30', weekdays: [1, 3, 6], enabled: true, location: '合成教室', participants: ['s1'], format: '小班' as const, note: '' };
    const { actions, dialog } = setup({ recurrenceRules: [rule] }); render(<RuleEditor actions={actions} rule={rule} />);
    fireEvent.click(screen.getByRole('checkbox', { name: '王浩然' }));
    expect(screen.getByLabelText('生效日期')).toHaveValue('2026-10-04');
    expect(screen.getByRole('note')).toHaveTextContent('此前课程、已上课及扣课记录不变');
    fireEvent.click(screen.getByRole('button', { name: '查看更新确认' })); dialog();
    fireEvent.click(screen.getByRole('button', { name: '确认更新' }));
    expect(actions.replaceRuleFrom).toHaveBeenCalledWith('rule', '2026-10-04', expect.objectContaining({ startDate: '2026-10-04', participants: ['s1', 's2'] }));
  });

  it.each([['09:00', '16:00', '2026-10-03'], ['16:00', '09:00', '2026-10-04']])('uses the concrete time %s → %s to choose membership start %s', (nominal, actual, expected) => {
    const rule = { id: 'rule', startDate: '2026-09-01', start: nominal, end: '18:00', weekdays: [1, 3, 6], enabled: true, location: '合成教室', participants: ['s1'], format: '小班' as const, note: '' };
    const concrete = { id: 'exception', recurrenceRuleId: rule.id, recurrenceDay: '2026-10-03', day: '2026-10-03', start: actual, end: '18:00', participants: ['s1'], location: '单次改期教室', format: '一对一' as const, status: '已排期' as const, note: '' };
    const { actions } = setup({ recurrenceRules: [rule], schedules: [concrete] });
    render(<RuleEditor actions={actions} rule={rule} />);
    fireEvent.click(screen.getByRole('checkbox', { name: '王浩然' }));
    expect(screen.getByLabelText('生效日期')).toHaveValue(expected);
    expect(actions.replaceRuleFrom).not.toHaveBeenCalled();
  });
});
