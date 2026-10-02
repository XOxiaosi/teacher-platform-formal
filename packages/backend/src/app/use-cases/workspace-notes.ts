import type { Prisma, PrismaClient } from '@prisma/client';
import { err, internalError, notFound, ok, validationError, versionConflict, type CommonError, type Result } from '@teacher-platform/contracts';
import { createMemoService } from '../../features/memos/index.js';
import { createChangelogService, runWithAutomaticChangelogSuppressed } from '../../shared/changelog/index.js';
import { createFieldCipherFromEnv, decryptFieldValue, encryptFieldValue } from '../../shared/field-encryption/index.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import { parseBusinessDate } from './daily-review-assemble/business-date.js';
import { parseRfc3339Instant } from '../../features/feedback/rfc3339-instant.js';

class Rejected extends Error { constructor(readonly detail: CommonError) { super(detail.message); } }
function take<T>(result: Result<T, CommonError>): T { if (!result.ok) throw new Rejected(result.error); return result.value; }
function text(value: unknown, name: string, max: number, optional = false) {
  if (typeof value !== 'string' || (!optional && !value.trim()) || value.length > max) throw new Rejected(validationError(`${name}未填写或内容过长`));
  return value.trim();
}
function date(value: unknown): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = parseRfc3339Instant(value);
  if (!parsed) throw new Rejected(validationError('跟进时间不正确'));
  return parsed;
}
function exact(body: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(body).some(key => !['clientRequestId', ...allowed].includes(key))) throw new Rejected(validationError('备忘参数不正确'));
}

/** Reuse encrypted Memo persistence for personal daily reflections and linked tasks. */
export async function executeWorkspaceNote(tx: Prisma.TransactionClient, teacherId: string, operation: string, body: Record<string, unknown>) {
  const cipher = createFieldCipherFromEnv(); const memos = createMemoService({ prisma: tx, cipher });
  try {
    return await runWithAutomaticChangelogSuppressed(async () => {
      let id: string | undefined; let title: string; let content: string; let dueAt: Date | null; let tags: Prisma.InputJsonValue;
      let source = 'manual';
      if (operation === 'review-save') {
        exact(body, ['date', 'expectedUpdatedAt', 'reflection', 'nextAction', 'followUpAt']);
        const day = take(parseBusinessDate(body.date));
        const reflection = text(body.reflection, '每日复盘', 10000, true); const nextAction = text(body.nextAction, '下一步行动', 10000, true);
        if (!reflection && !nextAction) throw new Rejected(validationError('请填写复盘或下一步行动'));
        const previous = await tx.memo.findMany({ where: { teacherId, source: 'daily-review', tags: { path: ['date'], equals: day.text } }, take: 2 });
        if (previous.length > 1) throw new Rejected(versionConflict());
        id = previous[0]?.id;
        if ((previous[0]?.updatedAtTs.toISOString() ?? null) !== body.expectedUpdatedAt) throw new Rejected(versionConflict());
        title = `每日回顾 · ${day.text}`; content = JSON.stringify({ reflection, nextAction }); dueAt = date(body.followUpAt); tags = { date: day.text, kind: 'daily-review' }; source = 'daily-review';
      } else {
        exact(body, ['id', 'expectedUpdatedAt', 'title', 'content', 'dueAt', 'studentId', 'scheduleId', 'done']);
        if (body.id !== undefined) id = text(body.id, '备忘编号', 128);
        title = text(body.title, '标题', 160); content = text(body.content, '内容', 10000); dueAt = date(body.dueAt);
        const studentId = body.studentId ? text(body.studentId, '学生', 128) : null;
        const scheduleId = body.scheduleId ? text(body.scheduleId, '课程', 128) : null;
        if (studentId && !await tx.student.findFirst({ where: { id: studentId, teacherId } })) throw new Rejected(notFound('关联学生不存在'));
        if (scheduleId && !await tx.schedule.findFirst({ where: { id: scheduleId, teacherId } })) throw new Rejected(notFound('关联课程不存在，请先保存课程'));
        tags = { kind: 'linked-memo', studentId, scheduleId };
        if (typeof body.done !== 'boolean') throw new Rejected(validationError('完成状态不正确'));
      }
      const before = id ? take(await memos.getMemo({ teacherId, memoId: id })) : null;
      if (before && before.updatedAt.toISOString() !== body.expectedUpdatedAt) throw new Rejected(versionConflict());
      if (before && before.source === 'daily-review' && operation !== 'review-save') throw new Rejected(validationError('请从每日回顾编辑这条记录'));
      if (before && operation !== 'review-save') {
        const oldTags = before.tags && typeof before.tags === 'object' && !Array.isArray(before.tags) ? before.tags : { previousTags: before.tags ?? null };
        tags = { ...oldTags, ...(tags as Record<string, Prisma.InputJsonValue>) } as Prisma.InputJsonValue;
        source = before.source ?? 'manual';
      }
      const status = operation === 'review-save' ? 'archived' : body.done ? 'done' : 'active';
      let saved;
      if (before) {
        const now = take(await createDatabaseTrustedClock(tx).now());
        if (now.getTime() <= before.updatedAt.getTime()) throw new Rejected(versionConflict());
        const changed = await tx.memo.updateMany({ where: { id: before.id, teacherId, updatedAtTs: before.updatedAt },
          data: { title, content: encryptFieldValue(cipher, content), dueAtTs: dueAt, tags, source, status, updatedAtTs: now } });
        if (changed.count !== 1) throw new Rejected(versionConflict());
        saved = take(await memos.getMemo({ teacherId, memoId: before.id }));
      } else {
        saved = take(await memos.createMemo({ teacherId, title, content, tags, source, ...(dueAt && { dueAt }) }));
        if (status !== saved.status) saved = take(await memos.updateMemoStatus({ teacherId, memoId: saved.id, status }));
      }
      take(await createChangelogService(tx, cipher).recordChange({ teacherId, module: 'memos', action: before ? 'update' : 'create', targetType: 'Memo', targetId: saved.id,
        before: before ? { title: before.title, content: before.content, dueAt: before.dueAt, tags: before.tags, status: before.status } : null,
        after: { title: saved.title, content: saved.content, dueAt: saved.dueAt, tags: saved.tags, status: saved.status }, source: 'manual-web' }));
      return ok(saved);
    });
  } catch (failure) { if (failure instanceof Rejected) return err(failure.detail); throw failure; }
}

