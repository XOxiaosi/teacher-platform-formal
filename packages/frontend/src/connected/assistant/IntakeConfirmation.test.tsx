import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ConfirmationTurnDto } from '../../api/conversations';
import { TurnContent } from './TurnContent';
import { intakeSummaryDisplay } from './intake-summary-display';

const turn: ConfirmationTurnDto = {
  id: 'intake-turn', conversationId: 'synthetic-conversation', kind: 'confirmation', actionId: 'intake-action',
  actionName: 'students.intake', target: { type: 'Student', id: 'intake:private-draft-hash' },
  beforeSummary: '目前没有这两名学生的正式资料。',
  afterSummary: [
    '## 学生与缴费',
    '- 新建小a，高二；2026-09-15 缴费2600元，购买10次。',
    '- 新建小吧，高二；2026-09-15 缴费3900元，购买15次。',
    '', '## 周课',
    '- 每周六14:00–16:00，小a、小吧；2026-10-10 起，无结束日期。',
    '', '## 历史出勤与扣课',
    '- 2026-09-19 14:00–16:00：小a出勤，扣1次。',
    '- 2026-09-26 14:00–16:00：小a、小吧出勤，各扣1次。',
    '- 2026-10-03 14:00–16:00：小a、小吧出勤，各扣1次。',
    '', '## 保存后的余额',
    '- 小a：0 + 10 - 3 = 7次。',
    '- 小吧：0 + 15 - 2 = 13次。',
  ].join('\n'),
  parameterSummary: {}, status: 'pending', expiresAt: '2099-01-01T00:00:00Z',
  actionToken: 'private-confirmation-token', error: null, createdAt: '2026-10-03T00:00:00Z',
};

