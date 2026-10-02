export interface AiBudgetPolicyInput {
  model: string;
  teacherDailyTokens: number;
  platformDailyTokens: number;
  teacherDailyCostMicroCny: number;
  platformDailyCostMicroCny: number;
  maxInputTokens: number;
  maxOutputTokens: number;
  inputMicroCnyPerMillion: number;
  outputMicroCnyPerMillion: number;
}
export type AiBudgetPolicy = AiBudgetPolicyInput & { version: number };
export class AiBudgetError extends Error {
  constructor(readonly reason: 'invalid' | 'unconfigured' | 'changed' | 'teacher_limit' | 'platform_limit' | 'duplicate' | 'unknown' | 'unavailable', message: string) {
    super(message);
  }
}
const NUMBER_KEYS = ['teacherDailyTokens', 'platformDailyTokens', 'teacherDailyCostMicroCny', 'platformDailyCostMicroCny',
  'maxInputTokens', 'maxOutputTokens', 'inputMicroCnyPerMillion', 'outputMicroCnyPerMillion'] as const;

export function validateBudgetPolicy(value: unknown): AiBudgetPolicyInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AiBudgetError('invalid', '额度配置不完整');
  const data = value as Record<string, unknown>;
  if (Object.keys(data).some(key => !['model', ...NUMBER_KEYS].includes(key))
    || typeof data.model !== 'string' || !/^[a-zA-Z0-9_.-]{1,100}$/.test(data.model)
    || NUMBER_KEYS.some(key => !Number.isSafeInteger(data[key]) || Number(data[key]) < 0 || Number(data[key]) > 1_000_000_000_000)
    || Number(data.maxInputTokens) < 1 || Number(data.maxInputTokens) > 1_000_000_000
    || Number(data.maxOutputTokens) < 1 || Number(data.maxOutputTokens) > 1_000_000_000
    || Number(data.inputMicroCnyPerMillion) + Number(data.outputMicroCnyPerMillion) === 0) {
    throw new AiBudgetError('invalid', '请填写有效模型、整数额度和供应商计价，0额度表示暂停新调用');
  }
  return Object.fromEntries(['model', ...NUMBER_KEYS].map(key => [key, data[key]])) as unknown as AiBudgetPolicyInput;
}

/** Integer micro-CNY; round upward, never floating-point under-reserve. */
export function budgetCost(input: number, output: number, policy: Pick<AiBudgetPolicyInput, 'inputMicroCnyPerMillion' | 'outputMicroCnyPerMillion'>): number {
  const value = (BigInt(input) * BigInt(policy.inputMicroCnyPerMillion)
    + BigInt(output) * BigInt(policy.outputMicroCnyPerMillion) + 999_999n) / 1_000_000n;
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new AiBudgetError('invalid', '单次费用上限过大');
  return Number(value);
}

export function chinaBudgetDay(now: Date) {
  const day = new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return { day, resetsAt: new Date(Date.parse(`${day}T00:00:00+08:00`) + 86_400_000).toISOString() };
}
