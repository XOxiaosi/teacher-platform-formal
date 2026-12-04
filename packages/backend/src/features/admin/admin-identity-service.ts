import { createHash, randomBytes } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import {
  err,
  internalError,
  notFound,
  ok,
  permissionDenied,
  validationError,
  versionConflict,
  type CommonError,
  type Result,
} from '@teacher-platform/contracts';
import { MIN_ADMIN_PASSWORD_LENGTH, hashAdminPassword, isAdminRole, isValidAdminEmail, normalizeAdminEmail, type AdminRole } from './admin-auth-service.js';

const TOKEN_BYTES = 32;
const DEFAULT_INVITE_HOURS = 24;
const MAX_INVITE_HOURS = 168;

export interface AdminIdentityItem {
  id: string;
  email: string;
  role: string | null;
  status: string;
  createdAtTs: Date;
  updatedAtTs: Date;
}

export interface AdminInvitationItem {
  id: string;
  email: string;
  role: string;
  status: string;
  createdByEmail: string;
  expiresAtTs: Date;
  acceptedAtTs: Date | null;
  revokedAtTs: Date | null;
  createdAtTs: Date;
}

export interface CreatedAdminInvitation {
  invitation: AdminInvitationItem;
  token: string;
}

function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

export function createAdminIdentityService(prisma: PrismaClient) {
  return {
    async listIdentities(): Promise<Result<{ items: AdminIdentityItem[] }, CommonError>> {
      try {
        const items = await prisma.adminAccount.findMany({
          orderBy: [{ createdAtTs: 'asc' }, { id: 'asc' }],
          select: { id: true, email: true, role: true, status: true, createdAtTs: true, updatedAtTs: true },
        });
        return ok({ items });
      } catch {
        return err(internalError('管理员身份暂不可用'));
      }
    },

    async listInvitations(): Promise<Result<{ items: AdminInvitationItem[] }, CommonError>> {
      try {
        const items = await prisma.adminInvitation.findMany({
          orderBy: [{ createdAtTs: 'desc' }, { id: 'desc' }],
          select: {
            id: true, email: true, role: true, status: true, createdByEmail: true,
            expiresAtTs: true, acceptedAtTs: true, revokedAtTs: true, createdAtTs: true,
          },
        });
        return ok({ items });
      } catch {
        return err(internalError('管理员邀请暂不可用'));
      }
    },

    async createInvitation(input: {
      email: string;
      role: AdminRole;
      expiresInHours?: number;
      actorEmail: string;
      ip?: string;
    }): Promise<Result<CreatedAdminInvitation, CommonError>> {
      const email = normalizeAdminEmail(input.email);
      const hours = input.expiresInHours ?? DEFAULT_INVITE_HOURS;
      if (!isValidAdminEmail(email)) return err(validationError('邮箱格式不正确', 'email'));
      if (!isAdminRole(input.role)) return err(validationError('管理员角色无效', 'role'));
      if (!Number.isSafeInteger(hours) || hours < 1 || hours > MAX_INVITE_HOURS) {
        return err(validationError(`邀请有效期须为 1-${MAX_INVITE_HOURS} 小时`, 'expiresInHours'));
      }
      const rawToken = randomBytes(TOKEN_BYTES).toString('base64url');
      const digest = tokenHash(rawToken);
      try {
        const invitation = await prisma.$transaction(async tx => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`admin-invitation:${email}`}))`;
          const account = await tx.adminAccount.findUnique({ where: { email }, select: { id: true } });
          const pending = await tx.adminInvitation.findFirst({ where: { email, status: 'pending' }, select: { id: true } });
          if (account || pending) throw new Error('ADMIN_INVITATION_EXISTS');
          const clock = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
          const expiresAtTs = new Date(clock[0]!.now.getTime() + hours * 60 * 60 * 1000);
          const created = await tx.adminInvitation.create({ data: {
            email,
            tokenHash: digest,
            role: input.role,
            status: 'pending',
            createdByEmail: input.actorEmail,
            expiresAtTs,
            createdAtTs: clock[0]!.now,
            updatedAtTs: clock[0]!.now,
          }, select: {
            id: true, email: true, role: true, status: true, createdByEmail: true,
            expiresAtTs: true, acceptedAtTs: true, revokedAtTs: true, createdAtTs: true,
          } });
          await tx.adminAuditLog.create({ data: {
            actorEmail: input.actorEmail,
            action: 'admin.invitation.create',
            objectType: 'admin-invitation',
            objectId: created.id,
            detail: { email, role: input.role, expiresAtTs: expiresAtTs.toISOString() },
            ip: input.ip ?? null,
            createdAtTs: clock[0]!.now,
          } });
          return created;
        });
        return ok({ invitation, token: rawToken });
      } catch (error) {
        if (error instanceof Error && error.message === 'ADMIN_INVITATION_EXISTS') {
          return err({ ...versionConflict(), message: '该邮箱已有管理员账号或待处理邀请' });
        }
        return err(internalError('管理员邀请未保存'));
      }
    },

    async acceptInvitation(input: { token: string; password: string; ip?: string }): Promise<Result<AdminIdentityItem, CommonError>> {
      if (typeof input.token !== 'string' || input.token.length < 30 || input.token.length > 128) {
        return err(permissionDenied('管理员邀请无效或已过期'));
      }
      if (typeof input.password !== 'string' || input.password.length < MIN_ADMIN_PASSWORD_LENGTH) {
        return err(validationError(`密码至少 ${MIN_ADMIN_PASSWORD_LENGTH} 位`, 'password'));
      }
      try {
        const accepted = await prisma.$transaction(async tx => {
          const digest = tokenHash(input.token);
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`admin-invitation-token:${digest}`}))`;
          const invitation = await tx.adminInvitation.findUnique({ where: { tokenHash: digest } });
          if (!invitation || invitation.status !== 'pending') throw new Error('ADMIN_INVITATION_INVALID');
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`admin-invitation:${invitation.email}`}))`;
          const currentInvitation = await tx.adminInvitation.findUnique({ where: { id: invitation.id } });
          if (!currentInvitation || currentInvitation.status !== 'pending') throw new Error('ADMIN_INVITATION_INVALID');
          const clock = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
          if (currentInvitation.expiresAtTs.getTime() <= clock[0]!.now.getTime()) throw new Error('ADMIN_INVITATION_INVALID');
          if (!isAdminRole(currentInvitation.role)) throw new Error('ADMIN_INVITATION_INVALID');
          const created = await tx.adminAccount.create({ data: {
            email: currentInvitation.email,
            passwordHash: hashAdminPassword(input.password),
            role: currentInvitation.role,
            status: 'active',
            tokenVersion: 0,
            createdAtTs: clock[0]!.now,
            updatedAtTs: clock[0]!.now,
          }, select: { id: true, email: true, role: true, status: true, createdAtTs: true, updatedAtTs: true } });
          await tx.adminInvitation.update({ where: { id: currentInvitation.id }, data: { status: 'accepted', acceptedAtTs: clock[0]!.now, updatedAtTs: clock[0]!.now } });
          await tx.adminAuditLog.create({ data: {
            actorEmail: created.email,
            action: 'admin.invitation.accept',
            objectType: 'admin-account',
            objectId: created.id,
            detail: { role: created.role, invitedBy: currentInvitation.createdByEmail },
            ip: input.ip ?? null,
            createdAtTs: clock[0]!.now,
          } });
          return created;
        });
        return ok(accepted);
      } catch (error) {
        if (error instanceof Error && error.message === 'ADMIN_INVITATION_INVALID') {
          return err(permissionDenied('管理员邀请无效或已过期'));
        }
        if (isUniqueViolation(error)) return err({ ...versionConflict(), message: '该邮箱已经存在管理员账号' });
        return err(internalError('管理员账号创建未完成'));
      }
    },

    async revokeInvitation(input: { id: string; expectedUpdatedAt: string; actorEmail: string; ip?: string }): Promise<Result<AdminInvitationItem, CommonError>> {
      const expectedAt = new Date(input.expectedUpdatedAt);
      if (Number.isNaN(expectedAt.getTime())) return err(validationError('邀请版本无效', 'expectedUpdatedAt'));
      try {
        const updated = await prisma.$transaction(async tx => {
          const initial = await tx.adminInvitation.findUnique({ where: { id: input.id } });
          if (!initial) throw new Error('ADMIN_INVITATION_NOT_FOUND');
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`admin-invitation:${initial.email}`}))`;
          const row = await tx.adminInvitation.findUnique({ where: { id: input.id } });
          if (!row) throw new Error('ADMIN_INVITATION_NOT_FOUND');
          if (row.updatedAtTs.getTime() !== expectedAt.getTime() || row.status !== 'pending') throw new Error('ADMIN_INVITATION_CHANGED');
          const clock = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
          const result = await tx.adminInvitation.updateMany({
            where: { id: row.id, status: 'pending', updatedAtTs: row.updatedAtTs },
            data: { status: 'revoked', revokedAtTs: clock[0]!.now, updatedAtTs: clock[0]!.now },
          });
          if (result.count !== 1) throw new Error('ADMIN_INVITATION_CHANGED');
          await tx.adminAuditLog.create({ data: {
            actorEmail: input.actorEmail, action: 'admin.invitation.revoke', objectType: 'admin-invitation', objectId: row.id,
            detail: { email: row.email, role: row.role }, ip: input.ip ?? null, createdAtTs: clock[0]!.now,
          } });
          return tx.adminInvitation.findUniqueOrThrow({ where: { id: row.id }, select: {
            id: true, email: true, role: true, status: true, createdByEmail: true,
            expiresAtTs: true, acceptedAtTs: true, revokedAtTs: true, createdAtTs: true,
          } });
        });
        return ok(updated);
      } catch (error) {
        if (error instanceof Error && error.message === 'ADMIN_INVITATION_NOT_FOUND') return err(notFound('管理员邀请不存在'));
        if (error instanceof Error && error.message === 'ADMIN_INVITATION_CHANGED') return err({ ...versionConflict(), message: '管理员邀请已变化，请刷新后重试' });
        return err(internalError('管理员邀请未撤销'));
      }
    },

    async updateIdentity(input: {
      id: string;
      expectedUpdatedAt: string;
      role?: AdminRole;
      status?: 'active' | 'disabled';
      actorEmail: string;
      ip?: string;
    }): Promise<Result<AdminIdentityItem, CommonError>> {
      const expectedAt = new Date(input.expectedUpdatedAt);
      if (Number.isNaN(expectedAt.getTime()) || (!input.role && !input.status)) {
        return err(validationError('请提供有效版本及角色或状态变更', 'body'));
      }
      if (input.role !== undefined && !isAdminRole(input.role)) return err(validationError('管理员角色无效', 'role'));
      if (input.status !== undefined && input.status !== 'active' && input.status !== 'disabled') return err(validationError('账号状态无效', 'status'));

      try {
        const updated = await prisma.$transaction(async tx => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('admin-identity-owner-count'))`;
          const row = await tx.adminAccount.findUnique({ where: { id: input.id } });
          if (!row) throw new Error('ADMIN_IDENTITY_NOT_FOUND');
          if (row.updatedAtTs.getTime() !== expectedAt.getTime()) throw new Error('ADMIN_IDENTITY_CHANGED');
          const role = input.role ?? row.role;
          const status = input.status ?? row.status;
          const removesActiveOwner = row.role === 'platform_owner' && row.status === 'active'
            && (role !== 'platform_owner' || status !== 'active');
          if (removesActiveOwner && await tx.adminAccount.count({ where: { role: 'platform_owner', status: 'active' } }) <= 1) {
            throw new Error('ADMIN_LAST_OWNER');
          }
          const clock = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
          const result = await tx.adminAccount.updateMany({
            where: { id: row.id, updatedAtTs: row.updatedAtTs },
            data: {
              ...(input.role !== undefined ? { role: input.role } : {}),
              ...(input.status !== undefined ? { status: input.status } : {}),
              tokenVersion: { increment: 1 },
              updatedAtTs: clock[0]!.now,
            },
          });
          if (result.count !== 1) throw new Error('ADMIN_IDENTITY_CHANGED');
          const changes = {
            ...(input.role !== undefined ? { role: { before: row.role, after: input.role } } : {}),
            ...(input.status !== undefined ? { status: { before: row.status, after: input.status } } : {}),
          };
          await tx.adminAuditLog.create({ data: {
            actorEmail: input.actorEmail,
            action: 'admin.identity.update',
            objectType: 'admin-account',
            objectId: row.id,
            detail: { email: row.email, changes, tokenVersionIncremented: true },
            ip: input.ip ?? null,
            createdAtTs: clock[0]!.now,
          } });
          return tx.adminAccount.findUniqueOrThrow({ where: { id: row.id }, select: {
            id: true, email: true, role: true, status: true, createdAtTs: true, updatedAtTs: true,
          } });
        });
        return ok(updated);
      } catch (error) {
        if (error instanceof Error && error.message === 'ADMIN_IDENTITY_NOT_FOUND') return err(notFound('管理员账号不存在'));
        if (error instanceof Error && error.message === 'ADMIN_IDENTITY_CHANGED') return err({ ...versionConflict(), message: '管理员账号已变化，请刷新后重试' });
        if (error instanceof Error && error.message === 'ADMIN_LAST_OWNER') return err(validationError('必须保留至少一名启用的负责人', 'role'));
        return err(internalError('管理员身份变更未保存'));
      }
    },
  };
}

export type AdminIdentityService = ReturnType<typeof createAdminIdentityService>;
