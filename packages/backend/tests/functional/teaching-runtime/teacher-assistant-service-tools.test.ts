import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { ok } from '@teacher-platform/contracts';
import { createToolRegistry } from '../../../src/shared/tool-registry/tool-registry.js';
import {
  createTeacherPreferencesUpdateActionExecutor,
  registerTeacherPreferencesAssistantTools,
  TEACHER_PREFERENCE_CONFIRMATION_TARGET,
} from '../../../src/app/teaching-runtime/teacher-preferences-assistant.js';
import { registerTeacherServiceQueryTools } from '../../../src/app/teaching-runtime/teacher-service-query-tools.js';
import { createTeachingRegistry } from '../../../src/app/teaching-runtime/create-teaching-registry.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createTeacherPreferencesService } from '../../../src/features/teacher-preferences/teacher-preferences-service.js';

const runPostgresIntegration = process.env.TEACHER_PLATFORM_TEST_DATABASE === '1';

describe('teacher preference assistant tools', () => {
  it('reads only the context teacher and prepares a full, version-bound confirmation without saving', async () => {
    const preferences = { background: '数学教学', expression: '简洁温和', revision: 7 };
    const get = vi.fn(async () => ok(preferences));
    const getForAssistant = vi.fn(async () => ok({ ...preferences, studioName: '数学工作室' }));
    const prepareUpdate = vi.fn(async () => ok({ status: 'pending_confirmation', summary: '已准备确认卡' }));
    const registry = createToolRegistry();
    registerTeacherPreferencesAssistantTools(registry, { preferences: { get, getForAssistant }, prepareUpdate });

    const read = await registry.execute('teacher.preferences.get', {}, { teacherId: 'teacher-a' });
    expect(read).toMatchObject({ ok: true, value: { background: '数学教学', revision: 7, studioName: '数学工作室' } });
    expect(getForAssistant).toHaveBeenCalledWith('teacher-a');
    const forgedRead = await registry.execute('teacher.preferences.get', { teacherId: 'teacher-b' }, { teacherId: 'teacher-a' });
    expect(forgedRead).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    expect(getForAssistant).toHaveBeenCalledTimes(1);

    const proposed = await registry.execute('teacher.preferences.update.prepare', { expression: '先说明学生做得好的地方' }, { teacherId: 'teacher-a' });
    expect(proposed).toMatchObject({ ok: true, value: { status: 'pending_confirmation' } });
    expect(get).toHaveBeenCalledWith('teacher-a');
    expect(prepareUpdate).toHaveBeenCalledWith({ teacherId: 'teacher-a', expectedRevision: 7,
      background: '数学教学', expression: '先说明学生做得好的地方' });
  });

  it('rejects forged ownership fields and refuses confirmation text too long to review in full', async () => {
    const prepareUpdate = vi.fn(async () => ok({ status: 'pending_confirmation' }));
    const registry = createToolRegistry();
    const preferences = { background: '', expression: '', revision: 0 };
    registerTeacherPreferencesAssistantTools(registry, {
      preferences: { get: async () => ok(preferences), getForAssistant: async () => ok({ ...preferences, studioName: '教师工作室' }) }, prepareUpdate,
    });
    const forged = await registry.execute('teacher.preferences.update.prepare', { teacherId: 'other-teacher', background: 'x' }, { teacherId: 'teacher-a' });
    expect(forged).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    const tooLong = await registry.execute('teacher.preferences.update.prepare', { background: 'x'.repeat(1_001) }, { teacherId: 'teacher-a' });
    expect(tooLong).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    expect(prepareUpdate).not.toHaveBeenCalled();
  });

  it.skipIf(!runPostgresIntegration)('reads the saved studio name from the current teacher workspace', async () => {
    const prisma = new PrismaClient();
    const teacherId = `assistant-studio-${randomUUID()}`;
    const studioName = '物理教学测试工作室';
    const preferences = createTeacherPreferencesService({ getClient: async () => prisma });
    const registry = createToolRegistry();
    registerTeacherPreferencesAssistantTools(registry, { preferences, prepareUpdate: vi.fn() });
    try {
      await prisma.teacherWorkspacePreference.create({ data: { teacherId, studioName } });
      const read = (id: string) => registry.execute('teacher.preferences.get', {}, { teacherId: id });
      const defaults = { background: '', expression: '', revision: 0 };
      expect(await read(teacherId)).toEqual(ok({ ...defaults, studioName }));
      expect(await read(`${teacherId}-other`)).toEqual(ok({ ...defaults, studioName: '教师工作室' }));
      expect(await preferences.get(teacherId)).toEqual(ok(defaults));
    } finally {
      await prisma.teacherWorkspacePreference.deleteMany({ where: { teacherId } });
      await prisma.$disconnect();
    }
  });

  it('exports a confirmation executor that encrypts only allow-listed fields and uses the supplied transaction', async () => {
    const findUnique = vi.fn(async () => null);
    const upsert = vi.fn(async () => ({}));
    const tx = { teacherWorkspacePreference: { findUnique, upsert } } as never;
    const cipher = createFieldCipher(loadEncryptionKey().key);
    const executor = createTeacherPreferencesUpdateActionExecutor({ tx, cipher,
      trustedClock: { now: async () => ok(new Date('2026-10-02T00:00:00.000Z')) } });
    const result = await executor.execute({ pendingActionId: 'pending-1', teacherId: 'teacher-a',
      target: { type: TEACHER_PREFERENCE_CONFIRMATION_TARGET as never, id: 'teacher-a' },
      parameters: { background: '数学教师', expression: '简洁温和', expectedRevision: 0 } });
    expect(result).toMatchObject({ ok: true, value: { summary: '教学偏好已保存。', references: [] } });
    expect(upsert).toHaveBeenCalledOnce();
    const data = upsert.mock.calls[0]?.[0].create as { teachingPreferences: unknown; teachingRevision: number };
    expect(data.teachingRevision).toBe(1);
    expect(JSON.stringify(data.teachingPreferences)).not.toContain('数学教师');
  });

  it.skipIf(!runPostgresIntegration)('persists by CAS in a real isolated transaction and permits only exact retry', async () => {
    const prisma = new PrismaClient();
    const teacherId = `assistant-preferences-${randomUUID()}`;
    const cipher = createFieldCipher(loadEncryptionKey().key);
    try {
      const input = { pendingActionId: 'pending-preferences-1', teacherId,
        target: { type: TEACHER_PREFERENCE_CONFIRMATION_TARGET as never, id: teacherId },
        parameters: { background: '数学教师', expression: '简洁温和', expectedRevision: 0 } };
      const created = await prisma.$transaction(tx => createTeacherPreferencesUpdateActionExecutor({ tx, cipher }).execute(input));
      expect(created.ok).toBe(true);
      const stored = await prisma.teacherWorkspacePreference.findUniqueOrThrow({ where: { teacherId } });
      expect(stored.teachingRevision).toBe(1);
      expect(JSON.stringify(stored.teachingPreferences)).not.toContain('数学教师');

      const exactRetry = await prisma.$transaction(tx => createTeacherPreferencesUpdateActionExecutor({ tx, cipher }).execute(input));
      expect(exactRetry).toMatchObject({ ok: true, value: { summary: '教学偏好已保存。' } });
      expect((await prisma.teacherWorkspacePreference.findUniqueOrThrow({ where: { teacherId } })).teachingRevision).toBe(1);

      const stale = await prisma.$transaction(tx => createTeacherPreferencesUpdateActionExecutor({ tx, cipher }).execute({
        ...input, parameters: { background: '不可覆盖', expression: '旧版本', expectedRevision: 0 },
      }));
      expect(stale).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
    } finally {
      await prisma.teacherWorkspacePreference.deleteMany({ where: { teacherId } });
      await prisma.$disconnect();
    }
  });
});

