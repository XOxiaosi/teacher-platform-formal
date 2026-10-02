import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { AdminBudgetPanel } from './AdminBudgetPanel';
import { getAdminBudget, saveAdminBudget } from '../api/adminBudget';
vi.mock('../api/adminBudget', () => ({ getAdminBudget: vi.fn(), saveAdminBudget: vi.fn() }));
vi.mock('../app/admin-auth-context', () => ({ useAdminAuth: () => ({ role: 'platform_owner' }) }));
const policy = { model: 'deepseek-chat', teacherDailyTokens: 1000, platformDailyTokens: 10000,
  teacherDailyCostMicroCny: 1_000_000, platformDailyCostMicroCny: 10_000_000, maxInputTokens: 60, maxOutputTokens: 40,
  inputMicroCnyPerMillion: 2_000_000, outputMicroCnyPerMillion: 3_000_000, version: 4 };
beforeEach(() => {
  vi.resetAllMocks(); vi.mocked(getAdminBudget).mockResolvedValue({ policy, usage: { configured: false, day: '2026-10-02', resetsAt: '2026-10-02T16:00:00Z' } });
  vi.mocked(saveAdminBudget).mockResolvedValue({ version: 5 });
});
it('只在打开时读取，修改价格后重新确认，并以真实版本保存整数金额', async () => {
  render(<AdminBudgetPanel />); expect(getAdminBudget).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '额度与费用上限' }));
  const input = await screen.findByLabelText('每位教师每日费用上限（元）');
  expect(input).toHaveValue('1');
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.change(input, { target: { value: '1.234567' } });
  expect(screen.getByRole('button', { name: '保存额度' })).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox')); fireEvent.click(screen.getByRole('button', { name: '保存额度' }));
  await waitFor(() => expect(saveAdminBudget).toHaveBeenCalledWith(expect.objectContaining({ teacherDailyCostMicroCny: 1_234_567 }), 4));
  expect(await screen.findByText(/额度已保存/)).toBeInTheDocument();
});
it('保存冲突保留输入，不自动覆盖管理配置', async () => {
  vi.mocked(saveAdminBudget).mockRejectedValue(new Error('额度已由其他管理员修改，请刷新核对'));
  render(<AdminBudgetPanel />); fireEvent.click(screen.getByRole('button', { name: '额度与费用上限' }));
  const input = await screen.findByLabelText('每位教师每日费用上限（元）');
  fireEvent.change(input, { target: { value: '2' } }); fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: '保存额度' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('其他管理员修改'); expect(input).toHaveValue('2');
  expect(saveAdminBudget).toHaveBeenCalledTimes(1);
});
