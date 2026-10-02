import { adminRequest } from './client';
export interface BudgetPolicy {
  model: string; teacherDailyTokens: number; platformDailyTokens: number;
  teacherDailyCostMicroCny: number; platformDailyCostMicroCny: number;
  maxInputTokens: number; maxOutputTokens: number;
  inputMicroCnyPerMillion: number; outputMicroCnyPerMillion: number;
}
export type PlatformBudget = { configured: false; day: string; resetsAt: string } | {
  configured: true; day: string; resetsAt: string; tokenLimit: number; costLimitMicroCny: number;
  heldTokens: number; heldCostMicroCny: number; unresolvedCalls: number; remainingTokens: number;
  remainingCostMicroCny: number; reconciliationRequired: boolean;
};
export interface AdminBudgetState { policy: (BudgetPolicy & { version: number }) | null; usage: PlatformBudget }
export const getAdminBudget = () => adminRequest<AdminBudgetState>('/admin/usage/budget');
export const saveAdminBudget = (policy: BudgetPolicy, expectedVersion: number) => adminRequest<{ version: number }>('/admin/usage/budget', {
  method: 'PUT', body: { policy, expectedVersion, confirm: true },
});
export interface UnresolvedCall {
  id: string; teacherId: string; model: string; state: string; createdAtTs: string;
  heldTokens: number; heldCostMicroCny: number; promptTokens: number | null; completionTokens: number | null;
}
export const getUnresolvedCalls = (cursor?: string) => adminRequest<{ items: UnresolvedCall[]; nextCursor: string | null }>(
  `/admin/usage/budget/unresolved${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
);
export const reconcileCall = (call: UnresolvedCall, promptTokens: number, completionTokens: number, reference: string) => adminRequest('/admin/usage/budget/reconcile', {
  method: 'POST', body: { id: call.id, expectedState: call.state, promptTokens, completionTokens, reference, confirm: true },
});
