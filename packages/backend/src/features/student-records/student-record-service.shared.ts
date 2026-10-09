import type { Prisma, PrismaClient } from '@prisma/client';
import type { FieldCipher } from '../../shared/field-encryption/index.js';
import {
  decryptFieldValue,
  decryptJsonFieldValue,
} from '../../shared/field-encryption/index.js';
import { CHANGELOG_WRITE_FAILED_MESSAGE, type ChangelogFactory } from '../../shared/changelog/index.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import type { StudentRecordData } from './types.js';

export type RecordPrismaClient = PrismaClient | Prisma.TransactionClient;

export interface StudentRecordDeletionCallbacks {
  /** New deferred AI intents retain their source until the linked record is erased. */
  redactDeferredIntentReceipts?: (
    tx: Prisma.TransactionClient, teacherId: string, recordIds: ReadonlySet<string>,
    cipher: FieldCipher | undefined, at: Date,
  ) => Promise<void>;
  redactCommunicationCreateReceipts: (
    tx: Prisma.TransactionClient,
    teacherId: string,
    recordIds: ReadonlySet<string>,
    cipher: FieldCipher | undefined,
  ) => Promise<void>;
  redactCaptureSources: (
    tx: Prisma.TransactionClient,
    teacherId: string,
    sources: readonly { sourceEntityType: string | null; sourceEntityId: string | null }[],
    at: Date,
  ) => Promise<{ eventIds: string[]; candidateIds: string[] }>;
}

export interface StudentRecordsServiceOptions {
  getClient: () => Promise<RecordPrismaClient>;
  cipher?: FieldCipher;
  changelogFactory?: ChangelogFactory;
  /** Required for deleteRecord to run; absent callbacks fail closed. */
  deletionCallbacks?: StudentRecordDeletionCallbacks;
}

export type StudentRecordsResolver = () => Promise<{
  prisma: RecordPrismaClient;
  trustedClock: ReturnType<typeof createDatabaseTrustedClock>;
}>;

export const CATEGORIES = [
  'assessment',
  'lesson_observation',
  'parent_communication',
  'learning_state',
  'homework',
  'goal',
  'achievement',
  'concern',
  'agreement',
  'follow_up',
  'general_note',
] as const;
export const CONFIDENCES = ['high', 'medium', 'low'] as const;
export const VISIBILITIES = ['internal_only', 'parent_shareable', 'needs_review'] as const;
export const IMPORTANCES = ['normal', 'important', 'critical'] as const;
export const AUDIT_FAILURE_PUBLIC_MESSAGE = '审计日志写入失败';

export const RFC3339_TZ_PATTERN =
  /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d{1,9})?([Zz]|[+-]\d{2}:\d{2})$/;

export function isChangelogWriteFailure(error: unknown): boolean {
  return error instanceof Error && error.message === CHANGELOG_WRITE_FAILED_MESSAGE;
}

export function isStudentRecordsServiceOptions(
  value: RecordPrismaClient | StudentRecordsServiceOptions,
): value is StudentRecordsServiceOptions {
  return typeof value === 'object'
    && value !== null
    && typeof (value as StudentRecordsServiceOptions).getClient === 'function';
}

export function parseExpectedVersion(value: string): number | null {
  const trimmed = value.trim();
  const parsed = Date.parse(trimmed);
  if (!RFC3339_TZ_PATTERN.test(trimmed) || Number.isNaN(parsed)) return null;
  return parsed;
}

export function toRecordData(record: any, cipher: FieldCipher | undefined): StudentRecordData {
  return {
    id: record.id,
    teacherId: record.teacherId,
    studentId: record.studentId,
    sourceRecordId: record.sourceRecordId,
    category: record.category,
    occurredAt: record.occurredAtTs,
    summary: decryptFieldValue(cipher, record.summary),
    structuredData: decryptJsonFieldValue(cipher, record.structuredData) as Record<string, unknown> | null,
    confidence: record.confidence,
    reviewStatus: record.reviewStatus,
    visibility: record.visibility,
    importance: record.importance,
    supersedesId: record.supersedesId,
    createdAt: record.createdAtTs,
    updatedAt: record.updatedAtTs,
  };
}
