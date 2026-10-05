/**
 * 测试专用邀请构造器。
 *
 * 只位于 tests/ 下，直接写入合成邀请的 tokenHash；
 * 让跨域测试继续验证邀请接受链路，不借用真实邀请或账号。
 */
import { createHash, randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { Express } from 'express';
import request from 'supertest';

export interface SeedInvitationInput {
  email: string;
  expiresAtTs?: Date;
  status?: 'pending' | 'accepted' | 'revoked';
}

export async function seedInvitation(
  prisma: Pick<PrismaClient, 'teacherInvitation'>,
  input: SeedInvitationInput,
): Promise<{ id: string; token: string; email: string }> {
  const token = randomBytes(32).toString('base64url');
  const invitation = await prisma.teacherInvitation.create({
    data: {
      email: input.email.trim().toLowerCase(),
      tokenHash: createHash('sha256').update(token).digest('hex'),
      status: input.status ?? 'pending',
      // 使用远期固定时刻，测试不依赖运行机器的当前时间。
      expiresAtTs: input.expiresAtTs ?? new Date('2099-01-01T00:00:00.000Z'),
    },
    select: { id: true, email: true },
  });
  return { ...invitation, token };
}

export async function acceptInvitation(
  app: Express,
  prisma: Pick<PrismaClient, 'teacherInvitation'>,
  input: { email: string; password?: string; displayName?: string },
  agent?: request.SuperAgentTest,
) {
  const invitation = await seedInvitation(prisma, { email: input.email });
  const response = await (agent ?? request(app))
    .post('/api/v1/auth/invitations/accept')
    .send({ token: invitation.token, password: input.password ?? 'password123', displayName: input.displayName ?? '测试老师' });
  return { invitation, response };
}
