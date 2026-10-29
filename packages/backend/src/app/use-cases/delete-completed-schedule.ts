import { createHash } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { err, internalError, ok, validationError, versionConflict, type CommonError, type Result } from '@teacher-platform/contracts';
import { createChangelogService, runWithAutomaticChangelogSuppressed } from '../../shared/changelog/index.js';
import { createFieldCipherFromEnv, decryptJsonFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { executeCompletedScheduleVoid, previewCompletedScheduleVoid } from '../confirmation/completed-schedule-void.js';

type DeleteInput = { scheduleId: string; expectedUpdatedAt: string; clientRequestId: string };
export type CourseDeletionReceipt = { summary: string };
class DeleteRollback extends Error {
  constructor(readonly result: Result<CourseDeletionReceipt, CommonError>) { super('course deletion rollback'); }
}

/** The explicit delete button is the command; no second confirmation is created. */
export function createDeleteCompletedSchedule(options: { getClient: () => Promise<PrismaClient>; cipher?: FieldCipher }) {
  const cipher = options.cipher ?? createFieldCipherFromEnv();
  return async (teacherId: string, input: DeleteInput): Promise<Result<CourseDeletionReceipt, CommonError>> => {
    if (!input.expectedUpdatedAt || !Number.isFinite(Date.parse(input.expectedUpdatedAt))) return err(validationError('课程版本缺失，请刷新课程后重试', 'expectedUpdatedAt'));
    const fingerprint = createHash('sha256').update(JSON.stringify({ kind: 'delete-completed', ...input })).digest('hex');
    const prisma = await options.getClient();
    return runWithAutomaticChangelogSuppressed(async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          return await prisma.$transaction(async tx => {
            const fail = (result: Result<CourseDeletionReceipt, CommonError>): never => { throw new DeleteRollback(result); };
            const previous = await tx.schedulingWebMutationReceipt.findFirst({ where: { teacherId, clientRequestId: input.clientRequestId } });
            if (previous) {
              if (previous.fingerprint !== fingerprint) return fail(err(versionConflict()));
              const saved = await tx.changeLog.findFirst({ where: { teacherId, module: 'scheduling', targetType: 'ScheduleDeletionReceipt', targetId: input.clientRequestId, action: 'delete' } });
              const receipt = saved ? decryptJsonFieldValue(cipher, saved.after) as Record<string, unknown> : null;
              if (!receipt || receipt.scheduleId !== input.scheduleId || typeof receipt.summary !== 'string') return fail(err(internalError('删除回执暂时无法读取，请使用同一请求重试')));
              return ok({ summary: receipt.summary });
            }
            const preview = await previewCompletedScheduleVoid(tx, teacherId, input.scheduleId, cipher);
            if (!preview.ok) return fail(preview);
            if (preview.value.scheduleVersion !== input.expectedUpdatedAt) return fail(err(versionConflict()));
            const deleted = await executeCompletedScheduleVoid(tx, teacherId, preview.value, cipher);
            if (!deleted.ok) return fail(deleted);
            const receipt = { summary: `已删除 1 堂已完成课程及逐人出勤；${preview.value.rows.map(row => `${row.studentName}已退回 ${row.refund} 次，剩余 ${row.balance + row.refund} 次`).join('；')}。原扣课及退回流水已保留。` };
            const audit = await createChangelogService(tx, cipher).recordChange({ teacherId, module: 'scheduling', action: 'delete', targetType: 'ScheduleDeletionReceipt', targetId: input.clientRequestId,
              before: null, after: { scheduleId: input.scheduleId, ...receipt }, source: 'manual' });
            if (!audit.ok) return fail(audit);
            await tx.schedulingWebMutationReceipt.create({ data: { teacherId, clientRequestId: input.clientRequestId, fingerprint } });
            return ok(receipt);
          }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        } catch (caught) {
          if (caught instanceof DeleteRollback) return caught.result;
          // The ledger revision uses raw SQL, whose serialization/deadlock
          // failures surface as P2010 rather than Prisma's usual P2034.
          if (caught instanceof Prisma.PrismaClientKnownRequestError && (['P2002', 'P2034'].includes(caught.code)
            || (caught.code === 'P2010' && ['40001', '40P01'].includes(String(caught.meta?.code))))) {
            if (attempt < 2) continue;
            return err(versionConflict());
          }
          return err(internalError('删除结果暂时无法确认，请使用同一请求重试'));
        }
      }
      return err(versionConflict());
    });
  };
}
