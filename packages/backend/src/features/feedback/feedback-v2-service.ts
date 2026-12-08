import { createHash } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { err, internalError, notFound, ok, validationError, versionConflict, type CommonError, type Result } from '@teacher-platform/contracts';
import { createFieldCipherFromEnv, decryptFieldValue, decryptJsonFieldValue, encryptFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { createChangelogService, requireChangelogWrite, runWithAutomaticChangelogSuppressed } from '../../shared/changelog/index.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import { createFeedbackDraftTaskService } from './feedback-draft-task-service.js';
import { createFeedbackService } from './feedback-service.js';
import { FEEDBACK_METHODOLOGY, PERIOD_FEEDBACK_STYLE } from './feedback-methodology.js';
import type { FeedbackPeriod, FeedbackSelection } from './feedback-scope.js';
import type { FeedbackDraftContextExecutor, FeedbackDraftEvidence, FeedbackDraftGeneration, ParentFeedbackData } from './types.js';

export interface FeedbackV2DraftInput { teacherId: string; studentId: string; clientRequestId: string; title: string;
  content: string; lessonIds?: string[]; recordIds?: string[]; period?: FeedbackPeriod; rationale?: string;
  evidenceVersions?: Array<{ id: string; type: 'record' | 'assessment' | 'lesson'; sourceVersion: string }> }
export interface FeedbackV2RevisionInput { teacherId: string; feedbackId: string; clientRequestId: string;
  expectedUpdatedAt: string; title: string; content: string; newVersion?: boolean }
export interface FeedbackV2ServiceOptions {
  getClient: () => Promise<PrismaClient>;
  cipher?: FieldCipher;
  /** The app supplies the real cross-domain fact assembler; the feature owns admission/persistence. */
  context: FeedbackDraftContextExecutor;
  writeGuard?: (tx: Prisma.TransactionClient) => Promise<void>;
}
class Rejected extends Error { constructor(readonly detail: CommonError) { super(detail.message); } }

/** Feedback-specific automatic saves; all other teaching commands retain their confirmation boundaries. */
export function createFeedbackV2Service(options: FeedbackV2ServiceOptions) {
  const cipher = options.cipher ?? createFieldCipherFromEnv();
  async function assembly(teacherId: string, studentId: string, selection: FeedbackSelection) {
    const db = await options.getClient();
    let effective = selection;
    if (!selection.period && !selection.lessonIds && !selection.recordIds) {
      const now = await createDatabaseTrustedClock(db).now();
      if (!now.ok) return now;
      if (selection.teacherObservation?.trim()) {
        if (!await db.student.findFirst({ where: { id: studentId, teacherId }, select: { id: true } })) return err(notFound('学生不存在'));
        const at = now.value.toISOString();
        return ok({ studentId, lessonIds: [], evidence: [], windowStart: at, windowEnd: at });
      }
      const recent = await db.studentRecord.findFirst({ where: { teacherId, studentId, redactedAtTs: null,
        reviewStatus: 'confirmed', visibility: 'parent_shareable', category: { not: 'parent_communication' }, occurredAtTs: { lte: now.value } },
      orderBy: [{ occurredAtTs: 'desc' }, { id: 'asc' }], select: { id: true, occurredAtTs: true, structuredData: true } });
      if (!recent) return err(validationError('缺少可用于反馈的已核对课堂事实，请补充一个真实细节', 'evidence'));
      const linked = decryptJsonFieldValue(cipher, recent.structuredData) as { lessonId?: string } | null;
      if (linked?.lessonId) effective = { lessonIds: [linked.lessonId] };
      else {
        // Without an explicit course link, use only the latest teaching day (Beijing time).
        const day = new Date(recent.occurredAtTs.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
        const start = new Date(`${day}T00:00:00+08:00`);
        const records = await db.studentRecord.findMany({ where: { teacherId, studentId, redactedAtTs: null,
          reviewStatus: 'confirmed', visibility: 'parent_shareable', category: { not: 'parent_communication' },
          occurredAtTs: { gte: start, lt: new Date(start.getTime() + 86400_000), lte: now.value } }, orderBy: [{ occurredAtTs: 'desc' }, { id: 'asc' }], select: { id: true }, take: 20 });
        effective = { recordIds: records.map(item => item.id) };
      }
    }
    const result = await options.context.execute({ teacherId, studentId, ...effective });
    if (!result.ok) return result;
    return ok({ ...result.value, evidence: result.value.evidence.map(item => ({ ...item,
      category: item.category ?? null, summary: item.summary ?? null, examName: item.examName ?? null,
      subject: item.subject ?? null, score: item.score ?? null, fullScore: item.fullScore ?? null, previousScore: item.previousScore ?? null,
    })) });
  }
  async function tasks() {
    const db = await options.getClient();
    return createFeedbackDraftTaskService({ prisma: db, getClient: options.getClient, cipher, writeGuard: options.writeGuard,
      context: { execute: input => assembly(input.teacherId, input.studentId, input) },
      generator: { execute: async () => err(validationError('此任务已经由助手成稿，恢复时只重试保存，不重新生成')) } });
  }
  async function receipt(task: import('./types.js').FeedbackDraftTaskData): Promise<Result<{ saved: boolean; feedback: ParentFeedbackData | null; taskId: string;
    viewUrl: string; sent: boolean; expectedVersion?: number; recoverableDraft?: { title: string; content: string }; error?: { message: string; code?: string } | null }, CommonError>> {
    if (task.savedFeedbackId) {
      const db = await options.getClient();
      const current = await createFeedbackService({ prisma: db, cipher }).getFeedback({ teacherId: (await db.feedbackDraftTask.findUniqueOrThrow({ where: { id: task.id } })).teacherId, feedbackId: task.savedFeedbackId });
      if (!current.ok) return current;
      return ok({ saved: true, feedback: current.value, taskId: task.id, viewUrl: `#/feedback?feedbackId=${encodeURIComponent(current.value.id)}&studentId=${encodeURIComponent(current.value.studentId)}`, sent: false });
    }
    return ok({ saved: false, feedback: null, taskId: task.id, expectedVersion: task.version,
      recoverableDraft: task.draft, error: task.error, viewUrl: '#/feedback', sent: false });
  }
  return {
    async context(teacherId: string, studentId: string, selection: FeedbackSelection = {}) {
      const result = await assembly(teacherId, studentId, selection);
      if (!result.ok) return result;
      if (selection.period && !result.value.evidence.length) return err(validationError('这段时间没有已核对且可分享的记录，请调整范围或先补充记录', 'evidence'));
      const db = await options.getClient();
      const history = await db.parentFeedback.findMany({ where: { teacherId, studentId, deletedAtTs: null, status: { not: 'archived' } }, orderBy: { createdAtTs: 'desc' }, take: 3 });
      return ok({ ...result.value, methodology: selection.period ? PERIOD_FEEDBACK_STYLE : FEEDBACK_METHODOLOGY, historyUse: '只用于沟通背景和避免重复，不能当作本次课堂事实',
        history: history.map(row => ({ id: row.id, status: row.status, createdAt: row.createdAtTs.toISOString(),
          title: decryptFieldValue(cipher, row.title), content: decryptFieldValue(cipher, row.content).slice(0, 1500) })) });
    },
    async saveDraft(input: FeedbackV2DraftInput) {
      const db = await options.getClient();
      // An exact retry recovers the existing durable text rather than querying a moving evidence window.
      const existing = await db.feedbackDraftTask.findUnique({ where: { teacherId_clientRequestId: { teacherId: input.teacherId, clientRequestId: input.clientRequestId } } });
      if (existing) {
        const request = decryptJsonFieldValue(cipher, existing.requestCiphertext) as Record<string, unknown>;
        if (request.studentId !== input.studentId || request.title !== input.title || request.content !== input.content
          || JSON.stringify(request.lessonIds) !== JSON.stringify(input.lessonIds) || JSON.stringify(request.recordIds) !== JSON.stringify(input.recordIds)
          || JSON.stringify(request.period) !== JSON.stringify(input.period)
          || request.revisionOfFeedbackId) return err(versionConflict());
        const retried = await (await tasks()).retry({ teacherId: input.teacherId, taskId: existing.id, expectedVersion: existing.version, clientRequestId: input.clientRequestId });
        return retried.ok ? receipt(retried.value.task) : retried;
      }
      const context = await assembly(input.teacherId, input.studentId, input);
      if (!input.evidenceVersions?.length) return err(validationError('缺少准备阶段的事实版本，请先读取事实后成稿', 'evidenceVersions'));
      const changed = !context.ok || input.evidenceVersions.length !== context.value.evidence.length
        || context.value.evidence.some(item => !input.evidenceVersions!.some(ref => ref.id === item.id && ref.type === item.type && ref.sourceVersion === item.sourceVersion));
      const time = await createDatabaseTrustedClock(db).now(); if (!time.ok) return time;
      const generation: FeedbackDraftGeneration = context.ok && !changed
        ? { ...context.value, lessonIds: context.value.lessonIds ?? [], rationale: input.rationale ?? '' }
        : { evidence: [], lessonIds: [], windowStart: time.value.toISOString(), windowEnd: time.value.toISOString(), rationale: '准备阶段的依据已失效，旧正文仅供恢复，不可保存为正式反馈' };
      const saved = await (await tasks()).savePrepared({ ...input, autoSave: true, generation, evidenceChanged: changed });
      return saved.ok ? receipt(saved.value.task) : saved;
    },
    async reviseDraft(input: FeedbackV2RevisionInput) {
      const db = await options.getClient();
      const before = await db.parentFeedback.findFirst({ where: { id: input.feedbackId, teacherId: input.teacherId, deletedAtTs: null } });
      if (!before) return err(notFound('家长反馈不存在'));
      const snapshot = await createFeedbackService({ prisma: db, cipher }).getFeedbackSnapshot({ teacherId: input.teacherId, feedbackId: input.feedbackId });
      const generation: FeedbackDraftGeneration = { lessonIds: before.lessonId ? [before.lessonId] : [],
        evidence: snapshot.ok ? snapshot.value.evidence.filter((item): item is FeedbackDraftEvidence => Boolean(item.id) && item.type !== 'teacher_observation') : [],
        windowStart: snapshot.ok ? snapshot.value.windowStart ?? before.createdAtTs.toISOString() : before.createdAtTs.toISOString(),
        windowEnd: snapshot.ok ? snapshot.value.windowEnd ?? before.createdAtTs.toISOString() : before.createdAtTs.toISOString(), rationale: '沿用原反馈事实，只调整表达' };
      const saved = await (await tasks()).savePrepared({ teacherId: input.teacherId, studentId: before.studentId,
        clientRequestId: input.clientRequestId, title: input.title, content: input.content, autoSave: true, generation,
        revisionOfFeedbackId: before.id, expectedUpdatedAt: input.expectedUpdatedAt, newVersion: input.newVersion ?? false });
      return saved.ok ? receipt(saved.value.task) : saved;
    },
    async deleteDraft(teacherId: string, feedbackId: string, input: { clientRequestId: string; expectedUpdatedAt: string }) {
      if (!input?.clientRequestId?.trim() || input.clientRequestId.length > 128 || typeof input.expectedUpdatedAt !== 'string') return err(validationError('删除请求编号和反馈版本必填'));
      const fingerprint = createHash('sha256').update(JSON.stringify({ kind: 'feedback-delete', feedbackId, expectedUpdatedAt: input.expectedUpdatedAt })).digest('hex');
      try {
        const db = await options.getClient();
        return await runWithAutomaticChangelogSuppressed(() => db.$transaction(async tx => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`feedback-delete:${teacherId}:${input.clientRequestId}`}))`;
          const previous = await tx.webMutationReceipt.findUnique({ where: { teacherId_clientRequestId: { teacherId, clientRequestId: input.clientRequestId } } });
          if (previous) {
            if (previous.fingerprint !== fingerprint) throw new Rejected(versionConflict());
            return ok({ feedbackId, deleted: true, replayed: true });
          }
          const before = await tx.parentFeedback.findFirst({ where: { id: feedbackId, teacherId, deletedAtTs: null } });
          if (!before) throw new Rejected(notFound('家长反馈不存在'));
          if (before.status !== 'draft') throw new Rejected(validationError('仅可删除草稿；已核对或发送的反馈请归档', 'status'));
          if (before.updatedAtTs.toISOString() !== input.expectedUpdatedAt) throw new Rejected(versionConflict());
          const now = await createDatabaseTrustedClock(tx).now();
          if (!now.ok) throw new Rejected(now.error);
          const changed = await tx.parentFeedback.updateMany({ where: { id: feedbackId, teacherId, status: 'draft', updatedAtTs: before.updatedAtTs, deletedAtTs: null },
            data: { deletedAtTs: now.value, updatedAtTs: now.value } });
          if (!changed.count) throw new Rejected(versionConflict());
          await requireChangelogWrite(createChangelogService(tx, cipher).recordChange({ teacherId, module: 'feedback', action: 'delete', targetType: 'ParentFeedback', targetId: feedbackId,
            before: { status: 'draft' }, after: { deleted: true }, source: 'manual-web' }));
          await tx.webMutationReceipt.create({ data: { teacherId, clientRequestId: input.clientRequestId, fingerprint,
            ciphertext: encryptFieldValue(cipher, JSON.stringify({ feedbackId, deleted: true })) } });
          return ok({ feedbackId, deleted: true, replayed: false });
        }));
      } catch (failure) {
        if (failure instanceof Rejected) return err(failure.detail);
        if (failure instanceof Prisma.PrismaClientKnownRequestError && ['P2034', 'P2002'].includes(failure.code)) return err(versionConflict());
        return err(internalError('反馈尚未删除，请稍后重试'));
      }
    },
  };
}
