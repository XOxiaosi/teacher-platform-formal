import { adminRequest } from './client';
import type { AdminRole } from './adminAuth';

export interface AdminIdentity {
  id: string;
  email: string;
  role: Exclude<AdminRole, 'bootstrap'> | null;
  status: 'active' | 'disabled' | string;
  createdAtTs: string;
  updatedAtTs: string;
}

export interface AdminInvitation {
  id: string;
  email: string;
  role: Exclude<AdminRole, 'bootstrap'>;
  status: 'pending' | 'accepted' | 'revoked' | string;
  createdByEmail: string;
  expiresAtTs: string;
  acceptedAtTs: string | null;
  revokedAtTs: string | null;
  createdAtTs: string;
  updatedAtTs: string;
}

export const listAdminIdentities = () => adminRequest<{ items: AdminIdentity[] }>('/admin/identities');
export const listAdminInvitations = () => adminRequest<{ items: AdminInvitation[] }>('/admin/identities/invitations');

export function createAdminInvitation(input: { email: string; role: Exclude<AdminRole, 'bootstrap'>; expiresInHours: number }) {
  return adminRequest<{ invitation: AdminInvitation; token: string }>('/admin/identities/invitations', {
    method: 'POST', body: { ...input, confirm: true },
  });
}

export function revokeAdminInvitation(id: string, expectedUpdatedAt: string) {
  return adminRequest<AdminInvitation>(`/admin/identities/invitations/${encodeURIComponent(id)}/revoke`, {
    method: 'POST', body: { confirm: true, expectedUpdatedAt },
  });
}

export function updateAdminIdentity(id: string, expectedUpdatedAt: string, changes: { role?: Exclude<AdminRole, 'bootstrap'>; status?: 'active' | 'disabled' }) {
  return adminRequest<AdminIdentity>(`/admin/identities/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: { confirm: true, expectedUpdatedAt, ...changes },
  });
}
