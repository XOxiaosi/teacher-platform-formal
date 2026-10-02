import type { PrismaClient } from '@prisma/client';
import { err, internalError, ok, validationError, type CommonError, type Result } from '@teacher-platform/contracts';
import type { FieldCipher } from '../../shared/field-encryption/index.js';
import { isEncryptedField } from '../../shared/field-encryption/index.js';
import { trustedIlinkBaseUrl, type IlinkSession } from './ilink-login-provider.js';

export interface WechatSessionRepository {
  save(teacherId: string, session: IlinkSession): Promise<Result<void, CommonError>>;
  remove(teacherId: string): Promise<Result<void, CommonError>>;
  list(): Promise<Array<{ teacherId: string; session: IlinkSession }>>;
  hasBinding(teacherId: string): Promise<boolean>;
  getBindingId(teacherId: string): Promise<string | null>;
}
/** Credentials are encrypted at rest and never returned through the identity DTO. */
export function createWechatSessionRepository(prisma: PrismaClient, cipher: FieldCipher): WechatSessionRepository {
  return {
    async save(teacherId, session) {
      try {
        return await prisma.$transaction(async tx => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`wechat-binding:${teacherId}`}))`;
          if (!await tx.teacherRegistry.findFirst({ where: { id: teacherId, status: 'active' }, select: { id: true } })) {
            return err(validationError('教师账号当前不可用，请重新登录'));
          }
          const other = await tx.channelIdentity.findUnique({ where: { platform_externalUserId: { platform: 'wechat', externalUserId: session.externalUserId } } });
          if (other && other.teacherId !== teacherId) return err(validationError('该微信已关联其他教师账号，请先解除原关联'));
          const existing = await tx.channelIdentity.findFirst({ where: { teacherId, platform: 'wechat' } });
          if (existing && existing.externalUserId !== session.externalUserId) return err(validationError('请先解除当前微信关联，再连接其他微信'));
          const data = { providerChannelId: session.botId, sessionCiphertext: cipher.encrypt(JSON.stringify(session)) };
          if (existing) await tx.channelIdentity.update({ where: { id: existing.id }, data });
          else await tx.channelIdentity.create({ data: { teacherId, platform: 'wechat', externalUserId: session.externalUserId, ...data } });
          return ok(undefined);
        });
      } catch { return err(internalError('微信关联未保存，请重新连接')); }
    },
    async remove(teacherId) {
      try {
        await prisma.$transaction(async tx => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`wechat-binding:${teacherId}`}))`;
          await tx.channelIdentity.deleteMany({ where: { teacherId, platform: 'wechat' } });
        });
        return ok(undefined);
      } catch { return err(internalError('解除微信关联失败，请重试')); }
    },
    async list() {
      const rows = await prisma.channelIdentity.findMany({ where: { platform: 'wechat', sessionCiphertext: { not: null }, teacher: { status: 'active' } } });
      return rows.flatMap(row => {
        try {
          if (!row.sessionCiphertext || !isEncryptedField(row.sessionCiphertext)) return [];
          const value = JSON.parse(cipher.decrypt(row.sessionCiphertext)) as IlinkSession;
          if (!value.botToken || value.externalUserId !== row.externalUserId || value.botId !== row.providerChannelId
            || !trustedIlinkBaseUrl(value.baseUrl)) return [];
          return [{ teacherId: row.teacherId, session: value }];
        } catch { return []; }
      });
    },
    async hasBinding(teacherId) { return !!await prisma.channelIdentity.findFirst({ where: { teacherId, platform: 'wechat', teacher: { status: 'active' } }, select: { id: true } }); },
    async getBindingId(teacherId) {
      const row = await prisma.channelIdentity.findFirst({ where: { teacherId, platform: 'wechat', teacher: { status: 'active' } }, select: { id: true } });
      return row?.id ?? null;
    },
  };
}
