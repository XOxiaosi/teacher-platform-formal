import type { Prisma } from '@prisma/client';
import { decryptFieldValue, encryptFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';

export const COMMUNICATION_CREATE_RECEIPT_OPERATION = 'communication-create';

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function communicationReceiptTarget(value: unknown, teacherId: string): string | null {
  if (!isObject(value)) return null;
  const marker = isObject(value.__receipt) ? value.__receipt : null;
  if (marker?.operation === COMMUNICATION_CREATE_RECEIPT_OPERATION
    && typeof marker.targetRecordId === 'string') return marker.targetRecordId;

  // Older receipts stored the result itself. Recognize only the exact owned
  // communication record/detail pair; other WebMutationReceipt operations stay intact.
  const record = isObject(value.record) ? value.record : null;
  const detail = isObject(value.detail) ? value.detail : null;
  if (record?.category === 'parent_communication'
    && record.teacherId === teacherId
    && typeof record.id === 'string'
    && detail?.teacherId === teacherId
    && detail.studentRecordId === record.id) return record.id;
  return null;
}

export async function redactCommunicationCreateReceipts(
  tx: Prisma.TransactionClient,
  teacherId: string,
  recordIds: ReadonlySet<string>,
  cipher: FieldCipher | undefined,
): Promise<void> {
  if (recordIds.size === 0) return;
  const receipts = await tx.webMutationReceipt.findMany({
    where: { teacherId },
    select: { id: true, ciphertext: true },
    orderBy: { id: 'asc' },
  });
  for (const receipt of receipts) {
    let payload: unknown;
    try { payload = JSON.parse(decryptFieldValue(cipher, receipt.ciphertext)) as unknown; }
    catch { continue; }
    const recordId = communicationReceiptTarget(payload, teacherId);
    if (!recordId || !recordIds.has(recordId)) continue;
    const ciphertext = encryptFieldValue(cipher, JSON.stringify({
      __receipt: { operation: COMMUNICATION_CREATE_RECEIPT_OPERATION, targetRecordId: recordId, redacted: true },
    }));
    const changed = await tx.webMutationReceipt.updateMany({
      where: { id: receipt.id, teacherId, ciphertext: receipt.ciphertext },
      data: { ciphertext },
    });
    if (changed.count !== 1) throw new Error('Communication receipt changed while redacting its record');
  }
}
