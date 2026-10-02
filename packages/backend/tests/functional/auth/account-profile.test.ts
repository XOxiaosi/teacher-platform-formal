import { afterAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { createAuthRouter } from '../../../src/app/routes/auth.routes.js';
import { createAuthService } from '../../../src/features/auth/index.js';
import { createDatabaseTrustedClock } from '../../../src/shared/trusted-clock/database-trusted-clock.js';
import { seedInvitation } from '../../helpers/invitations.js';

const prisma = new PrismaClient();
const auth = createAuthService({ prisma, clock: createDatabaseTrustedClock(prisma) });
const app = express();
app.use(express.json());
app.use('/api/v1', createAuthRouter(auth));
const teacherIds: string[] = [];
const invitationIds: string[] = [];

afterAll(async () => {
  await prisma.sessionStore.deleteMany({ where: { teacherId: { in: teacherIds } } });
  await prisma.teacherRegistry.deleteMany({ where: { id: { in: teacherIds } } });
  await prisma.teacherInvitation.deleteMany({ where: { id: { in: invitationIds } } });
  await prisma.$disconnect();
});

async function createTeacher(label: string) {
  const email = `profile-${label}-${randomBytes(5).toString('hex')}@example.com`;
  const invitation = await seedInvitation(prisma, { email });
  invitationIds.push(invitation.id);
  const accepted = await auth.acceptInvitation({ token: invitation.token, password: 'password123', displayName: '初始姓名' });
  if (!accepted.ok) throw new Error(`创建合成教师失败：${accepted.error.message}`);
  teacherIds.push(accepted.value.teacher.id);
  return accepted.value;
}

function patchAsTeacher(token: string, body: unknown) {
  return request(app).patch('/api/v1/auth/me').set('Cookie', `sessionToken=${token}`).send(body);
}

describe('教师本人账号姓名编辑 API', () => {
  it('科目和姓名共同保存、刷新回读，旧姓名请求保留科目，空字符串清空科目', async () => {
    const session = await createTeacher('subject');
    const first = await patchAsTeacher(session.token, { displayName: '任课老师', teachingSubject: ' 数学、英语 ', expectedUpdatedAt: session.teacher.updatedAtTs.toISOString() });
    expect(first.status).toBe(200);
    expect(first.body.data.teachingSubject).toBe('数学、英语');
    const read = await request(app).get('/api/v1/auth/me').set('Cookie', `sessionToken=${session.token}`);
    expect(read.body.data.teachingSubject).toBe('数学、英语');
    const legacy = await patchAsTeacher(session.token, { displayName: '改名老师', expectedUpdatedAt: read.body.data.updatedAtTs });
    expect(legacy.status).toBe(200);
    expect(legacy.body.data.teachingSubject).toBe('数学、英语');
    const invalid = await patchAsTeacher(session.token, { displayName: '不写入', teachingSubject: '科'.repeat(81), expectedUpdatedAt: legacy.body.data.updatedAtTs });
    expect(invalid.status).toBe(400);
    const invalidType = await patchAsTeacher(session.token, { displayName: '不写入', teachingSubject: null, expectedUpdatedAt: legacy.body.data.updatedAtTs });
    expect(invalidType.status).toBe(400);
    const clear = await patchAsTeacher(session.token, { displayName: '改名老师', teachingSubject: '', expectedUpdatedAt: legacy.body.data.updatedAtTs });
    expect(clear.status).toBe(200);
    expect(clear.body.data.teachingSubject).toBeNull();
    expect((await prisma.teacherRegistry.findUniqueOrThrow({ where: { id: session.teacher.id } })).teachingSubject).toBeNull();
  });
  it('仅通过当前 session 更新显示姓名并返回数据库回读资料', async () => {
    const session = await createTeacher('readback');
    const response = await patchAsTeacher(session.token, {
      displayName: '回读姓名',
      expectedUpdatedAt: session.teacher.updatedAtTs.toISOString(),
    });

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({
      id: session.teacher.id,
      email: session.teacher.email,
      displayName: '回读姓名',
    });
    expect(new Date(response.body.data.updatedAtTs).getTime()).toBeGreaterThan(session.teacher.updatedAtTs.getTime());
    const stored = await prisma.teacherRegistry.findUniqueOrThrow({ where: { id: session.teacher.id } });
    expect(stored.displayName).toBe('回读姓名');
    expect(stored.email).toBe(session.teacher.email);
  });

  it('拒绝空姓名、超长姓名、额外身份字段和缺失 session', async () => {
    const session = await createTeacher('validation');
    const otherTeacher = await createTeacher('other-tenant');
    const version = session.teacher.updatedAtTs.toISOString();
    const blank = await patchAsTeacher(session.token, { displayName: '  ', expectedUpdatedAt: version });
    const tooLong = await patchAsTeacher(session.token, { displayName: '名'.repeat(81), expectedUpdatedAt: version });
    const crossTenantAttempt = await patchAsTeacher(session.token, {
      displayName: '不应写入', expectedUpdatedAt: version, teacherId: otherTeacher.teacher.id,
    });
    const anonymous = await request(app).patch('/api/v1/auth/me').send({ displayName: '匿名', expectedUpdatedAt: version });

    expect(blank.status).toBe(400);
    expect(tooLong.status).toBe(400);
    expect(crossTenantAttempt.status).toBe(400);
    expect(anonymous.status).toBe(401);
    expect((await prisma.teacherRegistry.findUniqueOrThrow({ where: { id: session.teacher.id } })).displayName).toBe('初始姓名');
    expect((await prisma.teacherRegistry.findUniqueOrThrow({ where: { id: otherTeacher.teacher.id } })).displayName).toBe('初始姓名');
  });

  it('版本条件只允许一个并发更新成功，旧版本随后返回 409', async () => {
    const session = await createTeacher('concurrency');
    const expectedUpdatedAt = session.teacher.updatedAtTs.toISOString();
    const [first, second] = await Promise.all([
      patchAsTeacher(session.token, { displayName: '并发姓名一', expectedUpdatedAt }),
      patchAsTeacher(session.token, { displayName: '并发姓名二', expectedUpdatedAt }),
    ]);
    const responses = [first, second];
    expect(responses.filter((response) => response.status === 200)).toHaveLength(1);
    expect(responses.filter((response) => response.status === 409)).toHaveLength(1);
    const updated = await prisma.teacherRegistry.findUniqueOrThrow({ where: { id: session.teacher.id } });
    expect(['并发姓名一', '并发姓名二']).toContain(updated.displayName);

    const stale = await patchAsTeacher(session.token, { displayName: '旧版本覆盖', expectedUpdatedAt });
    expect(stale.status).toBe(409);
    expect((await prisma.teacherRegistry.findUniqueOrThrow({ where: { id: session.teacher.id } })).displayName).toBe(updated.displayName);
  });

  it('资料读取和更新在开发、生产环境都只接受 session 身份', async () => {
    const teacherA = await createTeacher('session-a');
    const teacherB = await createTeacher('session-b');
    const priorNodeEnv = process.env.NODE_ENV;
    try {
      for (const nodeEnv of ['development', 'production']) {
        process.env.NODE_ENV = nodeEnv;
        const noCookieRead = await request(app).get('/api/v1/auth/me').set('x-teacher-id', teacherB.teacher.id);
        const invalidCookieRead = await request(app).get('/api/v1/auth/me')
          .set('Cookie', 'sessionToken=invalid-session-token').set('x-teacher-id', teacherB.teacher.id);
        const noCookieWrite = await request(app).patch('/api/v1/auth/me').set('x-teacher-id', teacherB.teacher.id).send({
          displayName: `无cookie-${nodeEnv}`, expectedUpdatedAt: teacherB.teacher.updatedAtTs.toISOString(),
        });
        const invalidCookieWrite = await request(app).patch('/api/v1/auth/me')
          .set('Cookie', 'sessionToken=invalid-session-token').set('x-teacher-id', teacherB.teacher.id).send({
            displayName: `无效cookie-${nodeEnv}`, expectedUpdatedAt: teacherB.teacher.updatedAtTs.toISOString(),
          });
        expect(noCookieRead.status).toBe(401);
        expect(invalidCookieRead.status).toBe(401);
        expect(noCookieWrite.status).toBe(401);
        expect(invalidCookieWrite.status).toBe(401);

        const readAsA = await request(app).get('/api/v1/auth/me')
          .set('Cookie', `sessionToken=${teacherA.token}`).set('x-teacher-id', teacherB.teacher.id);
        expect(readAsA.status).toBe(200);
        expect(readAsA.body.data.id).toBe(teacherA.teacher.id);
        const writeAsA = await request(app).patch('/api/v1/auth/me')
          .set('Cookie', `sessionToken=${teacherA.token}`).set('x-teacher-id', teacherB.teacher.id).send({
            displayName: `仅更新A-${nodeEnv}`,
            expectedUpdatedAt: readAsA.body.data.updatedAtTs,
          });
        expect(writeAsA.status).toBe(200);
        expect(writeAsA.body.data.id).toBe(teacherA.teacher.id);
      }
    } finally {
      if (priorNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = priorNodeEnv;
    }
    expect((await prisma.teacherRegistry.findUniqueOrThrow({ where: { id: teacherB.teacher.id } })).displayName).toBe('初始姓名');
    expect((await prisma.teacherRegistry.findUniqueOrThrow({ where: { id: teacherA.teacher.id } })).displayName).toBe('仅更新A-production');
  });
});
