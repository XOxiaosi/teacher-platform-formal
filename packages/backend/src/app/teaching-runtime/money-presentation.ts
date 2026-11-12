/** Keep numeric compatibility while giving the model an unambiguous display value. */
export function moneyPresentation(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(moneyPresentation);
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
  const row = Object.fromEntries(Object.entries(value).map(([k,v])=>[k,moneyPresentation(v)]));
  const paidAt = row.paidAt ?? row.paidAtTs;
  if (paidAt instanceof Date || typeof paidAt === 'string') {
    const timestamp = paidAt instanceof Date ? paidAt.getTime() : Date.parse(paidAt);
    if (Number.isFinite(timestamp)) row.paidAtDisplay = `${new Date(timestamp + 8 * 3600000).toISOString().slice(0,10)}（北京时间）`;
  }
  if (typeof row.amount === 'number' && Number.isFinite(row.amount)) {
    row.amountUnit = '元'; row.amountDisplay = `${row.amount.toFixed(2)}元`;
  }
  if (typeof row.amountCents === 'number' && Number.isSafeInteger(row.amountCents)) {
    row.amountCentsUnit = '分'; row.amountCentsDisplay = `${(row.amountCents/100).toFixed(2)}元`;
  }
  if (typeof row.unitPriceCents === 'number' && Number.isSafeInteger(row.unitPriceCents)) {
    row.unitPriceCentsUnit = '分/节'; row.unitPriceDisplay = `${(row.unitPriceCents/100).toFixed(2)}元/节`;
  }
  return row;
}
