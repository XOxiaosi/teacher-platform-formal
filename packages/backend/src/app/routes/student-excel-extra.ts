import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import { createFieldCipherFromEnv, encryptFieldValue } from '../../shared/field-encryption/index.js';
import { createChangelogService, runWithAutomaticChangelogSuppressed } from '../../shared/changelog/index.js';

/** Preserve unsupported spreadsheet columns as encrypted, reviewable source evidence. */
export async function importExcelExtra(tx: Prisma.TransactionClient, teacherId: string, studentId: string, sourceId: string, text: string) {
  const now = await createDatabaseTrustedClock(tx).now();
  if (!now.ok) throw new Error('IMPORT_CLOCK_FAILED');
  const cipher = createFieldCipherFromEnv();
  await runWithAutomaticChangelogSuppressed(async () => {
    const source = await tx.studentSourceRecord.create({ data: { teacherId, studentId, sourceType: 'import', sourceEntityType: 'ExcelRow', sourceEntityId: sourceId,
      occurredAtTs: now.value, rawText: encryptFieldValue(cipher, text), contentHash: createHash('sha256').update(text).digest('hex'), captureStatus: 'captured', createdAtTs: now.value, updatedAtTs: now.value } });
    const record = await tx.studentRecord.create({ data: { teacherId, studentId, sourceRecordId: source.id, category: 'general_note',
      occurredAtTs: now.value, summary: encryptFieldValue(cipher, `Excel 导入的待核对资料：\n${text}`), confidence: 'high', reviewStatus: 'candidate', visibility: 'needs_review', importance: 'normal', createdAtTs: now.value, updatedAtTs: now.value } });
    const audit = await createChangelogService(tx, cipher).recordChange({ teacherId, module: 'student-records', action: 'create', targetType: 'StudentRecord', targetId: record.id,
      before: null, after: { category: 'general_note', reviewStatus: 'candidate', sourceType: 'import' }, source: 'manual' });
    if (!audit.ok) throw new Error('IMPORT_EXTRA_AUDIT_FAILED');
  });
}
