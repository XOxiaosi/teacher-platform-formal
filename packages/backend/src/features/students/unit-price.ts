export function validUnitPrice(value: unknown): value is number | null {
  return value === null || typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2_147_483_647;
}
