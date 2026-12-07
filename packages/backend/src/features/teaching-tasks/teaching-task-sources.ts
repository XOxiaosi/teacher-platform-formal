import { createHash } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { SourceRef, TeachingSourceAccess } from './types.js';

type Db = PrismaClient | Prisma.TransactionClient;

const TOOL_SOURCE_TYPE: Record<string, string> = {
  'students.get': 'Student',
  'students.list': 'Student',
  'students.balance': 'Student',
  'scheduling.list': 'Schedule',
  'lessons.list': 'Lesson',
  'payments.list': 'Payment',
  'feedback.list': 'ParentFeedback',
  'feedback.read': 'ParentFeedback',
  'memos.list': 'Memo',
};

function versionOf(value: unknown): string | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function collect(value: unknown, type: string, refs: SourceRef[], depth = 0): void {
  if (depth > 6 || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) collect(item, type, refs, depth + 1);
    return;
  }
  const row = value as Record<string, unknown>;
  const id = typeof row.id === 'string' ? row.id : null;
  const version = versionOf(row.updatedAt ?? row.updatedAtTs ?? row.version ?? row.sourceVersion);
  if (id && version) refs.push({ type, id, version });
  for (const child of Object.values(row)) collect(child, type, refs, depth + 1);
}

/** Extracts only server-returned object ids plus their current version marker. */
export function sourceRefsFromQuery(toolName: string, args: unknown, result: unknown): SourceRef[] {
  if (toolName === 'content.get' || toolName === 'content.list' || toolName === 'content.context') {
    const envelope = result && typeof result === 'object' && !Array.isArray(result) ? result as Record<string, unknown> : null;
    const rows = toolName === 'content.get' ? [envelope] : Array.isArray(envelope?.items) ? envelope.items : [];
    const refs = new Map<string, SourceRef>();
    for (const item of rows) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const row = item as Record<string, unknown>;
      const version = versionOf(row.headUpdatedAt ?? row.updatedAt);
      if (typeof row.id !== 'string' || !row.id || !version) continue;
      // Payload citations carry immutable snapshot numbers, not head timestamps.
      // Only the server document envelope defines query freshness/authorization.
      refs.set(row.id, { type: 'TeachingContentDocument', id: row.id, version });
    }
    return [...refs.values()];
  }
  if (toolName === 'content.analytics' && result && typeof result === 'object') {
    return parseSourceRefs((result as { sourceReferences?: unknown }).sourceReferences) ?? [];
  }
  if (toolName === 'conversation.memory.search') {
    const items = result && typeof result === 'object' ? (result as { items?: unknown }).items : null;
    if (!Array.isArray(items)) return [];
    return items.flatMap(item => item && typeof item === 'object'
      && typeof item.id === 'string' && typeof item.sourceVersion === 'string'
      ? [{ type: 'ConversationTurn', id: item.id, version: item.sourceVersion }] : []);
  }
  const type = TOOL_SOURCE_TYPE[toolName];
  if (!type) return [];
  const refs: SourceRef[] = [];
  collect(result, type, refs);
  // A balance query returns an aggregate number. It has no version marker in
  // the public result, so do not invent one; the next query will fetch the
  // current student record before any write uses that balance.
  void args;
  const unique = new Map<string, SourceRef>();
  for (const ref of refs) unique.set(`${ref.type}:${ref.id}:${ref.version}`, ref);
  return [...unique.values()];
}

export function parseSourceRefs(value: unknown): SourceRef[] | null {
  if (!Array.isArray(value)) return null;
  const refs: SourceRef[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const row = item as Record<string, unknown>;
    if (typeof row.type !== 'string' || !row.type || typeof row.id !== 'string' || !row.id
      || typeof row.version !== 'string' || !row.version) return null;
    refs.push({ type: row.type, id: row.id, version: row.version });
  }
  return refs;
}

/** Replace a content query's evidence after the same execution commits its own edit.
 * The previous result is cleared so a retry cannot replay pre-edit content. */
export async function supersedeEditedContentSources(db: Prisma.TransactionClient, scope: { teacherId: string; executionId: string },
  documentId: string, previousVersion: string, nextVersion: string) {
  const receipts = await db.stepReceipt.findMany({ where: { ...scope, status: { in: ['succeeded', 'superseded'] },
    stepKey: { contains: ':content.' } }, select: { id: true, sourceRefs: true } });
  for (const receipt of receipts) {
    const refs = parseSourceRefs(receipt.sourceRefs);
    if (!refs?.some(ref => ref.type === 'TeachingContentDocument' && ref.id === documentId && ref.version === previousVersion)) continue;
    const updated = refs.map(ref => ref.type === 'TeachingContentDocument' && ref.id === documentId && ref.version === previousVersion
      ? { ...ref, version: nextVersion } : ref);
    await db.stepReceipt.update({ where: { id: receipt.id }, data: { status: 'superseded',
      sourceRefs: updated as unknown as Prisma.InputJsonValue, resultRef: Prisma.DbNull } });
  }
}

