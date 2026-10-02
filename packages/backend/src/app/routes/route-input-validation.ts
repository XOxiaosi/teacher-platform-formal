import { validationError, type CommonError, type Result } from '@teacher-platform/contracts';

export function requiredString(value: unknown, field: string): Result<string, CommonError> {
  if (typeof value !== 'string' || value.trim() === '') {
    return { ok: false, error: validationError(`${field} 必填`, field) };
  }
  return { ok: true, value };
}

export function optionalString(value: unknown, field: string): Result<string | undefined, CommonError> {
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== 'string') {
    return { ok: false, error: validationError(`${field} 必须是字符串`, field) };
  }
  return { ok: true, value };
}

export function parseOptionalDate(value: unknown, field: string): Result<Date | undefined, CommonError> {
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== 'string' || value.trim() === '') {
    return { ok: false, error: validationError(`${field} 必须是带时区的 RFC3339 字符串`, field) };
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return { ok: false, error: validationError(`${field} 不是有效日期`, field) };
  return { ok: true, value: new Date(parsed) };
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
