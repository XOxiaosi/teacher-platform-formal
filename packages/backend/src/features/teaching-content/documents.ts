import { notFound, permissionDenied } from '@teacher-platform/contracts';
import { canRead, ownStudent, readable, resolveReadable, validParent } from './access.js';
import { fail, requireValue, type ContentRuntime, type ContentTx } from './runtime.js';
import { validatePayload, validateReferences } from './validation.js';
import type { ContentDocument, ContentMutationInput, CreateContentInput, ListContentInput, UpdateContentInput } from './types.js';

const RECYCLE_MS = 24 * 60 * 60 * 1000;
export function createDocumentOperations(runtime: ContentRuntime) {
  async function validatePlacement(tx: ContentTx, teacherId: string, kind: string, studentId?: string | null, parentId?: string | null, id?: string) {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${`content-tree:${teacherId}`}))`;
    await ownStudent(tx, teacherId, studentId);
    await validParent(tx, teacherId, parentId, id);
    if (kind === 'answers') requireValue(studentId, '逐题答题必须关联学生');
    requireValue(kind !== 'annotation', '协作备注必须通过专用备注入口创建');
  }
  async function create(input: CreateContentInput) {
    return runtime.mutate(input.teacherId, input.requestId, { action: 'create', ...input }, async (tx, now) => {
      validatePayload(input.kind, input.payload);
      requireValue(input.visibility === undefined || ['private', 'shared'].includes(input.visibility), '可见范围不正确');
      await validatePlacement(tx, input.teacherId, input.kind, input.studentId, input.parentId);
      const prepared = structuredClone(input.payload);
      await validateReferences(runtime, tx, input.teacherId, input.kind, prepared);
      delete prepared.hasOriginal;
      const { originalBase64, ...payload } = prepared;
      if (originalBase64 !== undefined) {
        requireValue(input.kind === 'resource' && typeof originalBase64 === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(originalBase64), '原件必须为有效的资源文件');
        requireValue(originalBase64.length <= Math.ceil(20 * 1024 * 1024 / 3) * 4 && Buffer.from(originalBase64, 'base64').length > 0, '原件不能超过20MiB或为空');
        payload.hasOriginal = true;
      }
      const row = await tx.teachingContentDocument.create({ data: { teacherId: input.teacherId, kind: input.kind,
        studentId: input.studentId ?? null, parentId: input.parentId ?? null, visibility: input.visibility ?? 'private',
        payloadCiphertext: runtime.encrypt(payload), version: 1, createdAtTs: now, updatedAtTs: now } });
      if (typeof originalBase64 === 'string') await tx.teachingContentOriginal.create({ data: { teacherId: row.teacherId, documentId: row.id, contentCiphertext: runtime.encrypt(originalBase64) } });
      return runtime.snapshot(tx, row, now);
    });
  }
  async function update(input: UpdateContentInput) {
    return runtime.mutate(input.teacherId, input.requestId, { action: 'update', ...input }, async (tx, now) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${`content-tree:${input.teacherId}`}))`;
      const old = await runtime.lock(tx, input.id, input.teacherId, input.expectedVersion);
      requireValue(!old.deletedAtTs, '请先恢复回收区中的内容');
      validatePayload(old.kind as ContentDocument['kind'], input.payload);
      requireValue(input.payload.originalBase64 === undefined, '更新正文不能替换原件，请重新上传资源');
      requireValue(input.visibility === undefined || ['private', 'shared'].includes(input.visibility), '可见范围不正确');
      const parentId = input.parentId === undefined ? old.parentId : input.parentId;
      await validatePlacement(tx, input.teacherId, old.kind, old.studentId, parentId, old.id);
      const prepared = structuredClone(input.payload);
      await validateReferences(runtime, tx, input.teacherId, old.kind as ContentDocument['kind'], prepared);
      const previous = runtime.dto(old).payload;
      delete prepared.hasOriginal;
      const payload = { ...prepared, ...(previous.hasOriginal ? { hasOriginal: true, fileName: previous.fileName, mimeType: previous.mimeType } : {}) };
      const row = await tx.teachingContentDocument.update({ where: { id: old.id }, data: {
        payloadCiphertext: runtime.encrypt(payload), parentId, visibility: input.visibility ?? old.visibility,
        version: { increment: 1 }, updatedAtTs: new Date(Math.max(now.getTime(), old.updatedAtTs.getTime() + 1)),
      } });
      return runtime.snapshot(tx, row, now);
    });
  }
  async function changeDeleted(input: ContentMutationInput, restore: boolean) {
    return runtime.mutate(input.teacherId, input.requestId, { action: restore ? 'restore' : 'remove', ...input }, async (tx, now) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${`content-tree:${input.teacherId}`}))`;
      const old = await runtime.lock(tx, input.id, input.teacherId, input.expectedVersion);
      if (restore) {
        requireValue(old.deletedAtTs && now.getTime() - old.deletedAtTs.getTime() < RECYCLE_MS, '该内容已超过24小时恢复期限');
        await ownStudent(tx, input.teacherId, old.studentId);
        await validParent(tx, input.teacherId, old.parentId, old.id);
      } else {
        requireValue(!old.deletedAtTs, '内容已经在回收区');
        const child = await tx.teachingContentDocument.findFirst({ where: { parentId: old.id, teacherId: input.teacherId, deletedAtTs: null } });
        requireValue(!child || old.kind !== 'folder', '请先移动或删除目录内内容');
      }
      const row = await tx.teachingContentDocument.update({ where: { id: old.id }, data: { deletedAtTs: restore ? null : now, updatedAtTs: new Date(Math.max(now.getTime(), old.updatedAtTs.getTime() + 1)), version: { increment: 1 } } });
      return runtime.snapshot(tx, row, now);
    });
  }
  async function list(input: ListContentInput) {
    return runtime.read(async () => {
      const tx = await runtime.ownerClient(input.teacherId, input.ownerTeacherId ?? input.teacherId);
      const currentTime = await runtime.now(tx);
      const owner = input.ownerTeacherId ?? input.teacherId;
      requireValue(!input.deleted || owner === input.teacherId, '只能查看自己的回收区');
      const rows = await tx.teachingContentDocument.findMany({ where: { teacherId: owner,
        ...(input.kind ? { kind: input.kind } : {}), ...(input.studentId ? { studentId: input.studentId } : {}),
        ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
        deletedAtTs: input.deleted ? { not: null } : null }, orderBy: [{ updatedAtTs: 'desc' }, { id: 'asc' }] });
      const items: ContentDocument[] = [];
      for (const row of rows) {
        if (!await canRead(runtime, tx, input.teacherId, row)) continue;
        if (row.deletedAtTs && currentTime.getTime() - row.deletedAtTs.getTime() >= RECYCLE_MS) continue;
        const value = runtime.dto(row);
        const query = input.query?.trim().toLocaleLowerCase();
        if (query && !JSON.stringify(value.payload).toLocaleLowerCase().includes(query)) continue;
        // Full extracted text is retrieved only through get/context; list remains small.
        const summary = { ...value.payload };
        delete summary.extractedText; delete summary.sections; delete summary.markdown;
        value.payload = summary;
        items.push(value);
      }
      const page = Number.isInteger(input.page) && input.page! > 0 ? input.page! : 1;
      const pageSize = Number.isInteger(input.pageSize) && input.pageSize! > 0 ? Math.min(input.pageSize!, 100) : 50;
      return { items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length };
    });
  }
  async function get(input: { teacherId: string; id: string; version?: number; ownerTeacherId?: string; includeDeleted?: boolean }) {
    return runtime.read(async tx => {
      const { row, db } = await resolveReadable(runtime, tx, input.teacherId, input.id, input.includeDeleted !== false, input.ownerTeacherId);
      if (row.deletedAtTs && (await runtime.now(tx)).getTime() - row.deletedAtTs.getTime() >= RECYCLE_MS) fail(notFound('内容恢复期限已过'));
      if (input.version === undefined || input.version === row.version) return runtime.dto(row);
      requireValue(input.teacherId === row.teacherId, '协作者只能读取当前授权版本');
      const snapshot = await db.teachingContentVersion.findUnique({ where: { documentId_version: { documentId: row.id, version: input.version } } });
      if (!snapshot) fail(notFound('历史版本不存在'));
      return { ...runtime.decrypt<ContentDocument>(snapshot.snapshotCiphertext), deletedAt: row.deletedAtTs?.toISOString() ?? null, headVersion: row.version, headUpdatedAt: row.updatedAtTs.toISOString() };
    });
  }
  async function versions(input: { teacherId: string; id: string }) {
    return runtime.read(async tx => {
      const row = await readable(runtime, tx, input.teacherId, input.id, true);
      if (row.teacherId !== input.teacherId) fail(permissionDenied('只有主教师可以查看历史版本'));
      if (row.deletedAtTs && (await runtime.now(tx)).getTime() - row.deletedAtTs.getTime() >= RECYCLE_MS) fail(notFound('内容恢复期限已过'));
      return { items: await tx.teachingContentVersion.findMany({ where: { documentId: row.id }, select: { version: true, createdAtTs: true }, orderBy: { version: 'desc' } }) };
    });
  }
  async function getOriginal(input: { teacherId: string; id: string }) {
    return runtime.read(async tx => {
      const { row, db } = await resolveReadable(runtime, tx, input.teacherId, input.id);
      const original = await db.teachingContentOriginal.findUnique({ where: { documentId: row.id } });
      if (!original) fail(notFound('该资料没有可下载的原件'));
      const payload = runtime.dto(row).payload;
      return { base64: runtime.decrypt<string>(original.contentCiphertext), fileName: typeof payload.fileName === 'string' ? payload.fileName : '教学资料', mimeType: typeof payload.mimeType === 'string' ? payload.mimeType : 'application/octet-stream' };
    });
  }
  return { create, update, list, get, versions, getOriginal,
    remove: (input: ContentMutationInput) => changeDeleted(input, false), restore: (input: ContentMutationInput) => changeDeleted(input, true) };
}
