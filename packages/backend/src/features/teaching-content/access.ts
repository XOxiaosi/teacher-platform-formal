import type { TeachingContentDocument } from '@prisma/client';
import { notFound, permissionDenied } from '@teacher-platform/contracts';
import { fail, requireValue, type ContentRuntime, type ContentTx } from './runtime.js';
import { CONTENT_KINDS, type ContentKind, type GrantPermissions, type GrantScope } from './types.js';
import { assertI2ContentReadable } from './i2-assessments/content-policy.js';

export async function ownStudent(tx: ContentTx, teacherId: string, studentId?: string | null) {
  if (!studentId) return;
  requireValue(typeof studentId === 'string', 'studentId 必须是学生编号');
  const student = await tx.student.findFirst({ where: { id: studentId, teacherId } });
  if (!student) fail(notFound('学生不存在或不属于当前老师'));
}
export function scopeFor(kind: string): GrantScope {
  if (kind === 'folder' || kind === 'resource') return 'resources';
  if (kind === 'exam' || kind === 'answers') return 'assessments';
  if (kind === 'annotation') return 'annotations';
  return 'artifacts';
}
export async function permissions(runtime: ContentRuntime, tx: ContentTx, ownerTeacherId: string, teacherId: string) {
  void tx;
  const shared = await runtime.registry();
  const grant = await shared.teachingContentGrant.findUnique({ where: { ownerTeacherId_collaboratorTeacherId: { ownerTeacherId, collaboratorTeacherId: teacherId } } });
  const active = await shared.teacherRegistry.count({ where: { id: { in: [ownerTeacherId, teacherId] }, status: 'active' } });
  return grant?.status === 'active' && active === 2 ? runtime.decrypt<GrantPermissions>(grant.permissionsCiphertext) : null;
}
export async function canRead(runtime: ContentRuntime, tx: ContentTx, teacherId: string, row: TeachingContentDocument) {
  return canReadDocument(runtime, tx, teacherId, row, new Set());
}
async function canReadDocument(runtime: ContentRuntime, tx: ContentTx, teacherId: string, row: TeachingContentDocument, ancestors: Set<string>): Promise<boolean> {
  try { await assertI2ContentReadable(runtime, tx, row); } catch { return false; }
  if (row.studentId && !await tx.student.findFirst({ where: { id: row.studentId, teacherId: row.teacherId }, select: { id: true } })) return false;
  if (row.teacherId === teacherId) return true;
  if (row.deletedAtTs || row.visibility !== 'shared') return false;
  if (!CONTENT_KINDS.includes(row.kind as ContentKind) || ancestors.has(row.id) || ancestors.size >= 30) return false;
  ancestors.add(row.id);
  const allowed = await permissions(runtime, tx, row.teacherId, teacherId);
  if (!allowed?.scopes.includes(scopeFor(row.kind)) || (row.studentId && !allowed.studentIds.includes(row.studentId))) return false;
  if (row.kind !== 'annotation') return true;
  if (!row.parentId) return false;
  const parent = await tx.teachingContentDocument.findFirst({ where: { id: row.parentId, teacherId: row.teacherId } });
  return parent !== null && await canReadDocument(runtime, tx, teacherId, parent, ancestors);
}
export async function resolveReadable(runtime: ContentRuntime, tx: ContentTx, teacherId: string, id: string, includeDeleted = false, ownerTeacherId?: string) {
  const own = !ownerTeacherId || ownerTeacherId === teacherId ? await tx.teachingContentDocument.findFirst({ where: { id, teacherId } }) : null;
  if (own && (includeDeleted || !own.deletedAtTs) && await canRead(runtime, tx, teacherId, own)) return { row: own, db: tx };
  const shared = await runtime.registry();
  const grants = await shared.teachingContentGrant.findMany({ where: { collaboratorTeacherId: teacherId, status: 'active', ...(ownerTeacherId ? { ownerTeacherId } : {}) }, select: { ownerTeacherId: true } });
  const active = new Set((await shared.teacherRegistry.findMany({ where: { id: { in: [teacherId, ...grants.map(grant => grant.ownerTeacherId)] }, status: 'active' }, select: { id: true } })).map(account => account.id));
  if (!active.has(teacherId)) fail(notFound('当前协作账号未启用'));
  for (const grant of grants) {
    if (!active.has(grant.ownerTeacherId)) continue;
    const db = await runtime.ownerClient(teacherId, grant.ownerTeacherId);
    const row = await db.teachingContentDocument.findFirst({ where: { id, teacherId: grant.ownerTeacherId, deletedAtTs: null } });
    if (row && await canRead(runtime, db, teacherId, row)) return { row, db };
  }
  fail(notFound('教学内容不存在或未授权'));
}
export async function readable(runtime: ContentRuntime, tx: ContentTx, teacherId: string, id: string, includeDeleted = false, ownerTeacherId?: string) {
  return (await resolveReadable(runtime, tx, teacherId, id, includeDeleted, ownerTeacherId)).row;
}
export async function validParent(tx: ContentTx, teacherId: string, parentId?: string | null, selfId?: string) {
  if (!parentId) return;
  requireValue(parentId !== selfId, '目录不能包含自身');
  const parent = await tx.teachingContentDocument.findFirst({ where: { id: parentId, teacherId, kind: 'folder', deletedAtTs: null } });
  if (!parent) fail(notFound('目标目录不存在'));
  const visited = new Set<string>(selfId ? [selfId] : []);
  let cursor: string | null = parentId;
  for (let depth = 0; cursor; depth++) {
    requireValue(depth < 30 && !visited.has(cursor), '目录层级过深或存在循环');
    visited.add(cursor);
    const next: { parentId: string | null } | null = await tx.teachingContentDocument.findFirst({ where: { id: cursor, teacherId, deletedAtTs: null }, select: { parentId: true } });
    cursor = next?.parentId ?? null;
  }
}
export async function assertAnnotationAccess(runtime: ContentRuntime, tx: ContentTx, teacherId: string, targetId: string) {
  const target = await readable(runtime, tx, teacherId, targetId);
  if (target.teacherId !== teacherId) {
    const grant = await permissions(runtime, tx, target.teacherId, teacherId);
    if (!grant?.scopes.includes('annotations')) fail(permissionDenied('未获得协作备注权限'));
  }
  return target;
}