describe('one complete student intake confirmation', () => {
  it('shows the full authoritative arrangement and uses one confirmation callback', () => {
    const confirm = vi.fn();
    render(<TurnContent turn={turn} confirmation={{ onConfirm: confirm }} />);
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    expect(document.querySelector('.assistant-confirmation')).not.toBeInTheDocument();
    expect(screen.queryByText('一次确认保存下方完整安排；确认前尚未写入正式资料。')).not.toBeInTheDocument();
    expect(screen.queryByText('请核对具体内容后确认。')).not.toBeInTheDocument();
    const details = screen.getByLabelText('操作确认');
    expect(within(details).queryByRole('heading')).not.toBeInTheDocument();
    expect(within(details).queryByRole('listitem')).not.toBeInTheDocument();
    for (const line of turn.afterSummary.split('\n').filter(line => line.startsWith('- '))) {
      expect(details).toHaveTextContent(line.slice(2));
    }
    expect(screen.getAllByRole('button', { name: /^确认$/ })).toHaveLength(1);
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^确认$/ }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain(turn.actionToken);
    expect(document.body.textContent).not.toContain(turn.target.id);
  });

  it('cleans exact legacy intake templates while preserving real payments, deductions, notes and actions', () => {
    const summary = [
      '确认后一次保存以下安排；任一步失败整批不保存。',
      '小明（高二）：新建档案；剩余 0 → 0 次。',
      '小红（高一）：复用现有档案（ID private-student）;自由备注不符合模板',
      '小张（初三）：新建档案；登记缴费 600 元/3 次，付款日 2026-10-07；剩余 0 → 2 次。',
      '新增周课：2026-10-08起，无结束日期，每周四 08:00–09:00；小明；一对一；待补充，排课不扣次。',
      '补录 2026-10-01 08:00–09:00（小班，工作室）：小张出勤扣1次。',
      '备注：请核对具体内容后确认。地点待补充，余额 0 → 0 是原始备注。',
    ].join('\n\n');
    render(<TurnContent turn={{ ...turn, beforeSummary: '尚未执行本次安排；当前学生、付款和课次均保持原状', afterSummary: summary }} confirmation={{ onConfirm: vi.fn(), onModify: vi.fn(), onCancel: vi.fn() }} />);
    expect(screen.getByLabelText('操作确认')).toHaveTextContent('小明（高二）');
    expect(screen.getByText(/登记缴费 600 元\/3 次.*剩余 0 → 2 次/)).toBeInTheDocument();
    expect(screen.getByText(/小张出勤扣1次/)).toBeInTheDocument();
    expect(screen.getByLabelText('操作确认')).toHaveTextContent('备注：请核对具体内容后确认。地点待补充，余额 0 → 0 是原始备注。');
    expect(screen.queryByText(/确认后一次保存以下安排|尚未执行本次安排|无结束日期|排课不扣次/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '修改' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '取消' })).toBeEnabled();
  });

  it('preserves every line after the note boundary even when notes reproduce complete old templates', () => {
    const boilerplate = '确认后一次保存以下安排；任一步失败整批不保存。';
    const student = '小明（高二）：新建档案；剩余 0 → 0 次。';
    const schedule = '新增周课：2026-10-08起，无结束日期，每周四 08:00–09:00；小明；一对一；待补充，排课不扣次。';
    const note = `备注：教师原文\n${boilerplate}\n${student}\n${schedule}\n\n原文尾部空格  \n`;
    expect(intakeSummaryDisplay(`${boilerplate}\n\n${student}\n\n${note}`)).toBe(`小明（高二）\n\n${note}`);
    expect(intakeSummaryDisplay(note)).toBe(note);
  });

  it('simplifies a legacy saved receipt but retains real balances', () => {
    render(<TurnContent turn={{ ...turn, status: 'consumed' }} confirmation={{ receipt: '全部安排已一次保存。小明：已购0次，已扣0次，剩余0次；小张：已购3次，已扣1次，剩余2次。相同付款、周课和已完成历史未重复写入。' }} />);
    expect(screen.getByText(/安排已保存。小张：已购3次，已扣1次，剩余2次。/)).toBeInTheDocument();
    expect(screen.queryByText(/已购0次，已扣0次，剩余0次|相同付款/)).not.toBeInTheDocument();
  });

  it('preserves every server summary block instead of applying assistant duplicate folding', () => {
    const summary = '## 出勤\n\n- 小a出勤扣1次。';
    render(<TurnContent turn={{ ...turn, afterSummary: `${summary}\n\n${summary}` }} />);
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    expect(screen.getByLabelText('操作确认').textContent?.match(/出勤/g)).toHaveLength(4);
    expect(screen.getByLabelText('操作确认').textContent?.match(/小a出勤扣1次。/g)).toHaveLength(2);
    expect(screen.queryByText(/重复结果已折叠/)).not.toBeInTheDocument();
  });

  it('keeps a failed save actionable and disables both actions while saving', () => {
    const confirm = vi.fn(); const modify = vi.fn();
    const { rerender } = render(<TurnContent turn={turn} confirmation={{ busy: true, onConfirm: confirm, onModify: modify }} />);
    fireEvent.click(screen.getByRole('button', { name: '正在保存…' }));
    fireEvent.click(screen.getByRole('button', { name: '修改' }));
    expect(confirm).not.toHaveBeenCalled(); expect(modify).not.toHaveBeenCalled();
    rerender(<TurnContent turn={turn} confirmation={{ error: '余额已变化，请修改后重新核对。', onConfirm: confirm, onModify: modify }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('余额已变化，请修改后重新核对。');
    expect(screen.queryByText('变更已保存')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '修改' }));
    expect(modify).toHaveBeenCalledTimes(1);
  });

  it('uses the saved receipt and student destination with no confirm after refresh or replay', () => {
    render(<TurnContent turn={{ ...turn, status: 'consumed', actionToken: null }}
      confirmation={{ receipt: '全部已保存，小a剩余7次，小吧剩余13次。' }} />);
    expect(screen.getByText('全部已保存，小a剩余7次，小吧剩余13次。')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '查看学生与课时' })).toHaveAttribute('href', '#/students');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('keeps refreshed saved details once and does not repeat the full card as a plain-text receipt', () => {
    render(<TurnContent turn={{ ...turn, status: 'consumed', actionToken: null }} />);
    expect(screen.getByLabelText('操作确认')).toHaveTextContent('本次完整安排已保存。');
    expect(screen.getByLabelText('操作确认').textContent?.match(/小a：0 \+ 10 - 3 = 7次。/g)).toHaveLength(1);
    expect(document.body.textContent).not.toContain('## 学生与缴费');
  });

  it.each(['cancelled', 'expired', 'missing-token', 'test-only'] as const)('never permits %s intake confirmation', state => {
    const protectedTurn = {
      ...turn,
      ...(state === 'cancelled' ? { status: 'cancelled' as const, actionToken: null } : {}),
      ...(state === 'expired' ? { expiresAt: '2020-01-01T00:00:00Z' } : {}),
      ...(state === 'missing-token' ? { actionToken: null } : {}),
    };
    render(<TurnContent turn={protectedTurn} testOnlyMode={state === 'test-only'} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByText('变更已保存')).not.toBeInTheDocument();
    if (state === 'cancelled') expect(screen.getByText('该操作已取消。不会写入资料。')).toBeInTheDocument();
    if (state === 'test-only') expect(screen.getByLabelText('操作确认')).toHaveTextContent('当前教学 AI 未启用正式服务，无法核实此项变更是否已保存');
  });
});

describe('atomic mixed confirmation', () => {
  it('shows both actual proposals with one server confirmation', () => {
    const confirm = vi.fn();
    render(<TurnContent turn={{ ...turn, actionName: 'assistant.batch', beforeSummary: null,
      afterSummary: '### 新增学生\n合成学生，高二。\n\n### 添加备忘\n明天准备讲义。' }} confirmation={{ onConfirm: confirm }} />);
    expect(screen.getByRole('heading', { name: '确认以下安排' })).toBeInTheDocument();
    expect(screen.getByLabelText('本次安排明细')).toHaveTextContent('合成学生，高二。');
    expect(screen.getByLabelText('本次安排明细')).toHaveTextContent('明天准备讲义。');
    expect(screen.getAllByRole('button', { name: '确认全部保存' })).toHaveLength(1);
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '确认全部保存' }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain(turn.actionToken);
  });
});
