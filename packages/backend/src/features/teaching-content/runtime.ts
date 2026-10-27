import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Prisma, PrismaClient, TeachingContentDocument } from '@prisma/client';
import { err, internalError, notFound, ok, validationError, versionConflict, type CommonError, type Result } from '@teacher-platform/contracts';
import { createFieldCipherFromEnv } from '../../shared/field-encryption/index.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import type { ContentDocument, ContentPayload, ContentServiceOptions } from './types.js';
import { assertI2ContentReadable } from './i2-assessments/content-policy.js';

export type ContentTx = Prisma.TransactionClient;
export class ContentFault extends Error { constructor(readonly detail: CommonError) { super(detail.message); } }
export function fail(error: CommonError): never { throw new ContentFault(error); }
export function requireValue(test: unknown, message: string): asserts test {
  if (!test) fail(validationError(message));
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, v]) => [key, canonical(v)]));
  return value;
}
export function createContentRuntime(options: ContentServiceOptions) {
  const cipher = options.cipher ?? createFieldCipherFromEnv();
  const leases = new AsyncLocalStorage<Array<() => void | Promise<void>>>();
  async function withLeases<T>(operation: () => Promise<T>): Promise<T> {
    if (leases.getStore()) return operation();
    return leases.run([], async () => {
      try { return await operation(); }
      finally { await Promise.allSettled(leases.getStore()!.reverse().map(release => Promise.resolve().then(release))); }
    });
  }
  function encrypt(value: unknown): string {
    if (!cipher) fail(internalError('缺少字段加密密钥，教学内容未保存'));
    return cipher.encryptJson(value);
  }
  function decrypt<T>(value: string): T {
    if (!cipher) fail(internalError('教学内容解密暂时不可用'));
    return cipher.decryptJson<T>(value);
  }
  function dto(row: TeachingContentDocument): ContentDocument {
    return { id: row.id, teacherId: row.teacherId, kind: row.kind as ContentDocument['kind'],
      studentId: row.studentId, parentId: row.parentId, visibility: row.visibility as ContentDocument['visibility'],
      version: row.version, payload: decrypt<ContentPayload>(row.payloadCiphertext),
      deletedAt: row.deletedAtTs?.toISOString() ?? null, createdAt: row.createdAtTs.toISOString(), updatedAt: row.updatedAtTs.toISOString() };
  }
  async function read<T>(operation: (db: ContentTx) => Promise<T>): Promise<Result<T, CommonError>> {
    try { return ok(await withLeases(async () => operation(await options.getClient()))); }
    catch (error) { return err(error instanceof ContentFault ? error.detail : internalError('教学内容暂时无法读取，请重试')); }
  }
  async function mutate<T>(teacherId: string, requestId: string, input: unknown, operation: (tx: ContentTx, now: Date) => Promise<T>, target?: PrismaClient): Promise<Result<T, CommonError>> {
    try {
      requireValue(typeof requestId === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(requestId), 'requestId 必须是1至160位请求编号');
      const fingerprint = createHash('sha256').update(JSON.stringify(canonical(input))).digest('hex');
      const db = target ?? await options.getClient();
      return ok(await withLeases(() => db.$transaction(async tx => {
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${`content:${teacherId}:${requestId}`}))`;
        await options.writeGuard?.(tx);
        const receipt = await tx.teachingContentReceipt.findUnique({ where: { teacherId_requestId: { teacherId, requestId } } });
        if (receipt) {
          if (receipt.fingerprint !== fingerprint) fail(versionConflict());
          const replay = decrypt<T>(receipt.resultCiphertext);
          if (replay && typeof replay === 'object' && 'purged' in replay && replay.purged === true) fail(notFound('该内容已清理，旧请求不能重新创建'));
          if (replay && typeof replay === 'object' && 'kind' in replay && 'id' in replay) {
            const documentOwner = 'teacherId' in replay && typeof replay.teacherId === 'string' ? replay.teacherId : teacherId;
            const current = await tx.teachingContentDocument.findFirst({ where: { id: String(replay.id), teacherId: documentOwner } });
            if (current) await assertI2ContentReadable(runtimeApi, tx, current);
            if (!current || (current.deletedAtTs && (await now(tx)).getTime() - current.deletedAtTs.getTime() >= 86400000)) fail(notFound('该内容已清理，旧请求不能重新创建'));
            if (current.deletedAtTs && 'deletedAt' in replay && replay.deletedAt === null) fail({ ...versionConflict(), message: '该内容已在回收区，请先恢复后再上传或编辑' });
            if (current.studentId && !await tx.student.findFirst({ where: { id: current.studentId, teacherId: current.teacherId } })) fail(notFound('关联学生已删除，旧请求不能恢复内容'));
          }
          if (replay && typeof replay === 'object' && 'ownerTeacherId' in replay && 'collaboratorTeacherId' in replay) {
            const grant = await tx.teachingContentGrant.findFirst({ where: { id: String('id' in replay ? replay.id : ''), ownerTeacherId: teacherId, status: 'active' } });
            if (!grant) fail(notFound('该协作授权已撤销或恢复时已清理，请重新授权'));
          }
          return replay;
        }
        const clock = await createDatabaseTrustedClock(tx).now();
        if (!clock.ok) fail(clock.error);
        const value = await operation(tx, clock.value);
        await tx.teachingContentReceipt.create({ data: { teacherId, requestId, fingerprint, resultCiphertext: encrypt(value), createdAtTs: clock.value } });
        return value;
      }, { timeout: 30000 })));
    } catch (error) { return err(error instanceof ContentFault ? error.detail : internalError('教学内容未保存，请保留输入并重试')); }
  }
  async function lock(tx: ContentTx, id: string, teacherId: string, expectedVersion: number) {
    requireValue(Number.isSafeInteger(expectedVersion) && expectedVersion > 0, '需要有效的 expectedVersion');
    await tx.$queryRaw`SELECT "id" FROM "TeachingContentDocument" WHERE "id"=${id} AND "teacherId"=${teacherId} FOR UPDATE`;
    const row = await tx.teachingContentDocument.findFirst({ where: { id, teacherId } });
    if (!row) fail(notFound('教学内容不存在'));
    if (await tx.i2AssessmentPackage.findFirst({ where:{examId:row.id,teacherId:row.teacherId},select:{id:true} })) fail(validationError('该试卷来自固定外部版本，只能通过独立停用入口管理'));
    if (row.version !== expectedVersion) fail(versionConflict());
    return row;
  }
  async function snapshot(tx: ContentTx, row: TeachingContentDocument, now: Date) {
    await tx.teachingContentVersion.create({ data: { teacherId: row.teacherId, documentId: row.id, version: row.version, snapshotCiphertext: encrypt(dto(row)), createdAtTs: now } });
    return dto(row);
  }
  async function now(tx: ContentTx) {
    const value = await createDatabaseTrustedClock(tx).now();
    if (!value.ok) fail(value.error);
    return value.value;
  }
  const registry = () => options.registryClient ? Promise.resolve(options.registryClient) : options.getClient();
  async function ownerClient(teacherId: string, ownerTeacherId: string): Promise<PrismaClient> {
    if (teacherId === ownerTeacherId) return options.getClient();
    const shared = await registry();
    const grant = await shared.teachingContentGrant.findUnique({ where: { ownerTeacherId_collaboratorTeacherId: { ownerTeacherId, collaboratorTeacherId: teacherId } } });
    const accounts = await shared.teacherRegistry.count({ where: { id: { in: [teacherId, ownerTeacherId] }, status: 'active' } });
    if (grant?.status !== 'active' || accounts !== 2) fail(notFound('主教师未授权当前账号访问'));
    if (options.registryClient && !options.getOwnerClient) fail(internalError('协作数据库路由暂未连接'));
    if (!options.getOwnerClient) return options.getClient();
    const resolved = await options.getOwnerClient(ownerTeacherId);
    if ('client' in resolved && typeof resolved.release === 'function') {
      const active = leases.getStore();
      if (!active) { await resolved.release(); fail(internalError('协作操作缺少连接生命周期')); }
      active.push(() => resolved.release());
      return resolved.client;
    }
    return resolved as PrismaClient;
  }
  async function mutateIn<T>(db: PrismaClient, teacherId: string, requestId: string, input: unknown, operation: (tx: ContentTx, now: Date) => Promise<T>) {
    return mutate(teacherId, requestId, input, operation, db);
  }
  const runtimeApi = { ...options, encrypt, decrypt, dto, read, mutate, mutateIn, lock, snapshot, now, registry, ownerClient };
  return runtimeApi;
}
export type ContentRuntime = ReturnType<typeof createContentRuntime>;
