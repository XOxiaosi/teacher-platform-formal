import type { PrismaClient } from '@prisma/client';
import { runAsTeacher } from '../../shared/ai-client/index.js';
import { runWithRequestDb, type DatabaseClientPool } from '../../shared/database-pool/index.js';
import { isSafeAdminDatabaseName } from '../../features/admin/teacher-overview.js';

/** Resolve a fresh, active tenant client for media jobs that outlive their HTTP request. */
export function createMediaTenantClientRunner(sharedPrisma: PrismaClient, pool?: DatabaseClientPool) {
  return async function withTenantClient<T>(teacherId: string, operation: (client: PrismaClient) => Promise<T>): Promise<T> {
    const teacher = await sharedPrisma.teacherRegistry.findFirst({ where: { id: teacherId, status: 'active' }, select: { databaseName: true } });
    if (!teacher || !isSafeAdminDatabaseName(teacher.databaseName)) throw new Error('教师账号当前不可用');
    const dbName = teacher.databaseName;
    if (!pool) {
      return runWithRequestDb({ client: sharedPrisma, dbName }, () => runAsTeacher(teacherId, () => operation(sharedPrisma)));
    }
    const client = await pool.acquire(dbName);
    try {
      return await runWithRequestDb({ client, dbName }, () => runAsTeacher(teacherId, () => operation(client)));
    } finally {
      pool.release(dbName);
    }
  };
}
