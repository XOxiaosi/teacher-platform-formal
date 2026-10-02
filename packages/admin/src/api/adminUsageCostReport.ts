import { adminRequest } from './client';

export interface AdminUsageCostMetrics {
  calls: number;
  knownUsageCalls: number;
  unresolvedCalls: number;
  overrunCalls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostMicroCny: number;
  heldCostMicroCny: number;
  failedExecutions: number;
  cancelledExecutions: number;
  unknownExecutions: number;
}

export interface AdminUsageCostBreakdown extends AdminUsageCostMetrics { key: string }
export interface AdminUsageCostTaskBreakdown extends AdminUsageCostMetrics {
  taskId: string | null;
  teacherId: string;
  channel: string;
  functionCategory: string;
}
export interface AdminUsageCostReport {
  from: string;
  to: string;
  filters: { teacherId?: string; channel?: string; functionCategory?: string };
  totals: AdminUsageCostMetrics;
  byDay: AdminUsageCostBreakdown[];
  byTeacher: AdminUsageCostBreakdown[];
  byChannel: AdminUsageCostBreakdown[];
  byFunction: AdminUsageCostBreakdown[];
  byTask: AdminUsageCostTaskBreakdown[];
  otherOperatingCosts: { status: 'unregistered'; amountMicroCny: null };
}
export interface AdminUsageCostReportParams {
  from: string;
  to: string;
  teacherId?: string;
  channel?: string;
  functionCategory?: string;
}

export function getAdminUsageCostReport(params: AdminUsageCostReportParams): Promise<AdminUsageCostReport> {
  const search = new URLSearchParams({ from: params.from, to: params.to });
  for (const key of ['teacherId', 'channel', 'functionCategory'] as const) {
    const value = params[key]?.trim();
    if (value) search.set(key, value);
  }
  return adminRequest(`/admin/usage/cost-report?${search.toString()}`);
}
