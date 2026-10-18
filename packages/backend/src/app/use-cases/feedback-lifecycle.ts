import { createHash } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { err, internalError, notFound, ok, validationError, versionConflict, type CommonError, type Result } from '@teacher-platform/contracts';
import { createFeedbackStatusActionExecutor } from '../confirmation/feedback-status-action-executor.js';
import { createChangelogService } from '../../shared/changelog/index.js';
import { createFieldCipherFromEnv, decryptFieldValue, encryptFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { toParentFeedbackData } from '../../features/feedback/feedback-record.js';
import type { FeedbackStatus } from '../../features/feedback/types.js';
import type { ModerationAdapter } from '../../shared/platform-services/index.js';

class Rejected extends Error { constructor(readonly detail: CommonError) { super(detail.message); } }
function unwrap<T>(result: Result<T, CommonError>): T { if (!result.ok) throw new Rejected(result.error); return result.value; }
export interface FeedbackStatusCommand { clientRequestId: string; expectedUpdatedAt: string; status: FeedbackStatus; sentAt?: string }

/** Formal manual actions reuse the confirmation command, with their own durable receipt. */
export function createFeedbackLifecycle(options: { getClient: () => Promise<PrismaClient>; cipher?: FieldCipher; moderation?: ModerationAdapter }) {
  const cipher = options.cipher ?? createFieldCipherFromEnv();
  return {
    async changeStatus(teacherId: string, feedbackId: string, input: FeedbackStatusCommand) {
      if (!input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(key => !['clientRequestId', 'expectedUpdatedAt', 'status', 'sentAt'].includes(key))
        || typeof input.clientRequestId !== 'string' || !input.clientRequestId.trim() || input.clientRequestId.length > 128) {
        return err(validationError('反馈操作参数不正确'));
      }
      const fingerprint = createHash('sha256').update(JSON.stringify({ operation: 'feedback-status', feedbackId,
        expectedUpdatedAt: input.expectedUpdatedAt, status: input.status, sentAt: input.sentAt })).digest('hex');
      try {
        const prisma = await options.getClient();
        return await prisma.$transaction(async tx => {
          const receipt = await tx.webMutationReceipt.findUnique({ where: { teacherId_clientRequestId: { teacherId, clientRequestId: input.clientRequestId } } });
          if (receipt) {
            if (receipt.fingerprint !== fingerprint) throw new Rejected(versionConflict());
            return ok(JSON.parse(decryptFieldValue(cipher, receipt.ciphertext)) as { feedbackId: string; status: FeedbackStatus; updatedAt: string });
          }
          unwrap(await createFeedbackStatusActionExecutor({ tx, cipher, moderation: options.moderation, source: 'manual-web' }).execute({
            pendingActionId: input.clientRequestId, teacherId, target: { type: 'ParentFeedback', id: feedbackId },
            parameters: { feedbackId, expectedUpdatedAt: input.expectedUpdatedAt, status: input.status,
              ...(input.sentAt !== undefined && { sentAt: input.sentAt }) },
          }));
          const row = await tx.parentFeedback.findFirstOrThrow({ where: { teacherId, id: feedbackId } });
          const result = { feedbackId, status: row.status as FeedbackStatus, updatedAt: row.updatedAtTs.toISOString() };
          await tx.webMutationReceipt.create({ data: { teacherId, clientRequestId: input.clientRequestId, fingerprint,
            ciphertext: encryptFieldValue(cipher, JSON.stringify(result)) } });
          return ok(result);
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      } catch (failure) {
        if (failure instanceof Rejected) return err(failure.detail);
        if (failure instanceof Prisma.PrismaClientKnownRequestError && ['P2034', 'P2002'].includes(failure.code)) return err(versionConflict());
        return err(internalError('反馈状态未更新，请刷新核对后重试'));
      }
    },
    async history(teacherId: string, feedbackId: string, page = 1) {
      if (!Number.isSafeInteger(page) || page < 1) return err(validationError('历史页码不正确', 'page'));
      try {
        const prisma = await options.getClient();
        const current = await prisma.parentFeedback.findFirst({ where: { id: feedbackId, teacherId, deletedAtTs: null } });
        if (!current) return err(notFound('家长反馈不存在'));
        const history = await createChangelogService(prisma, cipher).queryChangeLogs({ teacherId, targetType: 'ParentFeedback', targetId: feedbackId, page, pageSize: 20 });
        if (!history.ok) return history;
        const snapshot = (value: Record<string, unknown> | null) => value ? {
          title: typeof value.title === 'string' ? value.title : null,
          content: typeof value.content === 'string' ? value.content : null,
          status: typeof value.status === 'string' ? value.status : null,
          sentAt: typeof value.sentAt === 'string' ? value.sentAt : null,
        } : null;
        return ok({ current: toParentFeedbackData(current, cipher), total: history.value.total,
          items: history.value.items.map(item => ({ id: item.id, timestamp: item.timestamp.toISOString(),
            action: item.action, before: snapshot(item.before), after: snapshot(item.after) })) });
      } catch { return err(internalError('反馈历史读取失败')); }
    },
  };
}
export type FeedbackLifecycle = ReturnType<typeof createFeedbackLifecycle>;
