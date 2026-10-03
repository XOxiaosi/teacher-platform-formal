import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ConfirmationTurnDto } from '../../api/conversations';
import { TurnContent } from './TurnContent';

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
    expect(screen.getByRole('heading', { name: '确认本次完整安排' })).toBeInTheDocument();
    expect(screen.getByText('一次确认保存下方完整安排；确认前尚未写入正式资料。')).toBeInTheDocument();
    const details = within(screen.getByLabelText('完整安排明细'));
    expect(details.getAllByRole('heading')).toHaveLength(4);
    expect(details.getAllByRole('listitem')).toHaveLength(8);
    for (const line of turn.afterSummary.split('\n').filter(line => line.startsWith('- '))) {
      expect(details.getByText(line.slice(2))).toBeInTheDocument();
    }
    expect(screen.getAllByRole('button', { name: '确认全部保存' })).toHaveLength(1);
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '确认全部保存' }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain(turn.actionToken);
    expect(document.body.textContent).not.toContain(turn.target.id);
  });

  it('preserves every server summary block instead of applying assistant duplicate folding', () => {
    const summary = '## 出勤\n\n- 小a出勤扣1次。';
    render(<TurnContent turn={{ ...turn, afterSummary: `${summary}\n\n${summary}` }} />);
    expect(screen.getAllByRole('heading', { name: '出勤' })).toHaveLength(2);
    expect(screen.getAllByText('小a出勤扣1次。')).toHaveLength(2);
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
    expect(screen.getByText('本次完整安排已保存。')).toBeInTheDocument();
    expect(screen.getAllByText('小a：0 + 10 - 3 = 7次。')).toHaveLength(1);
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
    if (state === 'test-only') expect(screen.getByRole('heading', { name: '无法核实保存状态' })).toBeInTheDocument();
  });
});
