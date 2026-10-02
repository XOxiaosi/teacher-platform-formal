import { Prisma, type PrismaClient } from '@prisma/client';
import { createHash } from 'node:crypto';
import { err, internalError, notFound, ok, validationError, versionConflict, type CommonError, type Result } from '@teacher-platform/contracts';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import { REQUIREMENT_CATEGORIES, REQUIREMENT_PRIORITIES, REQUIREMENT_STATUSES } from '../../shared/requirement-domain/index.js';

const sourceType = 'support_form';
const include = { replies: { orderBy: [{ createdAtTs: 'asc' as const }, { id: 'asc' as const }] } };
type SupportRecord = Prisma.UserRequirementGetPayload<{ include: typeof include }>;
export type SupportFeedbackItem = ReturnType<typeof toItem>;
export interface SupportSubmission {
  submissionKey: string;
  title: string;
  description: string;
  category: string;
  shareExcerpt?: boolean;
  attachmentExcerpt?: string;
}
export interface SupportFilters { page?: number; pageSize?: number; status?: string; category?: string; priority?: string }
export interface SupportChanges { status?: string; priority?: string; category?: string; linkedDesignDoc?: string; linkedTaskId?: string; linkedCommitSha?: string }
const validKey = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{16,100}$/.test(value);
const validText = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= max;

function toItem(record: SupportRecord) {
  return {
    id: record.id, teacherId: record.teacherId, verbatimQuote: record.verbatimQuote,
    contextSummary: record.contextSummary, attachmentExcerpt: record.attachmentExcerpt,
    sourceType: record.sourceType, sourceDbName: null, sourceTurnId: null, parsedIntent: null,
    category: record.category, priority: record.priority, status: record.status,
    linkedDesignDoc: record.linkedDesignDoc, linkedTaskId: record.linkedTaskId, linkedCommitSha: record.linkedCommitSha,
    occurredAtTs: record.occurredAtTs.toISOString(), createdAtTs: record.createdAtTs.toISOString(), updatedAtTs: record.updatedAtTs.toISOString(),
    replies: record.replies.map(reply => ({ id: reply.id, body: reply.body, createdAtTs: reply.createdAtTs.toISOString() })),
  };
}

/** Teacher responses deliberately exclude internal engineering links and administrator identity. */
export function teacherSupportItem(item: SupportFeedbackItem) {
  return {
    id: item.id, title: item.contextSummary ?? '', description: item.verbatimQuote,
    attachmentExcerpt: item.attachmentExcerpt, category: item.category, status: item.status,
    createdAtTs: item.createdAtTs, updatedAtTs: item.updatedAtTs, replies: item.replies,
  };
}

function validateChanges(changes: SupportChanges): CommonError | undefined {
  const allowed = ['status', 'priority', 'category', 'linkedDesignDoc', 'linkedTaskId', 'linkedCommitSha'];
  if (Object.keys(changes).some(key => !allowed.includes(key))) return validationError('不支持修改该字段', 'changes');
  if (Object.values(changes).some(value => typeof value !== 'string' || value.length > 500)) return validationError('修改内容无效', 'changes');
  if (changes.status !== undefined && !REQUIREMENT_STATUSES.includes(changes.status as typeof REQUIREMENT_STATUSES[number])) return validationError('状态无效', 'status');
  if (changes.priority !== undefined && !REQUIREMENT_PRIORITIES.includes(changes.priority as typeof REQUIREMENT_PRIORITIES[number])) return validationError('优先级无效', 'priority');
  if (changes.category !== undefined && !REQUIREMENT_CATEGORIES.includes(changes.category as typeof REQUIREMENT_CATEGORIES[number])) return validationError('分类无效', 'category');
}

