/** Convert the existing yuan API value to exact positive PostgreSQL integer cents. */
export function paymentAmountCents(amount: unknown): number | undefined {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return undefined;
  const cents = Math.round(amount * 100);
  return cents > 0 && cents <= 2147483647 && cents / 100 === amount ? cents : undefined;
}
