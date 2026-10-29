import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { StudentPages } from './Students';
import { TodayPage } from './Today';
import { createDemoData } from './data';
import type { PreviewActions } from './PreviewApp';

function actions(): PreviewActions {
  return {
    data: createDemoData(), setData: vi.fn(), ui: {}, setUi: vi.fn(), open: vi.fn(), toast: vi.fn(), close: vi.fn(),
    complete: vi.fn(), saveSchedule: vi.fn(), cancelSchedule: vi.fn(), saveRule: vi.fn(), replaceRuleFrom: vi.fn(), setRuleEnabled: vi.fn(), addPayment: vi.fn(),
  };
}
describe('student detail record panel slot', () => {
  it('opens a different student at the top without resetting scroll on a same-student refresh', () => {
    const controls = actions();
    const view = render(<main><StudentPages actions={controls} studentId="s1" /></main>);
    const main = view.container.querySelector('main')!;
    main.scrollTop = 120;
    view.rerender(<main><StudentPages actions={{ ...controls }} studentId="s1" /></main>);
    expect(main.scrollTop).toBe(120);
    view.rerender(<main><StudentPages actions={controls} studentId="s2" /></main>);
    expect(main.scrollTop).toBe(0);
  });
  it('links teaching work to the current student without submitting any writes', () => {
    const controls = { ...actions(), connected: true };
    const view = render(<StudentPages actions={controls} studentId="s1" />);
    expect(screen.getByRole('link', { name: '测评分析' })).toHaveAttribute('href', '#/assessments/s1');
    expect(screen.getByRole('link', { name: '报告与练习' })).toHaveAttribute('href', '#/results/s1');
    view.rerender(<StudentPages actions={controls} studentId="s2" />);
    expect(screen.getByRole('link', { name: '测评分析' })).toHaveAttribute('href', '#/assessments/s2');
    expect(screen.getByRole('link', { name: '报告与练习' })).toHaveAttribute('href', '#/results/s2');
    expect(controls.setData).not.toHaveBeenCalled();
    expect(controls.saveSchedule).not.toHaveBeenCalled();
  });
  it('keeps student communications in the student detail and switches its scope with the student', () => {
    const communicationPanel = vi.fn((studentId: string) => <section aria-label="学生沟通">会话内容 {studentId}</section>);
    const view = render(<StudentPages actions={actions()} studentId="s2" communicationPanel={communicationPanel} />);
    expect(screen.getByRole('region', { name: '学生沟通' })).toHaveTextContent('会话内容 s2');
    view.rerender(<StudentPages actions={actions()} studentId="s1" communicationPanel={communicationPanel} />);
    expect(screen.getByRole('region', { name: '学生沟通' })).toHaveTextContent('会话内容 s1');
    expect(screen.queryByText('会话内容 s2')).not.toBeInTheDocument();
  });

  it.each([true, false])('omits the removed Wechat inbox and jump from Today (connected %s)', (connected) => {
    const controls = { ...actions(), connected };
    const { container } = render(<TodayPage actions={controls} />);
    expect(screen.getByRole('heading', { name: '今日工作台' })).toBeInTheDocument();
    expect(container.querySelector('#wechat-feedback-inbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /微信连接与状态|微信反馈/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '微信学生反馈' })).not.toBeInTheDocument();
  });

  it('preserves preview records when no slot is passed', () => {
    render(<StudentPages actions={actions()} studentId="s2" />);
    expect(screen.getByText('课时余额较低，请留意')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '未来排期' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存记录' })).toBeInTheDocument();
  });
  it('uses the selected record panel as the sole creation entry and preserves schedules', () => {
    const renderPanel = vi.fn((studentId: string) => <section>正式记录 {studentId}</section>);
    const view = render(<StudentPages actions={actions()} studentId="s2" recordPanel={renderPanel} />);
    expect(screen.getByText('正式记录 s2')).toBeInTheDocument();
    expect(screen.queryByText('课时余额较低，请留意')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '保存记录' })).not.toBeInTheDocument(); expect(screen.queryByRole('textbox', { name: '新增记录' })).not.toBeInTheDocument(); expect(screen.getByRole('heading', { name: '未来排期' })).toBeInTheDocument();
    view.rerender(<StudentPages actions={actions()} studentId="s1" recordPanel={renderPanel} />);
    expect(screen.getByText('正式记录 s1')).toBeInTheDocument(); expect(screen.queryByText('正式记录 s2')).not.toBeInTheDocument();
  });
  it('uses the connected ledger slot instead of preview completion records', () => {
    const renderLedger = vi.fn((studentId: string) => <section>权威课时流水 {studentId}</section>);
    render(<StudentPages actions={actions()} studentId="s1" ledgerPanel={renderLedger} />);
    expect(screen.getByText('权威课时流水 s1')).toBeInTheDocument();
    expect(screen.queryByText(/完成课时记录/)).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '历史完成' })).toBeInTheDocument();
  });

  it('omits missing location placeholders from completed history and keeps real locations and future summaries', () => {
    const controls = actions();
    const schedule = controls.data.schedules[0]!;
    controls.data.schedules = [
      { ...schedule, id: 'completed-placeholder', location: '地点待补充' },
      { ...schedule, id: 'completed-empty', location: '  ' },
      { ...schedule, id: 'completed-known', location: '工作室 A' },
      { ...schedule, id: 'future-placeholder', status: '已排期', location: '地点待补充' },
    ];
    render(<StudentPages actions={controls} studentId="s1" />);
    const history = screen.getByRole('heading', { name: '历史完成' }).parentElement!;
    expect(history).not.toHaveTextContent('地点待补充');
    expect(within(history).getAllByText(/^地点：/)).toHaveLength(1);
    expect(within(history).getByText('地点：工作室 A')).toBeInTheDocument();
    expect(within(history).getAllByRole('button', { name: '查看详情' })).toHaveLength(3);
    const future = screen.getByRole('heading', { name: '未来排期' }).parentElement!;
    expect(future).toHaveTextContent('地点：地点待补充');
  });
});
