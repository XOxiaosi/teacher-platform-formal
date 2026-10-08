import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createDemoData, type RecurrenceRule } from './data';
import type { PreviewActions } from './PreviewApp';
import { StudentPages } from './Students';

function setup() {
  const data = createDemoData();
  const base: RecurrenceRule = { ...data.recurrenceRules[0], startDate: '2026-09-01' };
  const rules: RecurrenceRule[] = [
    { ...base, id: 'group', participants: ['s2', 's3'], location: '共同小班教室' },
    { ...base, id: 'individual', participants: ['s2'], format: '一对一', location: '个人教室', weekdays: [2] },
    { ...base, id: 'unrelated', participants: ['s1'], format: '一对一', location: '其他学生教室' },
  ];
  const actions: PreviewActions = {
    data: { ...data, businessDate: '2026-09-22', recurrenceRules: rules },
    setData: vi.fn(), ui: {}, setUi: vi.fn(), open: vi.fn(), toast: vi.fn(), close: vi.fn(),
    complete: vi.fn(), saveSchedule: vi.fn(), cancelSchedule: vi.fn(), editCompletedSchedule: vi.fn(),
    saveRule: vi.fn(), replaceRuleFrom: vi.fn(), endRuleBefore: vi.fn(), setRuleEnabled: vi.fn(), addPayment: vi.fn(),
  };
  return { actions, rules };
}

describe('学生详情中的重复排期入口', () => {
  it('仅展示当前学生关联规则，切换学生后不泄漏其他学生规则', () => {
    const { actions } = setup();
    const view = render(<StudentPages actions={actions} studentId="s2" />);
    const section = screen.getByRole('heading', { name: '重复规则' }).closest('section')!;
    expect(within(section).getByText(/共同小班教室/)).toBeInTheDocument();
    expect(within(section).getByText(/个人教室/)).toBeInTheDocument();
    expect(within(section).queryByText(/其他学生教室/)).not.toBeInTheDocument();
    view.rerender(<StudentPages actions={actions} studentId="s3" />);
    expect(within(screen.getByRole('heading', { name: '重复规则' }).closest('section')!).getByText(/共同小班教室/)).toBeInTheDocument();
    expect(screen.queryByText(/个人教室/)).not.toBeInTheDocument();
    view.rerender(<StudentPages actions={actions} studentId="s4" />);
    expect(screen.getByText('暂无关联的重复排期规则。')).toBeInTheDocument();
    expect(screen.queryByText(/共同小班教室/)).not.toBeInTheDocument();
  });

  it('从学生详情打开小班规则仍保留完整名单，编辑与暂停原规则', () => {
    const { actions, rules } = setup();
    render(<StudentPages actions={actions} studentId="s2" />);
    const section = screen.getByRole('heading', { name: '重复规则' }).closest('section')!;
    fireEvent.click(within(section).getAllByRole('button', { name: '详情' })[0]);
    const open = vi.mocked(actions.open);
    expect(open).toHaveBeenLastCalledWith('重复规则详情', expect.anything());
    const details = render(<>{open.mock.calls.at(-1)![1]}</>);
    expect(details.container.querySelector('dl')).toHaveTextContent('王浩然、张思远');
    fireEvent.click(screen.getByRole('button', { name: '编辑规则' }));
    const editor = open.mock.calls.at(-1)!;
    expect(editor[0]).toBe('编辑重复规则');
    expect((editor[1] as { props: { rule: RecurrenceRule } }).props.rule.participants).toEqual(['s2', 's3']);
    fireEvent.click(screen.getByRole('button', { name: '暂停自动排期' }));
    expect(actions.setRuleEnabled).toHaveBeenCalledWith('group', false);
    expect(rules[0].participants).toEqual(['s2', 's3']);
    expect(actions.saveSchedule).not.toHaveBeenCalled();
  });
});
