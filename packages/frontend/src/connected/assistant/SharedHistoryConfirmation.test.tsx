import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TurnContent } from './TurnContent';
import type { ConfirmationTurnDto } from '../../api/conversations';

const turn: ConfirmationTurnDto = {
  id: 'shared-history-turn', conversationId: 'qa-conversation', kind: 'confirmation', actionId: 'shared-history-action',
  actionName: 'lessons.backfillGroupComplete', target: { type: 'Student', id: 'internal-student-id' },
  beforeSummary: '小a剩余10次，小吧剩余15次',
  afterSummary: '3堂历史小班课，小a出勤3次扣3次，剩余7次；小吧出勤2次扣2次，剩余13次',
  parameterSummary: {}, status: 'pending', expiresAt: '2099-01-01T00:00:00Z',
  actionToken: 'internal-action-token', error: null, createdAt: '2026-10-03T00:00:00Z',
};

describe('shared historical attendance confirmation', () => {
  it('shows each student’s different deduction and supports confirming the new action', () => {
    const confirm = vi.fn();
    render(<TurnContent turn={turn} confirmation={{ onConfirm: confirm }} />);
    expect(screen.getByText(turn.afterSummary)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认' }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain(turn.actionToken);
    expect(document.body.textContent).not.toContain(turn.target.id);
  });

  it('shows the saved receipt and links to both student records', () => {
    render(<TurnContent turn={{ ...turn, status: 'consumed', actionToken: null }}
      confirmation={{ receipt: '已保存3堂历史课，小a剩余7次，小吧剩余13次。' }} />);
    expect(screen.getByText('已保存3堂历史课，小a剩余7次，小吧剩余13次。')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '查看学生与出勤' })).toHaveAttribute('href', '#/students');
    expect(screen.queryByRole('button', { name: '确认' })).not.toBeInTheDocument();
  });
});
