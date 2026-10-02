import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, describe, expect, it } from 'vitest';
import { createFieldCipher } from '../../../src/shared/field-encryption/index.js';
import { createWechatSessionRepository } from '../../../src/features/wechat/wechat-session-repository.js';
import { createChannelIdentityService } from '../../../src/features/wechat/channel-identity-service.js';
import type { IlinkSession } from '../../../src/features/wechat/ilink-login-provider.js';
const prisma = new PrismaClient(); const teachers: string[] = [];
const cipher = createFieldCipher(Buffer.alloc(32, 31)); const repository = createWechatSessionRepository(prisma, cipher);
const identity = createChannelIdentityService({ prisma });
async function teacher() {
  const id = randomUUID(); const row = await prisma.teacherRegistry.create({ data: { email: `wechat-session-${id}@example.test`,
    passwordHash: 'synthetic-only', displayName: '合成教师', databaseName: `synthetic_${id.replaceAll('-', '')}` } });
  teachers.push(row.id); return row.id;
}
function session(): IlinkSession { return { botToken: `synthetic-token-${randomUUID()}`, externalUserId: `wx-${randomUUID()}`, botId: `bot-${randomUUID()}`, baseUrl: 'https://ilinkai.weixin.qq.com' }; }
afterAll(async () => { await prisma.channelIdentity.deleteMany({ where: { teacherId: { in: teachers } } }); await prisma.teacherRegistry.deleteMany({ where: { id: { in: teachers } } }); await prisma.$disconnect(); });
describe('persisted teacher WeChat sessions', () => {
  it('encrypts credentials, restores server session, excludes secrets from public identities, and removes only the binding', async () => {
    const teacherId = await teacher(); const credentials = session();
    expect((await repository.save(teacherId, credentials)).ok).toBe(true);
    const row = await prisma.channelIdentity.findFirstOrThrow({ where: { teacherId } });
    expect(row.sessionCiphertext).toMatch(/^enc:v1:/); expect(row.sessionCiphertext).not.toContain(credentials.botToken);
    expect((await repository.list()).find(item => item.teacherId === teacherId)?.session).toEqual(credentials);
    expect(JSON.stringify(await identity.listByTeacher({ teacherId }))).not.toContain('sessionCiphertext');
    expect((await repository.remove(teacherId)).ok).toBe(true); expect(await repository.hasBinding(teacherId)).toBe(false);
    expect(await prisma.teacherRegistry.findUnique({ where: { id: teacherId } })).not.toBeNull();
  });
  it('rejects cross-teacher ownership and requires unbinding before switching WeChat accounts', async () => {
    const a = await teacher(); const b = await teacher(); const credentials = session();
    expect((await repository.save(a, credentials)).ok).toBe(true);
    expect((await repository.save(b, credentials)).ok).toBe(false);
    expect((await repository.save(a, session())).ok).toBe(false);
    expect(await prisma.channelIdentity.count({ where: { teacherId: a } })).toBe(1);
  });
  it('stops resolving disabled teachers and excludes them from restoration and new binding', async () => {
    const teacherId = await teacher(); const credentials = session(); await repository.save(teacherId, credentials);
    expect(await identity.resolveTeacherId({ platform: 'wechat', externalUserId: credentials.externalUserId })).toEqual({ ok: true, value: teacherId });
    await prisma.teacherRegistry.update({ where: { id: teacherId }, data: { status: 'disabled' } });
    expect(await identity.resolveTeacherId({ platform: 'wechat', externalUserId: credentials.externalUserId })).toEqual({ ok: true, value: null });
    expect(await identity.resolveChannelBinding({ platform: 'wechat', externalUserId: credentials.externalUserId })).toEqual({ ok: true, value: null });
    expect((await repository.list()).some(item => item.teacherId === teacherId)).toBe(false);
    expect((await repository.save(teacherId, credentials)).ok).toBe(false);
  });
});
