import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { StudentPriceEditor, parsePrice } from './student-price';
import { TodayPage } from './Today';
import { createDemoData } from './data';
import type { PreviewActions } from './PreviewApp';

const actions = (overrides: Partial<PreviewActions> = {}): PreviewActions => ({ data: createDemoData(), setData: vi.fn(), open: vi.fn(), close: vi.fn(), toast: vi.fn(), complete: vi.fn(), saveSchedule: vi.fn(), cancelSchedule: vi.fn(), saveRule: vi.fn(), replaceRuleFrom: vi.fn(), setRuleEnabled: vi.fn(), addPayment: vi.fn(), ...overrides });
describe('student lesson price', () => {
  it('parses exact cents and distinguishes unset from a free lesson', () => {
    expect(parsePrice('550')).toBe(55000);
    expect(parsePrice('0.29')).toBe(29);
    expect(parsePrice('0')).toBe(0);
    expect(parsePrice('')).toBeNull();
    for (const invalid of ['-1', '1.001', '1e3', 'NaN', '21474836.48']) expect(() => parsePrice(invalid)).toThrow();
  });
  it('saves only on explicit click and keeps failed input available', async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error('资料已变化，请刷新后重试')).mockResolvedValue(undefined);
    const a = actions({ saveStudentPrice: save });
    render(<StudentPriceEditor student={{ ...a.data.students[0], unitPriceCents: null }} actions={a} />);
    fireEvent.change(screen.getByRole('textbox', { name: /单价/ }), { target: { value: '550' } });
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await screen.findByRole('alert');
    expect(screen.getByRole('textbox', { name: /单价/ })).toHaveValue('550');
    expect(screen.queryByText('单价已保存')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await screen.findByText('单价已保存');
    expect(save).toHaveBeenLastCalledWith(a.data.students[0].id, 55000);
  });
  it('prevents duplicate saves while pending and accepts server readback', async () => {
    let resolve!: () => void;
    const save = vi.fn(() => new Promise<void>(r => { resolve = r; }));
    const a = actions({ saveStudentPrice: save }); const student = { ...a.data.students[0], unitPriceCents: 55000 };
    const view = render(<StudentPriceEditor student={student} actions={a} />);
    fireEvent.change(screen.getByRole('textbox', { name: /单价/ }), { target: { value: '600' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(screen.getByRole('button', { name: '保存中' })).toBeDisabled();
    resolve(); await waitFor(() => expect(screen.getByRole('button', { name: '保存' })).toBeEnabled());
    view.rerender(<StudentPriceEditor student={{ ...student, unitPriceCents: 60000 }} actions={a} />);
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
    expect(save).toHaveBeenCalledOnce();
  });
  it('shows frozen server totals instead of recalculating from current student prices', () => {
    const a = actions(); a.data.students.forEach(student => { student.unitPriceCents = 99900; });
    a.data.weeklyTeachingFee = { amountCents: 165000, unpricedLessonCount: 2, attendedLessonCount: 5 };
    render(<TodayPage actions={a} />);
    expect(screen.getByText('本周课酬')).toBeInTheDocument();
    expect(screen.getByText('¥1,650')).toBeInTheDocument();
    expect(screen.getByText('另有 2 节未计价，未计入本周课酬')).toBeInTheDocument();
    expect(screen.queryByText('本周已完成排期')).not.toBeInTheDocument();
  });
  it('keeps the pending-work shortcut and carries its schedule filter', () => {
    const setUi = vi.fn();
    const a = actions({ setUi });
    render(<TodayPage actions={a} />);
    const link = screen.getByRole('link', { name: '查看并处理排期' });
    expect(link).toHaveAttribute('href', '#/schedules');
    fireEvent.click(link);
    const update = setUi.mock.calls[0][0];
    expect(update({})).toEqual({ 'schedule.status': '已排期', 'schedule.view': 'list', 'schedule.weekOffset': 0 });
  });
});