describe('teacher service query assistant tools', () => {
  it('uses database time through the formal registry and refuses a missing or failed clock', async () => {
    const summary = vi.fn(async () => ({}));
    const query = vi.fn(async () => [{ now: new Date('2026-10-02T16:01:00.000Z') }]);
    const registry = createTeachingRegistry(async () => ({ $queryRaw: query }) as unknown as PrismaClient,
      { teacherServiceQueries: { providerUsage: { summary } as never } });
    expect(await registry.execute('teacher.usage.summary', {}, { teacherId: 'teacher-a' })).toMatchObject({ ok: true });
    expect(summary).toHaveBeenCalledWith('teacher-a', new Date('2026-10-02T16:00:00.000Z'), new Date('2026-10-03T16:00:00.000Z'));
    query.mockRejectedValueOnce(new Error('private database failure'));
    const failed = await registry.execute('teacher.usage.summary', {}, { teacherId: 'teacher-a' });
    expect(failed).toMatchObject({ ok: false, error: { code: 'INTERNAL_ERROR' } });
    expect(JSON.stringify(failed)).not.toContain('private database failure');
    const unconfigured = createToolRegistry();
    registerTeacherServiceQueryTools(unconfigured, { providerUsage: { summary } as never });
    expect(await unconfigured.execute('teacher.usage.summary', {}, { teacherId: 'teacher-a' })).toMatchObject({ ok: false });
    expect(summary).toHaveBeenCalledTimes(1);
  });
  it('scopes usage to ToolContext and defaults the range to today in China time', async () => {
    const summary = vi.fn(async (_teacherId: string, _from: Date, _to: Date) => ({ from: '', to: '', totals: { requests: 0 }, byProvider: [], quality: { unknownRequests: 0 } }));
    const registry = createToolRegistry();
    registerTeacherServiceQueryTools(registry, { providerUsage: { summary }, now: () => new Date('2026-10-02T02:00:00.000Z') });
    const result = await registry.execute('teacher.usage.summary', {}, { teacherId: 'teacher-a' });
    expect(summary).toHaveBeenCalledTimes(1);
    expect(summary.mock.calls[0]?.[0]).toBe('teacher-a');
    expect(summary.mock.calls[0]?.[1].toISOString()).toBe('2026-10-01T16:00:00.000Z');
    expect(summary.mock.calls[0]?.[2].toISOString()).toBe('2026-10-02T16:00:00.000Z');
    expect(result).toMatchObject({ ok: true, value: { cost: { status: 'unknown', amountMicroCny: null } } });
  });

  it('keeps unconfigured quota unknown and never takes identity from arguments', async () => {
    const snapshot = vi.fn(async (_teacherId?: string) => ({ configured: false as const, day: '2026-10-02', resetsAt: '2026-10-02T16:00:00.000Z' }));
    const registry = createToolRegistry();
    registerTeacherServiceQueryTools(registry, { providerUsage: { summary: async () => { throw new Error('unused'); } }, budget: { snapshot } });
    const result = await registry.execute('teacher.usage.budget', {}, { teacherId: 'teacher-a' });
    expect(snapshot).toHaveBeenCalledWith('teacher-a');
    expect(result).toMatchObject({ ok: true, value: { status: 'not_configured', tokenLimit: null, remainingTokens: null } });
    const forged = await registry.execute('teacher.usage.budget', { teacherId: 'teacher-b' }, { teacherId: 'teacher-a' });
    expect(forged).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
  });

  it('sanitizes service status and returns the requested plain-language help topic', async () => {
    const registry = createToolRegistry();
    registerTeacherServiceQueryTools(registry, {
      providerUsage: { summary: async () => { throw new Error('unused'); } },
      runtimeAvailability: () => 'ready',
      budget: { snapshot: async () => ({ configured: false as const, day: '2026-10-02', resetsAt: '2026-10-02T16:00:00.000Z' }) },
    });
    const status = await registry.execute('teacher.service.status', {}, { teacherId: 'teacher-a' });
    expect(status).toMatchObject({ ok: true, value: { teachingAi: 'available', quota: { status: 'not_configured' }, newCalls: 'paused' } });
    expect(JSON.stringify(status)).not.toContain('ready');
    const help = await registry.execute('teacher.help', { topic: 'privacy' }, { teacherId: 'teacher-a' });
    expect(help).toMatchObject({ ok: true, value: { topic: 'privacy' } });
    expect(JSON.stringify(help)).toContain('截图或片段由你选择');
  });

  it('rejects invalid date ranges instead of sending broad usage queries', async () => {
    const summary = vi.fn(async () => ({ from: '', to: '', totals: {}, byProvider: [], quality: {} }));
    const registry = createToolRegistry();
    registerTeacherServiceQueryTools(registry, { providerUsage: { summary } });
    const result = await registry.execute('teacher.usage.summary', {
      from: '2024-01-01T00:00:00Z', to: '2026-10-02T00:00:00Z',
    }, { teacherId: 'teacher-a' });
    expect(result).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    expect(summary).not.toHaveBeenCalled();
  });
});