export type SupportFeedbackClient = Pick<PrismaClient, 'userRequirement' | '$transaction' | '$queryRaw'>;
export function createSupportFeedbackService(getClient: () => Promise<SupportFeedbackClient>) {
  async function safe<T>(work: () => Promise<Result<T, CommonError>>): Promise<Result<T, CommonError>> {
    try { return await work(); } catch { return err(internalError('问题反馈服务暂不可用，请保留输入后重试')); }
  }
  return {
    async submit(teacherId: string, input: SupportSubmission): Promise<Result<SupportFeedbackItem, CommonError>> {
      if (!teacherId || !validKey(input.submissionKey)) return err(validationError('提交编号无效', 'submissionKey'));
      if (!validText(input.title, 120) || !validText(input.description, 6000)) return err(validationError('请填写问题标题（最多120字）和具体情况（最多6000字）', 'description'));
      if (!REQUIREMENT_CATEGORIES.includes(input.category as typeof REQUIREMENT_CATEGORIES[number])) return err(validationError('问题分类无效', 'category'));
      if (input.shareExcerpt !== undefined && typeof input.shareExcerpt !== 'boolean') return err(validationError('请明确是否附带片段', 'shareExcerpt'));
      if (input.attachmentExcerpt !== undefined && (typeof input.attachmentExcerpt !== 'string' || input.attachmentExcerpt.length > 4000)) return err(validationError('补充片段最多4000字', 'attachmentExcerpt'));
      if (input.attachmentExcerpt?.trim() && input.shareExcerpt !== true) return err(validationError('请确认是否提交补充片段', 'shareExcerpt'));
      const excerpt = input.shareExcerpt ? input.attachmentExcerpt?.trim() || null : null;
      const submissionFingerprint = createHash('sha256').update(JSON.stringify([input.title.trim(), input.description.trim(), input.category, excerpt])).digest('hex');
      return safe(async () => {
        const prisma = await getClient();
        const where = { teacherId_submissionKey: { teacherId, submissionKey: input.submissionKey } };
        const replay = (record: SupportRecord) => record.sourceType === sourceType && (record.submissionFingerprint
          ? record.submissionFingerprint === submissionFingerprint
          : record.contextSummary === input.title.trim() && record.verbatimQuote === input.description.trim() && record.attachmentExcerpt === excerpt)
          ? ok(toItem(record)) : err(versionConflict());
        const existing = await prisma.userRequirement.findUnique({ where, include });
        if (existing) return replay(existing);
        const clock = await createDatabaseTrustedClock(prisma).now();
        if (!clock.ok) return clock;
        try {
          return ok(toItem(await prisma.userRequirement.create({ data: {
            teacherId, submissionKey: input.submissionKey, submissionFingerprint, sourceType, contextSummary: input.title.trim(),
            verbatimQuote: input.description.trim(), attachmentExcerpt: excerpt, category: input.category,
            status: 'new', priority: 'normal', occurredAtTs: clock.value, createdAtTs: clock.value, updatedAtTs: clock.value,
          }, include })));
        } catch (error) {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            const winner = await prisma.userRequirement.findUnique({ where, include });
            if (winner) return replay(winner);
          }
          throw error;
        }
      });
    },

    async list(teacherId: string | undefined, filters: SupportFilters = {}) {
      const page = filters.page ?? 1; const pageSize = filters.pageSize ?? 20;
      if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) return err(validationError('分页参数无效', 'page'));
      const invalid = validateChanges({ ...filters.status && { status: filters.status }, ...filters.category && { category: filters.category }, ...filters.priority && { priority: filters.priority } });
      if (invalid) return err(invalid);
      return safe(async () => {
        const prisma = await getClient();
        const where = { sourceType, ...(teacherId !== undefined && { teacherId }),
          ...(filters.status && { status: filters.status }), ...(filters.category && { category: filters.category }), ...(filters.priority && { priority: filters.priority }) };
        const [rows, total] = await prisma.$transaction([
          prisma.userRequirement.findMany({ where, include, orderBy: [{ occurredAtTs: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
          prisma.userRequirement.count({ where }),
        ]);
        return ok({ items: rows.map(toItem), total });
      });
    },

    async detail(id: string, teacherId?: string) {
      return safe(async () => {
        const prisma = await getClient();
        const row = await prisma.userRequirement.findFirst({ where: { id, sourceType, ...(teacherId !== undefined && { teacherId }) }, include });
        return row ? ok(toItem(row)) : err(notFound('问题记录不存在'));
      });
    },

    async summary() {
      return safe(async () => {
        const prisma = await getClient(); const where = { sourceType };
        const [total, byStatus, byPriority, byCategory, recent] = await prisma.$transaction([
          prisma.userRequirement.count({ where }),
          prisma.userRequirement.groupBy({ by: ['status'], where, _count: { _all: true } }),
          prisma.userRequirement.groupBy({ by: ['priority'], where, _count: { _all: true } }),
          prisma.userRequirement.groupBy({ by: ['category'], where, _count: { _all: true } }),
          prisma.userRequirement.findMany({ where, take: 20, orderBy: { occurredAtTs: 'desc' }, select: { id: true, teacherId: true, category: true, priority: true, status: true, occurredAtTs: true } }),
        ]);
        return ok({ total, byStatus: byStatus.map(row => ({ status: row.status, count: row._count._all })),
          byPriority: byPriority.map(row => ({ priority: row.priority, count: row._count._all })),
          byCategory: byCategory.map(row => ({ category: row.category, count: row._count._all })), recent });
      });
    },

    async manage(input: { id: string; actorEmail: string; expectedUpdatedAt: string; changes: SupportChanges; reply?: { body: string; requestKey: string } }): Promise<Result<SupportFeedbackItem, CommonError>> {
      const invalid = validateChanges(input.changes); if (invalid) return err(invalid);
      if (!input.actorEmail || !validText(input.expectedUpdatedAt, 50) || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(input.expectedUpdatedAt) || Number.isNaN(Date.parse(input.expectedUpdatedAt))) return err(validationError('操作身份或版本无效', 'expectedUpdatedAt'));
      if (input.reply && (!validText(input.reply.body, 4000) || !validKey(input.reply.requestKey))) return err(validationError('请填写回复（最多4000字）和有效提交编号', 'reply'));
      if (!input.reply && !Object.keys(input.changes).length) return err(validationError('没有要保存的修改', 'changes'));
      return safe(async () => {
        const prisma = await getClient();
        return prisma.$transaction(async tx => {
          const row = await tx.userRequirement.findFirst({ where: { id: input.id, sourceType }, include });
          if (!row || !row.teacherId) return err(notFound('问题记录不存在'));
          if (input.reply) {
            const previous = row.replies.find(reply => reply.requestKey === input.reply!.requestKey);
            if (previous) return previous.body === input.reply.body.trim() && previous.actorEmail === input.actorEmail
              ? ok(toItem(row)) : err(versionConflict());
          }
          if (row.updatedAtTs.getTime() !== Date.parse(input.expectedUpdatedAt)) return err(versionConflict());
          const clock = await createDatabaseTrustedClock(tx).now(); if (!clock.ok) return clock;
          const updatedAtTs = new Date(Math.max(clock.value.getTime(), row.updatedAtTs.getTime() + 1));
          const claimed = await tx.userRequirement.updateMany({ where: { id: input.id, sourceType, updatedAtTs: row.updatedAtTs }, data: { ...input.changes, updatedAtTs } });
          if (claimed.count !== 1) return err(versionConflict());
          if (input.reply) await tx.userRequirementReply.create({ data: { requirementId: input.id, teacherId: row.teacherId, actorEmail: input.actorEmail, body: input.reply.body.trim(), requestKey: input.reply.requestKey, createdAtTs: clock.value } });
          await tx.adminAuditLog.create({ data: { actorEmail: input.actorEmail, action: input.reply ? 'feedback.reply' : 'feedback.update', objectType: 'feedback', objectId: input.id,
            detail: { changedFields: Object.keys(input.changes), ...(input.changes.status && { status: input.changes.status }), replied: Boolean(input.reply) } } });
          return ok(toItem(await tx.userRequirement.findUniqueOrThrow({ where: { id: input.id }, include })));
        });
      });
    },
  };
}
export type SupportFeedbackService = ReturnType<typeof createSupportFeedbackService>;
