import { Prisma, type PrismaClient } from '@prisma/client';
import { err, internalError, notFound, ok, validationError, versionConflict, type CommonError } from '@teacher-platform/contracts';
import { createChangelogService, requireChangelogWrite, runWithAutomaticChangelogSuppressed } from '../../shared/changelog/index.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import { encryptFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { createFeedbackWriter } from './create-feedback.js';
import { toParentFeedbackData } from './feedback-record.js';

class Rejected extends Error { constructor(readonly detail: CommonError) { super(detail.message); } }

/** One durable prepared task commits one revision and its encrypted history atomically. */
export async function writeFeedbackRevision(options: { prisma: PrismaClient; cipher?: FieldCipher; taskId: string;
  teacherId: string; taskVersion: number; feedbackId: string; expectedUpdatedAt: string; title: string; content: string; newVersion?: boolean; writeGuard?: (tx: Prisma.TransactionClient) => Promise<void> }) {
  const { prisma, cipher } = options;
  try {
    return await runWithAutomaticChangelogSuppressed(() => prisma.$transaction(async tx => {
      await options.writeGuard?.(tx);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`feedback-revision:${options.teacherId}:${options.taskId}`}))`;
      const task = await tx.feedbackDraftTask.findFirst({ where: { id: options.taskId, teacherId: options.teacherId } });
      if (!task) throw new Rejected(notFound('反馈任务不存在'));
      if (task.resultFeedbackId) return ok({ feedbackId: task.resultFeedbackId });
      if (task.version !== options.taskVersion || task.status !== 'succeeded') throw new Rejected(versionConflict());
      const before = await tx.parentFeedback.findFirst({ where: { id: options.feedbackId, teacherId: options.teacherId, deletedAtTs: null } });
      if (!before) throw new Rejected(notFound('家长反馈不存在'));
      if (before.updatedAtTs.toISOString() !== options.expectedUpdatedAt) throw new Rejected(versionConflict());
      if (before.status === 'archived') throw new Rejected(validationError('归档反馈不可改写，请新建反馈', 'status'));
      const time = await createDatabaseTrustedClock(tx).now();
      if (!time.ok) throw new Rejected(time.error);
      const now = new Date(Math.max(time.value.getTime(), before.updatedAtTs.getTime() + 1));
      let resultId = before.id;
      if (before.status !== 'draft' || options.newVersion) {
        // Reviewed and sent manuscripts remain immutable; the revised text starts a new draft.
        const created = await createFeedbackWriter({ prisma: tx, cipher })({ teacherId: options.teacherId,
          studentId: before.studentId, lessonId: before.lessonId ?? undefined, title: options.title, content: options.content,
          channel: before.channel ?? undefined, clientRequestId: `revision:${task.id}` });
        if (!created.ok) throw new Rejected(created.error);
        resultId = created.value.id;
        const snapshot = await tx.feedbackContextSnapshot.findUnique({ where: { feedbackId: before.id }, include: { evidence: true } });
        if (snapshot) {
          const copy = await tx.feedbackContextSnapshot.create({ data: { teacherId: options.teacherId, feedbackId: resultId,
            windowStartTs: snapshot.windowStartTs, windowEndTs: snapshot.windowEndTs, assembledAtTs: now } });
          if (snapshot.evidence.length) await tx.feedbackEvidence.createMany({ data: snapshot.evidence.map(({ id: _id, snapshotId: _snapshotId, createdAtTs: _created, ...evidence }) => ({ ...evidence, snapshotId: copy.id,
            parentConcerns: evidence.parentConcerns ?? Prisma.JsonNull, followUps: evidence.followUps ?? Prisma.JsonNull })) });
        }
        await requireChangelogWrite(createChangelogService(tx, cipher).recordChange({ teacherId: options.teacherId,
          module: 'feedback', action: 'update', targetType: 'ParentFeedback', targetId: resultId,
          before: null, after: { revisedFromFeedbackId: before.id, title: options.title, content: options.content, status: 'draft' }, source: 'agent-autosave' }));
      } else {
        const changed = await tx.parentFeedback.updateMany({ where: { id: before.id, teacherId: options.teacherId,
          updatedAtTs: before.updatedAtTs, status: 'draft', deletedAtTs: null }, data: {
          title: encryptFieldValue(cipher, options.title), content: encryptFieldValue(cipher, options.content), updatedAtTs: now } });
        if (!changed.count) throw new Rejected(versionConflict());
        const after = await tx.parentFeedback.findUniqueOrThrow({ where: { id: before.id } });
        const snapshot = (row: typeof before) => {
          const data = toParentFeedbackData(row, cipher);
          return { title: data.title, content: data.content, status: data.status, sentAt: data.sentAt?.toISOString() ?? null, updatedAt: data.updatedAt.toISOString() };
        };
        await requireChangelogWrite(createChangelogService(tx, cipher).recordChange({ teacherId: options.teacherId,
          module: 'feedback', action: 'update', targetType: 'ParentFeedback', targetId: before.id,
          before: snapshot(before), after: snapshot(after), source: 'agent-autosave' }));
      }
      const linked = await tx.feedbackDraftTask.updateMany({ where: { id: task.id, teacherId: options.teacherId,
        version: options.taskVersion, status: 'succeeded', resultFeedbackId: null }, data: {
        resultFeedbackId: resultId, status: 'saved', retryable: false, errorCiphertext: null, version: { increment: 1 }, updatedAtTs: now } });
      if (!linked.count) throw new Rejected(versionConflict());
      return ok({ feedbackId: resultId });
    }));
  } catch (failure) {
    if (failure instanceof Rejected) return err(failure.detail);
    if (failure instanceof Prisma.PrismaClientKnownRequestError && ['P2034', 'P2002'].includes(failure.code)) return err(versionConflict());
    return err(internalError('润色正文已保留，但保存未完成，请重试保存'));
  }
}
