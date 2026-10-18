import { notFound, permissionDenied } from '@teacher-platform/contracts';
import { assertAnnotationAccess, ownStudent, resolveReadable } from './access.js';
import { fail, requireValue, type ContentRuntime } from './runtime.js';
import { GRANT_SCOPES, type ContentDocument, type GrantPermissions } from './types.js';

export function createCollaborationOperations(runtime: ContentRuntime) {
  async function grant(input: { teacherId: string; collaboratorTeacherId?: string; collaboratorEmail?: string; scopes: GrantPermissions['scopes']; studentIds: string[]; requestId: string }) {
    return runtime.mutateIn(await runtime.registry(), input.teacherId, input.requestId, { action: 'grant', ...input }, async (tx, now) => {
      requireValue(typeof input.collaboratorEmail === 'string' || typeof input.collaboratorTeacherId === 'string', '请输入已注册助教账号的邮箱');
      requireValue(Array.isArray(input.scopes) && input.scopes.length > 0 && input.scopes.every(s => GRANT_SCOPES.includes(s)) && new Set(input.scopes).size === input.scopes.length, '协作权限范围不正确');
      requireValue(Array.isArray(input.studentIds) && input.studentIds.length <= 100 && input.studentIds.every(id => typeof id === 'string'), '学生授权列表不正确');
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${`content-grants:${input.teacherId}`}))`;
      const target = await tx.teacherRegistry.findFirst({ where: input.collaboratorEmail
        ? { email: { equals: input.collaboratorEmail.trim(), mode: 'insensitive' } }
        : { id: input.collaboratorTeacherId }, select: { id: true, email: true, displayName: true, status: true, databaseName: true } });
      const owner = await tx.teacherRegistry.findUnique({ where: { id: input.teacherId }, select: { status: true } });
      if (!target || target.status !== 'active') fail(notFound('该助教账号不存在或未启用'));
      requireValue(target.id !== input.teacherId, '不能将自己设为助教');
      if (owner?.status !== 'active') fail(permissionDenied('当前教师账号未启用'));
      const ownerDb = await runtime.getClient();
      for (const id of input.studentIds) await ownStudent(ownerDb, input.teacherId, id);
      const existing = await tx.teachingContentGrant.findUnique({ where: { ownerTeacherId_collaboratorTeacherId: { ownerTeacherId: input.teacherId, collaboratorTeacherId: target.id } } });
      const active = await tx.teachingContentGrant.count({ where: { ownerTeacherId: input.teacherId, status: 'active' } });
      requireValue(existing?.status === 'active' || active < 2, '每位教师最多授权两位助教');
      const row = await tx.teachingContentGrant.upsert({ where: { ownerTeacherId_collaboratorTeacherId: { ownerTeacherId: input.teacherId, collaboratorTeacherId: target.id } },
        create: { ownerTeacherId: input.teacherId, collaboratorTeacherId: target.id, permissionsCiphertext: runtime.encrypt({ scopes: input.scopes, studentIds: input.studentIds }), createdAtTs: now, updatedAtTs: now },
        update: { permissionsCiphertext: runtime.encrypt({ scopes: input.scopes, studentIds: input.studentIds }), status: 'active', updatedAtTs: now } });
      return { id: row.id, ownerTeacherId: row.ownerTeacherId, collaboratorTeacherId: row.collaboratorTeacherId, collaboratorEmail: target.email, collaboratorName: target.displayName, status: row.status, scopes: input.scopes, studentIds: input.studentIds };
    });
  }
  async function grants(input: { teacherId: string }) {
    return runtime.read(async () => {
      const tx = await runtime.registry();
      const rows = await tx.teachingContentGrant.findMany({ where: { OR: [{ ownerTeacherId: input.teacherId }, { collaboratorTeacherId: input.teacherId }] }, orderBy: { updatedAtTs: 'desc' } });
      const accounts = await tx.teacherRegistry.findMany({ where: { id: { in: [...new Set(rows.flatMap(row => [row.ownerTeacherId, row.collaboratorTeacherId]))] } }, select: { id: true, email: true, displayName: true } });
      return { items: rows.map(row => ({ id: row.id, ownerTeacherId: row.ownerTeacherId, ownerEmail: accounts.find(a => a.id === row.ownerTeacherId)?.email, ownerName: accounts.find(a => a.id === row.ownerTeacherId)?.displayName,
        collaboratorTeacherId: row.collaboratorTeacherId, collaboratorEmail: accounts.find(a => a.id === row.collaboratorTeacherId)?.email, collaboratorName: accounts.find(a => a.id === row.collaboratorTeacherId)?.displayName,
        status: row.status, ...runtime.decrypt<GrantPermissions>(row.permissionsCiphertext) })) };
    });
  }
  async function revoke(input: { teacherId: string; id: string; requestId: string }) {
    return runtime.mutateIn(await runtime.registry(), input.teacherId, input.requestId, { action: 'revoke', ...input }, async (tx, now) => {
      const row = await tx.teachingContentGrant.findFirst({ where: { id: input.id, ownerTeacherId: input.teacherId } });
      if (!row) fail(notFound('协作授权不存在'));
      await tx.teachingContentGrant.update({ where: { id: row.id }, data: { status: 'revoked', updatedAtTs: now } });
      return { id: row.id, status: 'revoked' };
    });
  }
  async function annotate(input: { teacherId: string; targetId: string; markdown: string; requestId: string }) {
    return runtime.read(async caller => {
      const found = await resolveReadable(runtime, caller, input.teacherId, input.targetId);
      const ownerDb = await runtime.ownerClient(input.teacherId, found.row.teacherId);
      const result = await runtime.mutateIn(ownerDb, input.teacherId, input.requestId, { action: 'annotate', ...input }, async (tx, now) => {
      await tx.$queryRaw`SELECT "id" FROM "TeachingContentDocument" WHERE "id"=${input.targetId} FOR UPDATE`;
      const target = await assertAnnotationAccess(runtime, tx, input.teacherId, input.targetId);
      requireValue(typeof input.markdown === 'string' && input.markdown.trim().length > 0 && input.markdown.length <= 10000, '协作备注需要1至10000字');
      const row = await tx.teachingContentDocument.create({ data: { teacherId: target.teacherId, kind: 'annotation', parentId: target.id, studentId: target.studentId,
        visibility: 'shared', payloadCiphertext: runtime.encrypt({ title: '协作备注', markdown: input.markdown, targetVersion: target.version, authorTeacherId: input.teacherId }), createdAtTs: now, updatedAtTs: now } });
      return runtime.snapshot(tx, row, now);
      });
      if (!result.ok) fail(result.error);
      return result.value;
    });
  }
  async function annotations(input: { teacherId: string; targetId: string }) {
    return runtime.read(async tx => {
      const { row: target, db } = await resolveReadable(runtime, tx, input.teacherId, input.targetId);
      const rows = await db.teachingContentDocument.findMany({ where: { teacherId: target.teacherId, kind: 'annotation', parentId: target.id, deletedAtTs: null }, orderBy: { createdAtTs: 'asc' } });
      // Every note is shown only through its currently authorized parent.
      return { items: rows.map(row => runtime.dto(row)) as ContentDocument[] };
    });
  }
  return { grant, grants, revoke, annotate, annotations };
}
