import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PreviewActions } from './PreviewApp';
import { createDemoData } from './data';
import { StudentDirectory } from './StudentDirectory';

function setup(emptyGrade = false) {
  const data = createDemoData();
  data.students[0] = { ...data.students[0], currentStatus: 'active', stageGoal: '函数基础', unitPriceCents: 0 };
  data.students[1] = { ...data.students[1], balance: -2, currentStatus: 'active', unitPriceCents: 55000 };
  data.students[2] = { ...data.students[2], balance: 0, currentStatus: 'paused' };
  data.students[3] = { ...data.students[3], balance: 0, currentStatus: 'finished' };
  if (emptyGrade) data.students[0].grade = '';
  const actions: PreviewActions = { data, setData: vi.fn(), open: vi.fn(), close: vi.fn(), toast: vi.fn(), complete: vi.fn(), saveSchedule: vi.fn(), cancelSchedule: vi.fn(), saveRule: vi.fn(), replaceRuleFrom: vi.fn(), setRuleEnabled: vi.fn(), addPayment: vi.fn() };
  const onCreate = vi.fn(), onEdit = vi.fn(), onPayment = vi.fn();
  render(<StudentDirectory actions={actions} onCreate={onCreate} onEdit={onEdit} onPayment={onPayment} />);
  return { actions, onCreate, onEdit, onPayment };
}
describe('student directory', () => {
  it('displays and filters a missing grade without blank options or sorting errors', () => {
    setup(true);
    expect(within(screen.getByRole('row', { name: /李雨桐/ })).getByText('年级待补全')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('年级'), { target: { value: '年级待补全' } });
    expect(screen.getByRole('status')).toHaveTextContent('显示 1 / 4');
  });
  it('filters real renewal balances without mixing paused or finished students', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: '待续费 1' }));
    expect(screen.getByRole('status')).toHaveTextContent('显示 1 / 4');
    const row = screen.getByRole('row', { name: /王浩然/ });
    expect(row).toHaveTextContent('-2课时'); expect(row).toHaveTextContent('¥550/节');
    expect(screen.queryByRole('row', { name: /张思远/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '已暂停 1' }));
    expect(screen.getByRole('row', { name: /张思远/ })).toBeInTheDocument();
  });
  it('combines search and grade filtering, supports goals, and clears an empty result', () => {
    setup();
    fireEvent.change(screen.getByRole('textbox', { name: '搜索学生' }), { target: { value: '函数' } });
    expect(screen.getByRole('status')).toHaveTextContent('显示 1 / 4');
    expect(within(screen.getByRole('row', { name: /李雨桐/ })).getByText('¥0/节')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('年级'), { target: { value: '初二' } });
    expect(screen.getByText('没有匹配的学生')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(screen.getByRole('status')).toHaveTextContent('显示 4 / 4');
  });
  it('keeps student identity on edit, payment and detail actions and sorts balances', () => {
    const { actions, onEdit, onPayment } = setup();
    fireEvent.change(screen.getByLabelText('排序'), { target: { value: 'balance' } });
    const row = screen.getAllByRole('row')[1]; expect(row).toHaveTextContent('王浩然');
    fireEvent.click(within(row).getByRole('button', { name: '编辑王浩然' }));
    fireEvent.click(within(row).getByRole('button', { name: '为王浩然登记缴费' }));
    expect(onEdit).toHaveBeenCalledWith(actions.data.students[1]); expect(onPayment).toHaveBeenCalledWith(actions.data.students[1]);
    expect(within(row).getByRole('link', { name: '查看王浩然的档案' })).toHaveAttribute('href', '#/students/s2');
    expect(actions.setData).not.toHaveBeenCalled();
  });
});