export async function readDailyWorkspace(prisma: PrismaClient, teacherId: string, requestedDate: unknown) {
  const day = parseBusinessDate(requestedDate); if (!day.ok) return day;
  const cipher = createFieldCipherFromEnv();
  try {
    const where = { teacherId, occurredAtTs: { gte: day.value.windowStart, lt: day.value.windowEndExclusive }, reviewStatus: { notIn: ['rejected', 'superseded'] }, redactedAtTs: null };
    const [records, count, memoResult] = await Promise.all([
      prisma.studentRecord.findMany({ where, orderBy: [{ occurredAtTs: 'desc' }, { id: 'desc' }], take: 2000 }), prisma.studentRecord.count({ where }),
      createMemoService({ prisma, cipher }).listMemos({ teacherId, page: 1, pageSize: 10000 }),
    ]);
    if (!memoResult.ok) return memoResult;
    if (records.length < count || memoResult.value.items.length < memoResult.value.total) return err(validationError('记录较多，当前尚未读取完整，请联系维护人员'));
    const notes = memoResult.value.items.filter(memo => memo.source === 'daily-review');
    const current = notes.find(memo => (memo.tags as { date?: string } | null)?.date === day.value.text);
    const content = current ? JSON.parse(current.content) as { reflection: string; nextAction: string } : null;
    return ok({ date: day.value.text,
      records: records.map(record => ({ id: record.id, studentId: record.studentId, category: record.category, summary: decryptFieldValue(cipher, record.summary), reviewStatus: record.reviewStatus, occurredAt: record.occurredAtTs })),
      memos: memoResult.value.items.filter(memo => memo.source !== 'daily-review' && memo.status !== 'archived'),
      note: current ? { id: current.id, updatedAt: current.updatedAt.toISOString(), reflection: content!.reflection, nextAction: content!.nextAction, followUpAt: current.dueAt?.toISOString() ?? null } : null,
      savedDates: notes.map(memo => (memo.tags as { date?: string } | null)?.date).filter((value): value is string => typeof value === 'string').sort().reverse(),
    });
  } catch { return err(internalError('每日回顾暂时无法读取，请稍后重试')); }
}
