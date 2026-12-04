import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { err, internalError, ok, permissionDenied, validationError, type CommonError, type Result } from '@teacher-platform/contracts';

const DEFAULT_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const SCRYPT_KEYLEN = 64;
const SCRYPT_SALT_BYTES = 16;
export const MIN_ADMIN_PASSWORD_LENGTH = 9;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const ADMIN_ROLES = ['platform_owner', 'operations_admin'] as const;
export type AdminRole = typeof ADMIN_ROLES[number];
export type AdminActorRole = AdminRole | 'bootstrap';

export interface AdminIdentityClaims {
  id?: string;
  email: string;
  role: AdminActorRole;
  bootstrapRequired: boolean;
}

export interface AdminAuthServiceOptions {
  /** Legacy bootstrap credential; it never becomes a persisted administrator automatically. */
  email?: string;
  passwordHash?: string;
  /** Production service uses shared PostgreSQL for administrator identity and role checks. */
  prisma?: PrismaClient;
  sessionTtlMs?: number;
}

export interface AdminSessionData extends AdminIdentityClaims {
  token: string;
}

interface AdminSessionEntry {
  email: string;
  adminId?: string;
  tokenVersion: number;
  bootstrap: boolean;
  expiresAt: number;
}

export interface AdminAuthService {
  login(input: { email: string; password: string }): Promise<Result<AdminSessionData, CommonError>>;
  logout(token: string): Promise<Result<{ ok: true }, CommonError>>;
  validateToken(token: string): Promise<Result<AdminIdentityClaims, CommonError>>;
  getMe(email: string): Promise<Result<AdminIdentityClaims, CommonError>>;
  bootstrapOwner(input: { bootstrapToken: string; email: string; password: string; ip?: string }): Promise<Result<AdminSessionData, CommonError>>;
}

export function normalizeAdminEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidAdminEmail(email: string): boolean {
  return EMAIL_PATTERN.test(email);
}

export function isAdminRole(role: string | null | undefined): role is AdminRole {
  return role === 'platform_owner' || role === 'operations_admin';
}

