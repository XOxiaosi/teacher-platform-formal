import type { PrismaClient } from '@prisma/client';
import { createTeachingContentService } from '../../features/teaching-content/index.js';
import type { CoreRouterOptions } from './types.js';
import { isSafeAdminDatabaseName } from '../../features/admin/teacher-overview.js';

/** Only the content service calls this resolver, after checking the shared grant. */
export function createTeachingContentAccess(prisma: PrismaClient, options?: CoreRouterOptions) {
  const registryClient = options?.rawPrisma ?? prisma;
  const getOwnerClient = async (ownerTeacherId: string) => {
    const owner = await registryClient.teacherRegistry.findFirst({ where: { id: ownerTeacherId, status: 'active' }, select: { databaseName: true } });
    if (!owner || !isSafeAdminDatabaseName(owner.databaseName)) throw new Error('授权教师数据库不可用');
    if (!options?.dbRouter) return prisma;
    if (!options.dbPool) throw new Error('授权资料连接池未配置');
    const client = await options.dbPool.acquire(owner.databaseName);
    return { client, release: () => options.dbPool!.release(owner.databaseName) };
  };
  return { registryClient, getOwnerClient };
}

export function createContentSourceAccess(getClient: () => Promise<PrismaClient>, access: ReturnType<typeof createTeachingContentAccess>) {
  const content = createTeachingContentService({ getClient, ...access });
  return { async contentVersion(teacherId: string, id: string): Promise<string | null> {
    const result = await content.get({ teacherId, id });
    return result.ok && !result.value.deletedAt ? result.value.updatedAt : null;
  } };
}
