import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import type { DatabaseClientPool } from '../../../src/shared/database-pool/index.js';
import { createMediaTenantClientRunner } from '../../../src/app/composition/media-tenant-context.js';

const prisma = new PrismaClient();
const teacherId = `media_tenant_ctx_${randomBytes(6).toString('hex')}`;

afterAll(async () => {
  await prisma.teacherRegistry.deleteMany({ where: { id: teacherId } });
  await prisma.$disconnect();
});

describe('media background tenant context', () => {
  it('revalidates the active safe tenant on each attempt and releases every acquired client', async () => {
    await prisma.teacherRegistry.create({ data: {
      id: teacherId,
      email: `${teacherId}@example.test`,
      passwordHash: 'synthetic-test-hash',
      displayName: '合成媒体租户',
      status: 'active',
      databaseName: 'teacher_db_media_context',
    } });
    const acquired: string[] = [];
    const released: string[] = [];
    const pool: DatabaseClientPool = {
      async acquire(databaseName) { acquired.push(databaseName); return prisma; },
      release(databaseName) { released.push(databaseName); },
      async closeAll() {},
      size() { return 1; },
    };
    const withTenantClient = createMediaTenantClientRunner(prisma, pool);
    const run = () => withTenantClient(teacherId, async client => {
      const values = await client.$queryRaw<{ value: number }[]>`SELECT 1 AS value`;
      return values[0].value;
    });

    expect(await run()).toBe(1);
    expect(await run()).toBe(1);
    expect(acquired).toEqual(['teacher_db_media_context', 'teacher_db_media_context']);
    expect(released).toEqual(['teacher_db_media_context', 'teacher_db_media_context']);

    await prisma.teacherRegistry.update({ where: { id: teacherId }, data: { status: 'disabled' } });
    await expect(run()).rejects.toThrow('教师账号当前不可用');
    await prisma.teacherRegistry.update({ where: { id: teacherId }, data: { status: 'active', databaseName: '../unsafe' } });
    await expect(run()).rejects.toThrow('教师账号当前不可用');
    expect(acquired).toHaveLength(2);
    expect(released).toHaveLength(2);
  });
});
