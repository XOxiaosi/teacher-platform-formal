import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createTeachingRegistry } from '../../../src/app/teaching-runtime/create-teaching-registry.js';
import { createTeachingQueryTools } from '../../../src/app/teaching-runtime/teaching-query-tools.js';
import { createToolRegistry } from '../../../src/shared/tool-registry/index.js';
import { registerP0ReadTools } from '../../../src/app/tools/register-p0-read-tools.js';
import { sourceRefsFromQuery } from '../../../src/features/teaching-tasks/teaching-task-sources.js';

let database: IsolatedPostgres;
let prisma: PrismaClient;
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });

describe('compact agent student lookup', () => {
  it('filters before pagination, isolates teachers and retains source versions without verbose profile fields', async () => {
    const teacherId = randomUUID();
    for (let index = 0; index < 25; index++) await prisma.student.create({ data: {
      teacherId, name: `普通学生${index}`, grade: '高一', stageGoal: '私有长篇目标'.repeat(300),
    } });
    const target = await prisma.student.create({ data: { teacherId, name: '目标学生甲', grade: '高二', unitPriceCents: 55000 } });
    await prisma.student.create({ data: { teacherId: randomUUID(), name: '目标学生甲', grade: '高二' } });
    await prisma.student.create({ data: { teacherId, name: '目标学生甲', grade: '高三' } });
    const tools = createTeachingQueryTools(createTeachingRegistry(async () => prisma), teacherId);
    const result = await tools.execute('students.list', { name: '目标学生', grade: '高二', pageSize: 1 });
    expect(result).toMatchObject({ ok: true, value: { total: 1, page: 1, pageSize: 1, hasMore: false,
      items: [{ id: target.id, name: target.name, grade: '高二', unitPriceCents: 55000 }] } });
    if (!result.ok) throw new Error('query failed');
    expect(JSON.stringify(result.value)).not.toContain('stageGoal');
    expect(JSON.stringify(result.value)).not.toContain('teacherId');
    expect(sourceRefsFromQuery('students.list', {}, result.value)).toEqual([{ type: 'Student', id: target.id, version: target.updatedAtTs.toISOString() }]);
    const first = await tools.execute('students.list', { grade: '高一', page: 1, pageSize: 20 });
    const second = await tools.execute('students.list', { grade: '高一', page: 2, pageSize: 20 });
    expect(first).toMatchObject({ ok: true, value: { total: 25, hasMore: true } });
    expect(second).toMatchObject({ ok: true, value: { total: 25, hasMore: false } });
    if (first.ok && second.ok) {
      const left = (first.value as { items: { id: string }[] }).items.map(row => row.id);
      const right = (second.value as { items: { id: string }[] }).items.map(row => row.id);
      expect(left).toHaveLength(20); expect(right).toHaveLength(5);
      expect(right.some(id => left.includes(id))).toBe(false);
    }
  });

  it('rejects invalid filters, oversized pages and attempts to override ownership', async () => {
    const tools = createTeachingQueryTools(createTeachingRegistry(async () => prisma), randomUUID());
    for (const args of [{ teacherId: 'other' }, { name: '' }, { grade: 2 }, { page: -1 }, { page: 1.2 },
      { pageSize: 10000 }, { name: 'a'.repeat(201) }]) {
      expect((await tools.execute('students.list', args)).ok).toBe(false);
    }
  });

  it('preserves the legacy registry result by default', async () => {
    const teacherId = randomUUID();
    await prisma.student.create({ data: { teacherId, name: '旧调用', grade: '高一', stageGoal: '完整目标' } });
    const registry = createToolRegistry(); registerP0ReadTools(registry, { getClient: async () => prisma });
    const result = await createTeachingQueryTools(registry, teacherId).execute('students.list', {});
    expect(result).toMatchObject({ ok: true, value: { total: 1, items: [{ stageGoal: '完整目标', teacherId }] } });
  });
});
