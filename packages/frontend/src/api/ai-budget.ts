import { apiRequest } from './client';
export type BudgetSnapshot = { configured: false; day: string; resetsAt: string } | {
  configured: true; day: string; resetsAt: string; tokenLimit: number; costLimitMicroCny: number;
  heldTokens: number; heldCostMicroCny: number; unresolvedCalls: number; remainingTokens: number;
  remainingCostMicroCny: number; reconciliationRequired: boolean;
};
export const getTeacherBudget = (teacherId: string) => apiRequest<BudgetSnapshot>('/usage/budget', { teacherId });
