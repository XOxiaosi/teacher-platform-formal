import { createHash, randomBytes } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { PrismaClient, type Prisma } from '@prisma/client';
import { err, internalError, ok } from '@teacher-platform/contracts';
import { createAuthService, type AuthService } from '../../../src/features/auth/index.js';
import { createAuthRouter } from '../../../src/app/routes/auth.routes.js';
import { createSlidingWindowLimiter } from '../../../src/app/middleware/rate-limit.js';
import { createDatabaseTrustedClock } from '../../../src/shared/trusted-clock/database-trusted-clock.js';

// 独立覆盖公开注册的输入、权限、原子性与限流，不借用真实账号或持久数据库。
const prisma = new PrismaClient();
const clock = createDatabaseTrustedClock(prisma);
const auth = createAuthService({ prisma, clock });
const teacherIds: string[] = [];
const prefix = `self-register-${randomBytes(6).toString('hex')}`;

afterAll(async () => {
  const records = await prisma.teacherRegistry.findMany({ where: { email: { startsWith: prefix } }, select: { id: true } });
  const ids = [...teacherIds, ...records.map((teacher) => teacher.id)];
  await prisma.sessionStore.deleteMany({ where: { teacherId: { in: ids } } });
  await prisma.teacherRegistry.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

function email() {
  return `${prefix}-${randomBytes(4).toString('hex')}@example.com`;
}

function body(overrides: Record<string, unknown> = {}) {
  return { email: email(), displayName: '新注册老师', password: 'password123', ...overrides };
}

function buildApp(service = auth, max?: number) {
  const app = express();
  app.use(express.json());
  app.use('/api/v1', createAuthRouter(service, max === undefined ? {} : {
    registerLimiter: createSlidingWindowLimiter(),
    registerLimitConfig: { max, windowMs: 3600000 },
  }));
  return app;
}

function track(response: request.Response) {
  if (response.status === 201) teacherIds.push(response.body.data.teacher.id);
}

describe('自助注册服务与 HTTP 契约', () => {
  it('无需邀请建普通账号，规范化邮箱，立即取得 session、me 和后续登录', async () => {
    const input = body();
    const agent = request.agent(buildApp());
    const response = await agent.post('/api/v1/auth/register').send({
      ...input, email: `  ${input.email.toUpperCase()}  `, displayName: '  新老师  ',
    });
    track(response);
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ ok: true, data: { teacher: { email: input.email, displayName: '新老师', status: 'active' } } });
    expect(Object.keys(response.body.data).sort()).toEqual(['expiresAtTs', 'teacher']);
    expect(response.body.data.teacher).not.toHaveProperty('passwordHash');
    expect(response.body.data.teacher).not.toHaveProperty('databaseName');
    expect(response.body.data).not.toHaveProperty('token');
    const cookie = response.headers['set-cookie'][0] as string;
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    const token = /^sessionToken=([^;]+)/.exec(cookie)?.[1];
    expect(token).toBeTruthy();
    const teacher = await prisma.teacherRegistry.findUniqueOrThrow({ where: { email: input.email } });
    expect(teacher.passwordHash).toMatch(/^scrypt\$/);
    expect(teacher.passwordHash).not.toContain(input.password);
    expect(teacher).toMatchObject({ status: 'active', databaseName: 'teacher_platform', teachingSubject: null });
    const session = await prisma.sessionStore.findUniqueOrThrow({ where: { tokenHash: createHash('sha256').update(token!).digest('hex') } });
    expect(session.tokenHash).not.toBe(token);
    expect(session.teacherId).toBe(teacher.id);
    expect(session.expiresAtTs.getTime()).toBe(response.body.data.expiresAtTs);
    const me = await agent.get('/api/v1/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.data.id).toBe(teacher.id);
    expect((await agent.post('/api/v1/auth/logout')).status).toBe(200);
    expect((await agent.get('/api/v1/auth/me')).status).toBe(401);
    expect((await agent.post('/api/v1/auth/login').send({ email: input.email.toUpperCase(), password: input.password })).status).toBe(200);
    expect(await prisma.adminAccount.count({ where: { email: input.email } })).toBe(0);
    expect(await prisma.student.count({ where: { teacherId: teacher.id } })).toBe(0);
    expect(await prisma.captureTask.count({ where: { teacherId: teacher.id } })).toBe(0);
    expect(await prisma.providerConfig.count({ where: { teacherId: teacher.id } })).toBe(0);
    expect(await prisma.channelIdentity.count({ where: { teacherId: teacher.id } })).toBe(0);
  });

  it('生产注册 cookie 保留 Secure，公开数据不包含会话明文', async () => {
    const prior = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      const response = await request(buildApp()).post('/api/v1/auth/register').send(body());
      track(response);
      expect(response.status).toBe(201);
      expect(response.headers['set-cookie'][0]).toContain('; Secure');
      expect(response.body.data).not.toHaveProperty('token');
    } finally {
      if (prior === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prior;
    }
  });

  it.each([
    ['password', '1234567'], ['password', 'x'.repeat(129)], ['password', 12345678],
    ['displayName', '   '], ['displayName', '名'.repeat(81)], ['displayName', 12],
    ['email', 'invalid-email'], ['email', `${'a'.repeat(243)}@example.com`], ['email', 12],
  ])('拒绝无效 %s（%s），不建账号或会话', async (field, value) => {
    const beforeTeachers = await prisma.teacherRegistry.count();
    const beforeSessions = await prisma.sessionStore.count();
    const response = await request(buildApp()).post('/api/v1/auth/register').send(body({ [field]: value }));
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(await prisma.teacherRegistry.count()).toBe(beforeTeachers);
    expect(await prisma.sessionStore.count()).toBe(beforeSessions);
  });

  it.each(['teacherId', 'databaseName', 'status', 'role', 'permissions', 'activationCode', 'passwordHash', 'teachingSubject', 'token'])('拒绝额外字段 %s，不能操纵身份/权限', async (field) => {
    const input = body({ [field]: 'attacker-value' });
    const response = await request(buildApp()).post('/api/v1/auth/register').send(input);
    expect(response.status).toBe(400);
    expect(response.body.error.field).toBe('body');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(await prisma.teacherRegistry.findUnique({ where: { email: input.email as string } })).toBeNull();
    // 服务边界也不能绕过 HTTP 白名单。
    const direct = await auth.register(input as Parameters<AuthService['register']>[0]);
    expect(direct.ok).toBe(false);
    if (!direct.ok) expect(direct.error.code).toBe('VALIDATION_ERROR');
  });

  it.each([{}, [], { email: 'missing@example.com', password: 'password123' }])('拒绝非对象/缺少必填字段的请求体 %j', async (input) => {
    const response = await request(buildApp()).post('/api/v1/auth/register').send(input);
    expect(response.status).toBe(400);
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it.each([
    { password: '12345678', displayName: '单' },
    { password: 'x'.repeat(128), displayName: '😀'.repeat(80), email: `${'a'.repeat(242)}@example.com` },
  ])('接受密码、Unicode姓名、邮箱的边界长度', async (overrides) => {
    const input = body(overrides);
    const result = await auth.register(input);
    if (result.ok) teacherIds.push(result.value.teacher.id);
    expect(result.ok).toBe(true);
    expect((await auth.login({ email: input.email, password: input.password })).ok).toBe(true);
  });

  it('同一规范化邮箱并发只有一份身份与会话，重复请求不覆盖原密码、名称或停用状态', async () => {
    const input = body();
    const app = buildApp();
    const responses = await Promise.all([
      request(app).post('/api/v1/auth/register').send(input),
      request(app).post('/api/v1/auth/register').send({ ...input, email: input.email.toUpperCase(), displayName: '其他姓名', password: 'otherpassword' }),
    ]);
    responses.forEach(track);
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    const failed = responses.find((response) => response.status === 409)!;
    expect(failed.body.error).toMatchObject({ code: 'VERSION_CONFLICT', field: 'email' });
    expect(failed.headers['set-cookie']).toBeUndefined();
    const teacher = await prisma.teacherRegistry.findUniqueOrThrow({ where: { email: input.email } });
    expect(await prisma.sessionStore.count({ where: { teacherId: teacher.id } })).toBe(1);
    await prisma.teacherRegistry.update({ where: { id: teacher.id }, data: { status: 'disabled' } });
    const replay = await request(app).post('/api/v1/auth/register').send({ ...input, displayName: '覆盖名称', password: 'replacepassword' });
    expect(replay.status).toBe(409);
    const after = await prisma.teacherRegistry.findUniqueOrThrow({ where: { id: teacher.id } });
    expect(after).toMatchObject({ displayName: teacher.displayName, passwordHash: teacher.passwordHash, status: 'disabled' });
    expect(await prisma.sessionStore.count({ where: { teacherId: teacher.id } })).toBe(1);
  });

  it.each(['error', 'invalid-date'] as const)('TrustedClock %s 导致建号与会话一起回滚', async (failure) => {
    const input = body();
    const broken = createAuthService({ prisma, clock: { now: async () => failure === 'error' ? err(internalError('private clock detail')) : ok(new Date(Number.NaN)) } });
    const response = await request(buildApp(broken)).post('/api/v1/auth/register').send(input);
    expect(response.status).toBe(500);
    expect(response.body.error.message).toBe('注册失败，请稍后重试');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(await prisma.teacherRegistry.findUnique({ where: { email: input.email } })).toBeNull();
    expect((await auth.register(input)).ok).toBe(true);
  });

  it.each(['storage-failure', 'session-unique-failure'])('session %s 导致已有事务写入回滚且不误报邮箱重复', async (failure) => {
    const failingPrisma = {
      $transaction: <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) => prisma.$transaction((tx) => work(new Proxy(tx, {
        get(target, key) {
          if (key !== 'sessionStore') return Reflect.get(target, key);
          return { ...target.sessionStore, create: async () => {
            throw failure === 'storage-failure' ? new Error('private SQL detail') : { code: 'P2002', meta: { target: ['tokenHash'] } };
          } };
        },
      }))),
    } as unknown as PrismaClient;
    const input = body();
    const broken = createAuthService({ prisma: failingPrisma, clock });
    const response = await request(buildApp(broken)).post('/api/v1/auth/register').send(input);
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ ok: false, error: { code: 'INTERNAL_ERROR', message: '注册失败，请稍后重试' } });
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(await prisma.teacherRegistry.findUnique({ where: { email: input.email } })).toBeNull();
    expect((await auth.register(input)).ok).toBe(true);
  });

  it('会话 TTL 来自 TrustedClock，不使用请求字段或服务器本地时间', async () => {
    const now = new Date('2035-01-01T00:00:00.000Z');
    const service = createAuthService({ prisma, clock: { now: async () => ok(now) } });
    const registered = await service.register(body());
    if (registered.ok) teacherIds.push(registered.value.teacher.id);
    expect(registered.ok).toBe(true);
    if (!registered.ok) return;
    expect(registered.value.expiresAtTs).toBe(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  });

  it('成功、校验失败和重复冲突都消耗注册额度，429 不写库或 cookie，登录和邀请语义兼容', async () => {
    const app = buildApp(auth, 3);
    const input = body();
    const success = await request(app).post('/api/v1/auth/register').send(input);
    track(success);
    expect(success.status).toBe(201);
    expect((await request(app).post('/api/v1/auth/register').send(body({ password: 'short' }))).status).toBe(400);
    expect((await request(app).post('/api/v1/auth/register').send(input)).status).toBe(409);
    const blockedInput = body();
    const blocked = await request(app).post('/api/v1/auth/register').send(blockedInput);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toMatchObject({ code: 'RATE_LIMITED', field: 'rate' });
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(blocked.headers['set-cookie']).toBeUndefined();
    expect(await prisma.teacherRegistry.findUnique({ where: { email: blockedInput.email } })).toBeNull();
    expect((await request(app).post('/api/v1/auth/invitations/accept').send({ token: 'invalid-token', password: 'password123', displayName: '教师' })).status).toBe(429);
    expect((await request(app).post('/api/v1/auth/login').send({ email: input.email, password: input.password })).status).toBe(200);
  });
});