/** Hash persisted ciphertext so edits cannot reuse an immutable timestamp as a version. */
export function conversationTurnSourceVersion(row: { content: string; createdAtTs: Date }): string {
  return createHash('sha256').update(JSON.stringify([row.content, row.createdAtTs.toISOString()])).digest('hex');
}

type MemoryWalk = { seen: Set<string>; depth: number };

/** Check retrieved sources before reopening a DSH checkpoint or publishing its output. */
export async function memorySourcesCurrent(db: Db, teacherId: string, executionId: string,
  sourceAccess?: TeachingSourceAccess,
  walk: MemoryWalk = { seen: new Set(), depth: 0 }): Promise<boolean> {
  if (walk.depth > 32 || walk.seen.has(executionId)) return false;
  const next = { seen: new Set([...walk.seen, executionId]), depth: walk.depth + 1 };
  const receipts = await db.stepReceipt.findMany({ where: { teacherId, executionId,
    OR: [{ stepKey: { contains: ':conversation.memory.search:' } }, { stepKey: { contains: ':content.' } }] }, select: { status: true, sourceRefs: true } });
  for (const receipt of receipts) {
    if (receipt.status === 'invalidated') return false;
    if (receipt.status !== 'succeeded' && receipt.status !== 'superseded') continue;
    const refs = parseSourceRefs(receipt.sourceRefs);
    if (!refs || !(await sourceRefsCurrent(db, teacherId, refs, sourceAccess, next))) return false;
  }
  return true;
}

async function currentVersion(db: Db, teacherId: string, ref: SourceRef, walk: MemoryWalk,
  sourceAccess?: TeachingSourceAccess): Promise<string | null> {
  const where = { id: ref.id, teacherId };
  let row: { updatedAtTs: Date } | null;
  switch (ref.type) {
    case 'ConversationTurn': {
      const turn = await db.conversationTurn.findFirst({ where: { ...where,
        conversation: { teacherId }, redactedAtTs: null, invalidatedAtTs: null },
      select: { content: true, createdAtTs: true, executionId: true, role: true } });
      if (!turn || (turn.role !== 'user' && turn.executionId
        && !(await memorySourcesCurrent(db, teacherId, turn.executionId, sourceAccess, walk)))) return null;
      return conversationTurnSourceVersion(turn);
    }
    case 'Student': row = await db.student.findFirst({ where, select: { updatedAtTs: true } }); break;
    case 'Schedule': row = await db.schedule.findFirst({ where, select: { updatedAtTs: true } }); break;
    case 'Lesson': row = await db.lesson.findFirst({ where: { ...where, status: { not: 'voided' } }, select: { updatedAtTs: true } }); break;
    case 'Payment': row = await db.payment.findFirst({ where, select: { updatedAtTs: true } }); break;
    case 'ParentFeedback': row = await db.parentFeedback.findFirst({ where: { ...where, deletedAtTs: null }, select: { updatedAtTs: true } }); break;
    case 'Memo': row = await db.memo.findFirst({ where, select: { updatedAtTs: true } }); break;
    case 'TeachingContentDocument': {
      // Keep own reads on the caller transaction. Shared reads must recheck the
      // current grant and owner database rather than trust a cached query result.
      const own = await db.teachingContentDocument.findFirst({ where: { ...where, deletedAtTs: null }, select: { updatedAtTs: true, studentId: true } });
      if (own) {
        if (own.studentId && !await db.student.findFirst({ where: { id: own.studentId, teacherId }, select: { id: true } })) return null;
        return own.updatedAtTs.toISOString();
      }
      if (sourceAccess) {
        try { return await sourceAccess.contentVersion(teacherId, ref.id); }
        catch { return null; }
      }
      return null;
    }
    default: return null;
  }
  return row?.updatedAtTs.toISOString() ?? null;
}

/** Rechecks tenant ownership and the exact version captured by a query. */
export async function sourceRefsCurrent(db: Db, teacherId: string, refs: SourceRef[],
  sourceAccess?: TeachingSourceAccess,
  walk: MemoryWalk = { seen: new Set(), depth: 0 }): Promise<boolean> {
  for (const ref of refs) {
    if (await currentVersion(db, teacherId, ref, walk, sourceAccess) !== ref.version) return false;
  }
  return true;
}
