import { Prisma, type PrismaClient } from '@prisma/client';
import { err, internalError, ok, validationError, versionConflict } from '@teacher-platform/contracts';
import { createFieldCipherFromEnv, decryptJsonFieldValue, encryptJsonFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';

export interface TeachingPreferences { background: string; expression: string; revision: number }
const empty = { background: '', expression: '' };
export function createTeacherPreferencesService(options: { getClient: () => Promise<PrismaClient>; cipher?: FieldCipher }) {
  const cipher = options.cipher ?? createFieldCipherFromEnv();
  function view(row: { teachingPreferences: unknown; teachingRevision: number } | null): TeachingPreferences {
    if (!row?.teachingPreferences) return { ...empty, revision: row?.teachingRevision ?? 0 };
    const value = decryptJsonFieldValue(cipher, row.teachingPreferences) as typeof empty;
    if (typeof value?.background !== 'string' || typeof value?.expression !== 'string') throw new Error('偏好内容无法读取');
    return { background: value.background, expression: value.expression, revision: row.teachingRevision };
  }
  return {
    async get(teacherId: string) {
      try { const prisma = await options.getClient(); return ok(view(await prisma.teacherWorkspacePreference.findUnique({ where: { teacherId } }))); }
      catch { return err(internalError('教学偏好暂时无法读取，请重试')); }
    },
    async getForAssistant(teacherId: string) {
      try {
        const prisma = await options.getClient();
        const row = await prisma.teacherWorkspacePreference.findUnique({ where: { teacherId },
          select: { studioName: true, teachingPreferences: true, teachingRevision: true } });
        return ok({ ...view(row), studioName: row?.studioName || '教师工作室' });
      } catch { return err(internalError('工作室设置暂时无法读取，请重试')); }
    },
    async save(teacherId: string, input: { background: string; expression: string; expectedRevision: number }) {
      if (typeof input.background !== 'string' || typeof input.expression !== 'string'
        || input.background.length > 4000 || input.expression.length > 8000
        || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) return err(validationError('教学背景最多4000字，表达偏好最多8000字，请核对内容和版本'));
      if (!cipher) return err(internalError('教学偏好暂时无法安全保存'));
      const value = { background: input.background.trim(), expression: input.expression.trim() };
      try {
        const prisma = await options.getClient();
        return await prisma.$transaction(async tx => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`workspace-web:${teacherId}`}))`;
          const previous = view(await tx.teacherWorkspacePreference.findUnique({ where: { teacherId } }));
          if (previous.revision !== input.expectedRevision) {
            // A lost response may be retried once. Later edits are never overwritten.
            if (previous.revision === input.expectedRevision + 1 && previous.background === value.background && previous.expression === value.expression) return ok(previous);
            return err({ ...versionConflict(), message: '教学偏好已在其他页面更新，请重新读取后核对；你的输入仍保留。' });
          }
          const clock = await createDatabaseTrustedClock(tx).now(); if (!clock.ok) return clock;
          const teachingPreferences = value.background || value.expression ? encryptJsonFieldValue(cipher, value) as Prisma.InputJsonValue : Prisma.DbNull;
          const row = await tx.teacherWorkspacePreference.upsert({ where: { teacherId },
            create: { teacherId, teachingPreferences, teachingRevision: 1, updatedAtTs: clock.value },
            update: { teachingPreferences, teachingRevision: { increment: 1 }, updatedAtTs: clock.value } });
          return ok(view(row));
        });
      } catch { return err(internalError('教学偏好尚未确认保存，请重试')); }
    },
  };
}
