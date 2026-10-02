import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { AdminBudgetReconciliation } from './AdminBudgetReconciliation';
import { getUnresolvedCalls, reconcileCall } from '../api/adminBudget';
vi.mock('../api/adminBudget', () => ({ getUnresolvedCalls: vi.fn(), reconcileCall: vi.fn() }));
const call = { id: 'synthetic-call', teacherId: 'synthetic-teacher', model: 'deepseek-chat', state: 'unknown',
  createdAtTs: '2026-01-01T00:00:00Z', heldTokens: 100, heldCostMicroCny: 100, promptTokens: null, completionTokens: null };
beforeEach(() => {
  vi.resetAllMocks(); vi.mocked(getUnresolvedCalls).mockResolvedValue({ items: [call], nextCursor: null });
  vi.mocked(reconcileCall).mockResolvedValue({});
});
async function open() {
  fireEvent.click(screen.getByRole('button', { name: '查看未结算调用' }));
  fireEvent.click(await screen.findByRole('button', { name: '核对 synthetic-call' }));
  fireEvent.change(screen.getByLabelText('已核实输入 Token'), { target: { value: '30' } });
  fireEvent.change(screen.getByLabelText('已核实输出 Token'), { target: { value: '10' } });
  fireEvent.change(screen.getByLabelText('供应商凭证编号'), { target: { value: 'bill-001' } });
}
it('未知用量为空，只有核实数字及凭证后明确确认才提交', async () => {
  const saved = vi.fn(); render(<AdminBudgetReconciliation onSettled={saved} />); await open();
  expect(screen.getByRole('button', { name: '确认结算' })).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox')); fireEvent.click(screen.getByRole('button', { name: '确认结算' }));
  await waitFor(() => expect(reconcileCall).toHaveBeenCalledWith(call, 30, 10, 'bill-001'));
  expect(saved).toHaveBeenCalledOnce(); expect(screen.queryByRole('button', { name: '核对 synthetic-call' })).not.toBeInTheDocument();
});
it('服务端拒绝过早核对时保留原输入与调用，不显示结算成功', async () => {
  vi.mocked(reconcileCall).mockRejectedValue(new Error('请至少等待十五分钟并核对供应商凭证'));
  const saved = vi.fn(); render(<AdminBudgetReconciliation onSettled={saved} />); await open();
  fireEvent.click(screen.getByRole('checkbox')); fireEvent.click(screen.getByRole('button', { name: '确认结算' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('至少等待十五分钟');
  expect(screen.getByLabelText('供应商凭证编号')).toHaveValue('bill-001'); expect(saved).not.toHaveBeenCalled();
});
