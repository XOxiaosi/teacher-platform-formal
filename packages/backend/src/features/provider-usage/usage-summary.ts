export interface UsageQuality {
  reportedRequests: number;
  estimatedRequests: number;
  unknownRequests: number;
  unclassifiedRequests: number;
  failedRequests: number;
  cancelledRequests: number;
  unsettledRequests: number;
  syntheticRequests: number;
}

export interface UsageSummaryRow {
  providerName: string; model: string;
  promptTokens: number; completionTokens: number; totalTokens: number; requests: number;
}

interface UsageRow {
  providerName: string; model: string; promptTokens: number; completionTokens: number;
  usageStatus?: string | null; outcome?: string | null; synthetic?: boolean;
}

/** Keep missing usage visible; zero placeholders are never evidence of a free call. */
export function summarizeUsageRows(rows: UsageRow[]) {
  const quality: UsageQuality = {
    reportedRequests: 0, estimatedRequests: 0, unknownRequests: 0, unclassifiedRequests: 0,
    failedRequests: 0, cancelledRequests: 0, unsettledRequests: 0, syntheticRequests: 0,
  };
  const totals = { promptTokens: 0, completionTokens: 0, totalTokens: 0, requests: 0 };
  const byProvider = new Map<string, UsageSummaryRow>();
  for (const row of rows) {
    if (row.synthetic) { quality.syntheticRequests += 1; continue; }
    if (row.usageStatus === 'reported') quality.reportedRequests += 1;
    else if (row.usageStatus === 'estimated') quality.estimatedRequests += 1;
    else if (row.usageStatus === 'unknown') quality.unknownRequests += 1;
    else quality.unclassifiedRequests += 1;
    if (row.outcome === 'failed') quality.failedRequests += 1;
    if (row.outcome === 'cancelled') quality.cancelledRequests += 1;
    if (row.outcome === 'outcome_unknown') quality.unsettledRequests += 1;
    const key = JSON.stringify([row.providerName, row.model]);
    const item = byProvider.get(key) ?? {
      providerName: row.providerName, model: row.model,
      promptTokens: 0, completionTokens: 0, totalTokens: 0, requests: 0,
    };
    for (const aggregate of [totals, item]) {
      aggregate.promptTokens += row.promptTokens;
      aggregate.completionTokens += row.completionTokens;
      aggregate.totalTokens += row.promptTokens + row.completionTokens;
      aggregate.requests += 1;
    }
    byProvider.set(key, item);
  }
  return { totals, quality, byProvider: [...byProvider.values()].sort((a, b) => b.totalTokens - a.totalTokens) };
}