export function hashAdminPassword(password: string): string {
  const salt = randomBytes(SCRYPT_SALT_BYTES);
  const derived = scryptSync(password, salt, SCRYPT_KEYLEN);
  return `scrypt$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

function verifyPassword(password: string, stored: string): boolean {
  try {
    const parts = stored.split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
    const salt = Buffer.from(parts[1]!, 'base64url');
    const expected = Buffer.from(parts[2]!, 'base64url');
    if (salt.length !== SCRYPT_SALT_BYTES || expected.length !== SCRYPT_KEYLEN) return false;
    const derived = scryptSync(password, salt, SCRYPT_KEYLEN);
    return timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

const DUMMY_PASSWORD_HASH = hashAdminPassword('timing-equalization-dummy-password');

export function createAdminAuthService(options: AdminAuthServiceOptions): AdminAuthService {
  const adminEmail = options.email ? normalizeAdminEmail(options.email) : undefined;
  if (adminEmail && !isValidAdminEmail(adminEmail)) throw new Error('ADMIN_EMAIL 格式不合法');
  if (Boolean(adminEmail) !== Boolean(options.passwordHash)) {
    throw new Error('ADMIN_EMAIL 与 ADMIN_PASSWORD_HASH 必须同时配置');
  }
  if (options.passwordHash && !options.passwordHash.startsWith('scrypt$')) {
    throw new Error('ADMIN_PASSWORD_HASH 缺失或格式不合法（期望 scrypt$salt$derived）');
  }
  if (!options.prisma && (!adminEmail || !options.passwordHash)) {
    throw new Error('未配置数据库时必须提供 ADMIN_EMAIL 与 ADMIN_PASSWORD_HASH');
  }

  const sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
  const sessions = new Map<string, AdminSessionEntry>();

  function pruneExpired(): void {
    const now = performance.now();
    for (const [key, entry] of sessions) if (entry.expiresAt <= now) sessions.delete(key);
  }

  function issueSession(input: {
    email: string;
    role: AdminActorRole;
    id?: string;
    tokenVersion?: number;
    bootstrap?: boolean;
  }): AdminSessionData {
    const token = randomBytes(32).toString('base64url');
    const entry: AdminSessionEntry = {
      email: input.email,
      ...(input.id ? { adminId: input.id } : {}),
      tokenVersion: input.tokenVersion ?? 0,
      bootstrap: input.bootstrap ?? false,
      expiresAt: performance.now() + sessionTtlMs,
    };
    sessions.set(hashToken(token), entry);
    return {
      token,
      ...(input.id ? { id: input.id } : {}),
      email: input.email,
      role: input.role,
      bootstrapRequired: input.bootstrap ?? false,
    };
  }

  async function activeOwnerCount(): Promise<number> {
    if (!options.prisma) return 0;
    return options.prisma.adminAccount.count({ where: { role: 'platform_owner', status: 'active' } });
  }

  return {
    async login(input) {
      pruneExpired();
      const email = normalizeAdminEmail(input.email);
      if (!isValidAdminEmail(email)) return err(validationError('邮箱格式不正确', 'email'));

      if (!options.prisma) {
        const matched = email === adminEmail && verifyPassword(input.password, options.passwordHash!);
        if (!matched) return err(permissionDenied('邮箱或密码错误'));
        return ok(issueSession({ email: adminEmail!, role: 'platform_owner' }));
      }

      try {
        const [activeOwners, account] = await Promise.all([
          activeOwnerCount(),
          options.prisma.adminAccount.findUnique({ where: { email } }),
        ]);
        if (activeOwners === 0 && adminEmail && email === adminEmail) {
          if (!verifyPassword(input.password, options.passwordHash!)) return err(permissionDenied('邮箱或密码错误'));
          return ok(issueSession({ email, role: 'bootstrap', bootstrap: true }));
        }
        const passwordOk = account
          ? verifyPassword(input.password, account.passwordHash)
          : verifyPassword(input.password, DUMMY_PASSWORD_HASH);
        if (!account || !passwordOk || account.status !== 'active' || !isAdminRole(account.role)) {
          return err(permissionDenied('邮箱或密码错误'));
        }
        return ok(issueSession({ email: account.email, id: account.id, role: account.role, tokenVersion: account.tokenVersion }));
      } catch {
        return err(internalError('管理员认证暂不可用'));
      }
    },

    async logout(token) {
      sessions.delete(hashToken(token));
      return ok({ ok: true as const });
    },

    async validateToken(token) {
      const tokenKey = hashToken(token);
      const entry = sessions.get(tokenKey);
      if (!entry) return err(permissionDenied('管理员会话无效或已过期'));
      if (entry.expiresAt <= performance.now()) {
        sessions.delete(tokenKey);
        return err(permissionDenied('管理员会话已过期'));
      }
      if (entry.bootstrap) {
        try {
          if (await activeOwnerCount() !== 0) {
            sessions.delete(tokenKey);
            return err(permissionDenied('管理员引导会话已失效'));
          }
          return ok({ email: entry.email, role: 'bootstrap', bootstrapRequired: true });
        } catch {
          return err(permissionDenied('管理员会话暂不可用'));
        }
      }
      if (!options.prisma) {
        return ok({ email: entry.email, role: 'platform_owner', bootstrapRequired: false });
      }
      try {
        const account = await options.prisma.adminAccount.findUnique({ where: { id: entry.adminId } });
        if (!account || account.status !== 'active' || !isAdminRole(account.role)
          || account.tokenVersion !== entry.tokenVersion) {
          sessions.delete(tokenKey);
          return err(permissionDenied('管理员会话无效或已过期'));
        }
        return ok({ id: account.id, email: account.email, role: account.role, bootstrapRequired: false });
      } catch {
        return err(permissionDenied('管理员会话暂不可用'));
      }
    },

    async getMe(email) {
      const normalized = normalizeAdminEmail(email);
      if (!options.prisma) {
        return normalized === adminEmail
          ? ok({ email: normalized, role: 'platform_owner', bootstrapRequired: false })
          : err(permissionDenied('管理员不存在'));
      }
      try {
        if (await activeOwnerCount() === 0 && adminEmail && normalized === adminEmail) {
          return ok({ email: normalized, role: 'bootstrap', bootstrapRequired: true });
        }
        const account = await options.prisma.adminAccount.findUnique({ where: { email: normalized } });
        if (!account || account.status !== 'active' || !isAdminRole(account.role)) return err(permissionDenied('管理员不存在'));
        return ok({ id: account.id, email: account.email, role: account.role, bootstrapRequired: false });
      } catch {
        return err(internalError('管理员身份暂不可用'));
      }
    },

    async bootstrapOwner(input) {
      const normalizedEmail = normalizeAdminEmail(input.email);
      if (!isValidAdminEmail(normalizedEmail)) return err(validationError('邮箱格式不正确', 'email'));
      if (input.password.length < MIN_ADMIN_PASSWORD_LENGTH) {
        return err(validationError(`首位负责人密码至少 ${MIN_ADMIN_PASSWORD_LENGTH} 位`, 'password'));
      }
      if (!options.prisma || !adminEmail || !options.passwordHash) return err(permissionDenied('当前未开放负责人引导'));
      const bootstrapHash = hashToken(input.bootstrapToken);
      const entry = sessions.get(bootstrapHash);
      if (!entry?.bootstrap || entry.expiresAt <= performance.now() || entry.email !== adminEmail) {
        return err(permissionDenied('管理员引导会话已失效'));
      }

      try {
        const account = await options.prisma.$transaction(async tx => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('admin-first-owner-bootstrap'))`;
          if (await tx.adminAccount.count({ where: { role: 'platform_owner', status: 'active' } }) !== 0) {
            throw new Error('BOOTSTRAP_ALREADY_USED');
          }
          const existing = await tx.adminAccount.findUnique({ where: { email: normalizedEmail } });
          if (existing && (existing.role !== null || existing.status !== 'active')) throw new Error('BOOTSTRAP_EMAIL_ASSIGNED');
          const created = existing
            ? await tx.adminAccount.update({ where: { id: existing.id }, data: {
                passwordHash: hashAdminPassword(input.password),
                role: 'platform_owner',
                tokenVersion: { increment: 1 },
              } })
            : await tx.adminAccount.create({ data: {
                email: normalizedEmail,
                passwordHash: hashAdminPassword(input.password),
                status: 'active',
                role: 'platform_owner',
                tokenVersion: 0,
              } });
          await tx.adminAuditLog.create({ data: {
            actorEmail: entry.email,
            action: 'admin.bootstrap-owner',
            objectType: 'admin-account',
            objectId: created.id,
            detail: { email: created.email, role: 'platform_owner', adoptedUnassignedAccount: existing !== null },
            ip: input.ip ?? null,
          } });
          return created;
        });
        sessions.delete(bootstrapHash);
        return ok(issueSession({ email: account.email, id: account.id, role: 'platform_owner', tokenVersion: account.tokenVersion }));
      } catch (error) {
        if (error instanceof Error && error.message === 'BOOTSTRAP_ALREADY_USED') {
          sessions.delete(bootstrapHash);
          return err(permissionDenied('负责人已完成首次引导'));
        }
        if (error instanceof Error && error.message === 'BOOTSTRAP_EMAIL_ASSIGNED') {
          return err(validationError('该邮箱已分配给其他管理员，请选择未分配邮箱', 'email'));
        }
        return err(internalError('负责人引导未保存'));
      }
    },
  };
}

/** Database-backed administrator identities work without env credentials after initial bootstrap. */
export function createAdminAuthServiceFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  prisma?: PrismaClient,
): AdminAuthService {
  const email = env.ADMIN_EMAIL?.trim();
  const passwordHash = env.ADMIN_PASSWORD_HASH;
  if (Boolean(email) !== Boolean(passwordHash)) {
    throw new Error('ADMIN_EMAIL 与 ADMIN_PASSWORD_HASH 必须同时配置');
  }
  if (!prisma && (!email || !passwordHash)) {
    throw new Error('ADMIN_EMAIL and ADMIN_PASSWORD_HASH are required when no database is supplied');
  }
  return createAdminAuthService({
    ...(email ? { email } : {}),
    ...(passwordHash ? { passwordHash } : {}),
    ...(prisma ? { prisma } : {}),
  });
}
