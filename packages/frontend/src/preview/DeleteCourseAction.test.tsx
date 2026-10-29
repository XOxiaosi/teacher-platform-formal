import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { createDemoData } from './data';
import type { PreviewActions } from './PreviewApp';
import { ScheduleDetails } from './ScheduleDetails';
import { scheduleFromRule } from './recurrence';

function setup(kind: 'planned' | 'completed' | 'recurring' = 'planned') {
  const data = createDemoData(); let dialog: ReactNode = null;
  data.recurrenceRules[0].version = '2026-10-29T00:00:00.000Z';
  const actions: PreviewActions = { connected: true, data, setData: vi.fn(), open: vi.fn((_title, body) => { dialog = body; }), close: vi.fn(), toast: vi.fn(), complete: vi.fn(), saveSchedule: vi.fn(), cancelSchedule: vi.fn(), deleteCompletedSchedule: vi.fn().mockResolvedValue('已删除 1 堂课程；李雨桐已退回 3 次，剩余 9 次。'), saveRule: vi.fn(), replaceRuleFrom: vi.fn(), endRuleBefore: vi.fn(), setRuleEnabled: vi.fn(), addPayment: vi.fn() };
  const item = kind === 'recurring' ? scheduleFromRule(data.recurrenceRules[0], data.recurrenceRules[0].startDate) : data.schedules[kind === 'completed' ? 0 : 1];
  render(<ScheduleDetails actions={actions} item={item} />);
  return { actions, item, dialog: () => render(<>{dialog}</>) };
}

describe('course deletion controls', () => {
  it('deletes a clear single pending course without another confirmation', async () => {
    const { actions, item } = setup();
    fireEvent.click(screen.getByRole('button', { name: '删除课程' }));
    await waitFor(() => expect(actions.cancelSchedule).toHaveBeenCalledWith(item.id, item));
    expect(actions.open).not.toHaveBeenCalled(); expect(actions.complete).not.toHaveBeenCalled();
    expect(actions.toast).toHaveBeenCalledWith(expect.stringContaining('未扣课时'));
  });
  it('deletes a completed course once and displays the real saved receipt', async () => {
    const { actions, item } = setup('completed');
    let finish!: (value: string) => void;
    vi.mocked(actions.deleteCompletedSchedule!).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: '删除课程' }));
    expect(screen.getByRole('button', { name: '正在删除…' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '正在删除…' }));
    expect(actions.deleteCompletedSchedule).toHaveBeenCalledExactlyOnceWith(item);
    finish('已删除；实际退回 3 次，剩余 9 次');
    await waitFor(() => expect(actions.toast).toHaveBeenCalledWith('已删除；实际退回 3 次，剩余 9 次'));
    expect(actions.open).not.toHaveBeenCalled(); expect(actions.cancelSchedule).not.toHaveBeenCalled();
  });
  it('keeps the detail and reports failure without claiming deletion', async () => {
    const { actions } = setup('completed');
    vi.mocked(actions.deleteCompletedSchedule!).mockRejectedValue(new Error('课程已变化，请刷新'));
    fireEvent.click(screen.getByRole('button', { name: '删除课程' }));
    await waitFor(() => expect(actions.toast).toHaveBeenCalledWith('课程已变化，请刷新', 'warn'));
    expect(actions.close).not.toHaveBeenCalled();
  });
  it.each(['仅删除本次', '删除本次及以后'])('asks for recurrence scope and then executes %s directly', async (label) => {
    const { actions, item, dialog } = setup('recurring');
    fireEvent.click(screen.getByRole('button', { name: '删除课程' }));
    expect(actions.cancelSchedule).not.toHaveBeenCalled(); expect(actions.endRuleBefore).not.toHaveBeenCalled();
    dialog(); fireEvent.click(screen.getByRole('button', { name: label }));
    await waitFor(() => expect(actions.close).toHaveBeenCalledOnce());
    if (label === '仅删除本次') expect(actions.cancelSchedule).toHaveBeenCalledWith(item.id, item);
    else expect(actions.endRuleBefore).toHaveBeenCalledWith(item.recurrenceRuleId, item.recurrenceDay, '2026-10-29T00:00:00.000Z');
  });
  it('refuses to delete a connected series with no original rule version', async () => {
    const { actions, dialog } = setup('recurring');
    delete actions.data.recurrenceRules[0].version;
    fireEvent.click(screen.getByRole('button', { name: '删除课程' }));
    dialog(); fireEvent.click(screen.getByRole('button', { name: '删除本次及以后' }));
    await waitFor(() => expect(actions.toast).toHaveBeenCalledWith('重复规则版本缺失，请刷新课程后重试。', 'warn'));
    expect(actions.endRuleBefore).not.toHaveBeenCalled(); expect(actions.close).not.toHaveBeenCalled();
  });
});
