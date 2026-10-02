import { validationError, type CommonError, type Result } from '@teacher-platform/contracts';
import type { Confidence, Importance, StudentRecordCategory, Visibility } from '../../features/student-records/index.js';
import { isPlainObject, optionalString, parseOptionalDate, requiredString } from './route-input-validation.js';

export interface CreateRecordBody {
  category: StudentRecordCategory;
  summary: string;
  originalText?: string;
  occurredAt?: Date;
  structuredData?: Record<string, unknown>;
  confidence?: Confidence;
  visibility?: Visibility;
  importance?: Importance;
}

export interface UpdateRecordBody {
  expectedUpdatedAt: string;
  category?: StudentRecordCategory;
  summary?: string;
  occurredAt?: Date;
  structuredData?: Record<string, unknown> | null;
  importance?: Importance;
}

export interface DeleteRecordBody {
  expectedUpdatedAt: string;
  idempotencyKey: string;
}

export function parseCreateRecordBody(body: unknown): Result<CreateRecordBody, CommonError> {
  if (!isPlainObject(body)) return { ok: false, error: validationError('请求体必须是对象', 'body') };

  const category = requiredString(body.category, 'category');
  if (!category.ok) return category;
  const summary = requiredString(body.summary, 'summary');
  if (!summary.ok) return summary;
  const originalText = optionalString(body.originalText, 'originalText');
  if (!originalText.ok) return originalText;
  if (originalText.value !== undefined && !originalText.value.trim()) {
    return { ok: false, error: validationError('originalText 必填', 'originalText') };
  }
  const occurredAt = parseOptionalDate(body.occurredAt, 'occurredAt');
  if (!occurredAt.ok) return occurredAt;
  if (body.structuredData !== undefined && !isPlainObject(body.structuredData)) {
    return { ok: false, error: validationError('structuredData 必须是对象', 'structuredData') };
  }

  const confidence = optionalString(body.confidence, 'confidence');
  if (!confidence.ok) return confidence;
  const visibility = optionalString(body.visibility, 'visibility');
  if (!visibility.ok) return visibility;
  const importance = optionalString(body.importance, 'importance');
  if (!importance.ok) return importance;

  return { ok: true, value: {
    category: category.value as StudentRecordCategory,
    summary: summary.value,
    originalText: originalText.value,
    occurredAt: occurredAt.value,
    structuredData: body.structuredData as Record<string, unknown> | undefined,
    confidence: confidence.value as Confidence | undefined,
    visibility: visibility.value as Visibility | undefined,
    importance: importance.value as Importance | undefined,
  } };
}

export function parseUpdateRecordBody(body: unknown): Result<UpdateRecordBody, CommonError> {
  if (!isPlainObject(body)) return { ok: false, error: validationError('请求体必须是对象', 'body') };
  const expectedUpdatedAt = requiredString(body.expectedUpdatedAt, 'expectedUpdatedAt');
  if (!expectedUpdatedAt.ok) return expectedUpdatedAt;
  const category = optionalString(body.category, 'category');
  if (!category.ok) return category;
  const summary = optionalString(body.summary, 'summary');
  if (!summary.ok) return summary;
  if (summary.value !== undefined && !summary.value.trim()) {
    return { ok: false, error: validationError('summary 不能为空', 'summary') };
  }
  const occurredAt = parseOptionalDate(body.occurredAt, 'occurredAt');
  if (!occurredAt.ok) return occurredAt;
  const importance = optionalString(body.importance, 'importance');
  if (!importance.ok) return importance;
  if (body.structuredData !== undefined && body.structuredData !== null && !isPlainObject(body.structuredData)) {
    return { ok: false, error: validationError('structuredData 必须是对象或 null', 'structuredData') };
  }
  if (category.value === undefined && summary.value === undefined && occurredAt.value === undefined
    && importance.value === undefined && body.structuredData === undefined) {
    return { ok: false, error: validationError('至少提供一项修订内容', 'body') };
  }

  return { ok: true, value: {
    expectedUpdatedAt: expectedUpdatedAt.value,
    category: category.value as StudentRecordCategory | undefined,
    summary: summary.value,
    occurredAt: occurredAt.value,
    structuredData: body.structuredData as Record<string, unknown> | null | undefined,
    importance: importance.value as Importance | undefined,
  } };
}

export function parseDeleteRecordBody(body: unknown): Result<DeleteRecordBody, CommonError> {
  if (!isPlainObject(body)) return { ok: false, error: validationError('请求体必须是对象', 'body') };
  const expectedUpdatedAt = requiredString(body.expectedUpdatedAt, 'expectedUpdatedAt');
  if (!expectedUpdatedAt.ok) return expectedUpdatedAt;
  const idempotencyKey = requiredString(body.idempotencyKey, 'idempotencyKey');
  if (!idempotencyKey.ok) return idempotencyKey;
  if (idempotencyKey.value.length > 128) {
    return { ok: false, error: validationError('idempotencyKey 不能超过 128 个字符', 'idempotencyKey') };
  }
  return { ok: true, value: { expectedUpdatedAt: expectedUpdatedAt.value, idempotencyKey: idempotencyKey.value } };
}
