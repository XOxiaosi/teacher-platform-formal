import { ApiError, adminRequest } from './client';

/**
 * 管理员认证 API：
 * - POST /api/v1/admin/auth/login    {email,password} → 200 Set-Cookie adminToken
 * - POST /api/v1/admin/auth/logout   清 cookie，幂等
 * - GET  /api/v1/admin/auth/me       → 200 {email, role, bootstrapRequired} | 401
 * adminToken cookie 由后端 Set-Cookie（HttpOnly），前端不存明文。
 */

export type AdminRole = 'platform_owner' | 'operations_admin' | 'bootstrap';

export interface AdminMeData {
  id?: string;
  email: string;
  role: AdminRole;
  bootstrapRequired: boolean;
}

export interface AdminLoginCredentials {
  email: string;
  password: string;
}

/** POST /api/v1/admin/auth/login → Set-Cookie adminToken。 */
export function login(credentials: AdminLoginCredentials): Promise<void> {
  return adminRequest<void>('/admin/auth/login', { method: 'POST', body: credentials });
}

/** POST /api/v1/admin/auth/logout → 清 cookie（幂等）。 */
export function logout(): Promise<void> {
  return adminRequest<void>('/admin/auth/logout', { method: 'POST' });
}

export function bootstrapOwner(email: string, password: string): Promise<{ id: string; email: string; role: 'platform_owner' }> {
  return adminRequest('/admin/auth/bootstrap-owner', { method: 'POST', body: { confirm: true, email, password } });
}

export function acceptAdminInvitation(token: string, password: string): Promise<{ id: string; email: string; role: AdminRole }> {
  return adminRequest('/admin/auth/accept-invitation', { method: 'POST', body: { confirm: true, token, password } });
}

/** GET /api/v1/admin/auth/me → 200 {email} | 401 → null（干净未登录）。 */
export async function me(): Promise<AdminMeData | null> {
  try {
    return await adminRequest<AdminMeData>('/admin/auth/me');
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      return null;
    }
    throw error;
  }
}
