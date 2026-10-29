import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { openPaymentRegistration } from './Finance';
import { createDemoData } from './data';
import type { PreviewActions } from './PreviewApp';

describe('payment entry from a student profile', () => {
  it('restores the original unresolved payment when entering from another student', () => {
    let dialog: ReactNode;
    const pending = { id: 'pending-payment-a', studentId: 's1', amount: 200, lessons: 2, date: '2026-10-28' };
    const actions: PreviewActions = { data: createDemoData(), pendingPayment: pending, setData: vi.fn(), open: (_title, body) => { dialog = body; }, close: vi.fn(), toast: vi.fn(), complete: vi.fn(), saveSchedule: vi.fn(), cancelSchedule: vi.fn(), saveRule: vi.fn(), replaceRuleFrom: vi.fn(), setRuleEnabled: vi.fn(), addPayment: vi.fn() };
    openPaymentRegistration(actions, 's2');
    const view = render(<>{dialog}</>);
    expect(screen.getByRole('status')).toHaveTextContent('已恢复原登记内容');
    expect(screen.getByLabelText('学生')).toHaveValue('s1');
    expect(screen.getByLabelText('金额')).toHaveValue(200);
    fireEvent.click(screen.getByRole('button', { name: '下一步确认' }));
    view.rerender(<>{dialog}</>);
    fireEvent.click(screen.getByRole('button', { name: '确认登记' }));
    expect(actions.addPayment).toHaveBeenCalledExactlyOnceWith(pending);
  });
});
