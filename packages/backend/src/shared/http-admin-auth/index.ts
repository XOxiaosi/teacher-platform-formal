import type { NextFunction, Request, Response } from 'express';
import type { CommonError, Result } from '@teacher-platform/contracts';

export interface AdminRequest extends Request {
  admin?: { id?: string; email: string; role: string; bootstrapRequired?: boolean };
}

export interface AdminTokenAuthService {
  validateToken(token: string): Promise<Result<{
    id?: string;
    email: string;
    role?: string;
    bootstrapRequired?: boolean;
  }, CommonError>>;
}

export function parseAdminToken(cookieHeader: string | undefined): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    if (trimmed.slice(0, eq).trim() !== 'adminToken') continue;
    const value = trimmed.slice(eq + 1).trim();
    return value.length > 0 ? value : undefined;
  }
  return undefined;
}

function sendPermissionDenied(res: Response, message: string): void {
  res.status(403).json({ ok: false, error: { code: 'PERMISSION_DENIED', message } });
}

/** Validates a session but allows the one-time bootstrap actor on auth setup endpoints. */
export function createRequireAdminSession(adminAuth: AdminTokenAuthService) {
  return async function requireAdminSession(req: Request, res: Response, next: NextFunction): Promise<void> {
    const token = parseAdminToken(req.headers.cookie);
    if (token) {
      const result = await adminAuth.validateToken(token);
      if (result.ok) {
        (req as AdminRequest).admin = {
          ...(result.value.id ? { id: result.value.id } : {}),
          email: result.value.email,
          role: result.value.role ?? 'operations_admin',
          ...(result.value.bootstrapRequired !== undefined ? { bootstrapRequired: result.value.bootstrapRequired } : {}),
        };
        next();
        return;
      }
    }
    res.status(401).json({ ok: false, error: { code: 'PERMISSION_DENIED', message: '管理员未登录或会话已过期' } });
  };
}

/** Requires a configured administrator account; the temporary bootstrap actor cannot use product routes. */
export function createRequireAdmin(adminAuth: AdminTokenAuthService) {
  const requireSession = createRequireAdminSession(adminAuth);
  return async function requireAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
    await requireSession(req, res, () => {
      if ((req as AdminRequest).admin?.role === 'bootstrap') {
        sendPermissionDenied(res, '请先完成首位负责人引导');
        return;
      }
      next();
    });
  };
}

/** Apply a server-side role boundary to sensitive management routes. */
export function createRequireAdminRole(adminAuth: AdminTokenAuthService, allowedRoles: readonly string[]) {
  const requireAdmin = createRequireAdmin(adminAuth);
  return async function requireAdminRole(req: Request, res: Response, next: NextFunction): Promise<void> {
    await requireAdmin(req, res, () => {
      const role = (req as AdminRequest).admin?.role;
      if (!role || !allowedRoles.includes(role)) {
        sendPermissionDenied(res, '当前管理员没有执行此操作的权限');
        return;
      }
      next();
    });
  };
}
