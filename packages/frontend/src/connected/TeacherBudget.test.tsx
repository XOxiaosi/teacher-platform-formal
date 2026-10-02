import { render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { TeacherBudget } from './TeacherBudget';
import { getTeacherBudget } from '../api/ai-budget';
vi.mock('../app/teacher-context', () => ({ useAuth: () => ({ teacherId: 'teacher-a' }) }));
vi.mock('../api/ai-budget', () => ({ getTeacherBudget: vi.fn() }));
beforeEach(() => vi.resetAllMocks());
it('未配置时不捏造额度，保留人工工作入口的真实说明', async () => {
  vi.mocked(getTeacherBudget).mockResolvedValue({ configured: false, day: '2026-10-02', resetsAt: '2026-10-02T16:00:00Z' });
  render(<TeacherBudget />);
  expect(await screen.findByText(/尚未公布并配置 AI 额度/)).toBeInTheDocument();
  expect(getTeacherBudget).toHaveBeenCalledWith('teacher-a');
  expect(screen.queryByText(/无限|剩余 0/)).not.toBeInTheDocument();
});
it('展示实际剩余、未知预留和核对后的恢复条件，不视为教师账单', async () => {
  vi.mocked(getTeacherBudget).mockResolvedValue({ configured: true, day: '2026-10-02', resetsAt: '2026-10-02T16:00:00Z',
    tokenLimit: 200, costLimitMicroCny: 2_000_000, heldTokens: 100, heldCostMicroCny: 500_000,
    remainingTokens: 100, remainingCostMicroCny: 1_500_000, unresolvedCalls: 1, reconciliationRequired: true });
  render(<TeacherBudget />);
  expect(await screen.findByText(/上限 200 Token/)).toBeInTheDocument();
  expect(screen.getByText(/剩余 ¥1.5/)).toBeInTheDocument();
  expect(screen.getByText(/不是向您收取的账单/)).toBeInTheDocument();
  expect(screen.getByText(/核对完成后恢复/)).toBeInTheDocument();
});
