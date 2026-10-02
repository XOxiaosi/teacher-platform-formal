import { describe, expect, it } from 'vitest';
import { summarizeUsageRows } from '../../../src/features/provider-usage/usage-summary.js';

const base = { providerName: 'deepseek', model: 'model', promptTokens: 10, completionTokens: 5 };
describe('usage summary evidence', () => {
  it('keeps unknown failed usage visible even when placeholder token counters are zero', () => {
    const result = summarizeUsageRows([{ ...base, promptTokens: 0, completionTokens: 0, usageStatus: 'unknown', outcome: 'outcome_unknown' }]);
    expect(result.totals).toEqual({ promptTokens: 0, completionTokens: 0, totalTokens: 0, requests: 1 });
    expect(result.quality).toMatchObject({ unknownRequests: 1, unsettledRequests: 1, reportedRequests: 0 });
  });
  it('preserves reported, estimated and unclassified records separately and excludes synthetic calls from real totals', () => {
    const result = summarizeUsageRows([
      { ...base, usageStatus: 'reported', outcome: 'completed' },
      { ...base, usageStatus: 'estimated', outcome: 'failed' },
      { ...base, usageStatus: null, outcome: 'cancelled' },
      { ...base, usageStatus: 'reported', synthetic: true, promptTokens: 99_999 },
    ]);
    expect(result.totals.totalTokens).toBe(45);
    expect(result.totals.requests).toBe(3);
    expect(result.quality).toEqual({ reportedRequests: 1, estimatedRequests: 1, unknownRequests: 0,
      unclassifiedRequests: 1, failedRequests: 1, cancelledRequests: 1, unsettledRequests: 0, syntheticRequests: 1 });
    expect(result.byProvider).toHaveLength(1);
    expect(result.byProvider[0].requests).toBe(3);
  });
  it('does not merge provider and model names containing the old delimiter', () => {
    const result = summarizeUsageRows([{ ...base, providerName: 'a|b', model: 'c' }, { ...base, providerName: 'a', model: 'b|c' }]);
    expect(result.byProvider).toHaveLength(2);
  });
});
