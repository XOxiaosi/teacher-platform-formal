import type { PrismaClient } from '@prisma/client';
import { createI2AssessmentService } from '../../features/teaching-content/i2-assessments/service.js';
import { parseI2Config } from '../../features/teaching-content/i2-assessments/config.js';
import { fault } from '../../features/teaching-content/i2-assessments/types.js';
import { isSafeAdminDatabaseName } from '../../features/admin/teacher-overview.js';
import { createClientProvider, type DatabaseClientPool } from '../../shared/database-pool/index.js';

/** Services resolve a controlled teacher binding before acquiring a tenant connection. */
export function createPlatformI2Service(prisma: PrismaClient, registryClient: PrismaClient, pool?: DatabaseClientPool) {
  const raw = process.env.I2_PLATFORM_CONFIG_JSON;
  if (!raw) return null;
  const config = parseI2Config(raw);
  return { config, service: createI2AssessmentService({
    config, registryClient, getClient: createClientProvider(prisma).getClient,
    getOwnerClient: async teacherId => {
      const teacher = await registryClient.teacherRegistry.findFirst({ where: { id: teacherId, status: 'active' } });
      if (!teacher) fault('i2_teacher_unavailable', 'teacherIdentityRef', '教师绑定当前不可用。', 403);
      if (!pool) return prisma;
      if (!isSafeAdminDatabaseName(teacher.databaseName)) fault('i2_teacher_unavailable', 'teacherIdentityRef', '教师绑定当前不可用。', 403);
      const client = await pool.acquire(teacher.databaseName);
      return { client, release: () => pool.release(teacher.databaseName) };
    },
  }) };
}
