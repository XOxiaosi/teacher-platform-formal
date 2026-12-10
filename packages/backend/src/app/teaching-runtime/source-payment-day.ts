/** One interpretation for both omitted and explicitly supplied payment dates.
 * The year and relative day come from the transaction clock, never the model. */
export function sourcePaymentDay(source: string, now: Date, expectedDay?: string): string | undefined {
  const local = new Date(now.getTime() + 8 * 3600000);
  const days = new Set<string>();
  const add = (year: number, month: number, day: number) => {
    const value = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const date = new Date(`${value}T00:00:00Z`);
    if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value) days.add(value);
    else days.add('invalid');
  };
  for (const match of source.matchAll(/(?:(\d{4})[-/年])?(\d{1,2})[-/月](\d{1,2})(?:日|号)?/gu)) {
    add(match[1] ? Number(match[1]) : local.getUTCFullYear(), Number(match[2]), Number(match[3]));
  }
  for (const match of source.matchAll(/前天|昨天|今天|今日/gu)) {
    const offset = match[0] === '前天' ? 2 : match[0] === '昨天' ? 1 : 0;
    days.add(new Date(local.getTime() - offset * 86400000).toISOString().slice(0, 10));
  }
  if (!days.size && !/\d{4}[-/年]|\d{1,2}月|上周|上个月|明天|后天/u.test(source)) return local.toISOString().slice(0, 10);
  if (days.has('invalid')) return;
  return expectedDay ? days.has(expectedDay) ? expectedDay : undefined : days.size === 1 ? [...days][0] : undefined;
}

export function paymentLocalDay(value: unknown): string | undefined {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? new Date(time + 8 * 3600000).toISOString().slice(0, 10) : undefined;
}
