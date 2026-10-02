import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAdminInvitation, listAdminIdentities, listAdminInvitations, revokeAdminInvitation, updateAdminIdentity } from '../api/adminIdentities';
import { AdminIdentitiesPage } from './AdminIdentitiesPage';

vi.mock('../api/adminIdentities', () => ({
  createAdminInvitation: vi.fn(), listAdminIdentities: vi.fn(), listAdminInvitations: vi.fn(),
  revokeAdminInvitation: vi.fn(), updateAdminIdentity: vi.fn(),
}));
vi.mock('../app/admin-auth-context', () => ({ useAdminAuth: () => ({ email: 'owner@example.test', logout: vi.fn() }) }));

const owner = {
  id: 'owner-1', email: 'owner@example.test', role: 'platform_owner' as const, status: 'active' as const,
  createdAtTs: '2026-10-01T00:00:00.000Z', updatedAtTs: '2026-10-02T00:00:00.000Z',
};
const operator = {
  id: 'operator-1', email: 'operator@example.test', role: 'operations_admin' as const, status: 'active' as const,
  createdAtTs: '2026-10-01T00:00:00.000Z', updatedAtTs: '2026-10-02T00:00:00.000Z',
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(listAdminIdentities).mockResolvedValue({ items: [owner, operator] });
  vi.mocked(listAdminInvitations).mockResolvedValue({ items: [] });
  vi.mocked(createAdminInvitation).mockResolvedValue({
    token: 'one-time-invitation-token',
    invitation: {
      id: 'invite-1', email: 'new@example.test', role: 'operations_admin', status: 'pending',
      createdByEmail: owner.email, expiresAtTs: '2026-10-03T00:00:00.000Z',
      acceptedAtTs: null, revokedAtTs: null, createdAtTs: '2026-10-02T00:00:00.000Z', updatedAtTs: '2026-10-02T00:00:00.000Z',
    },
  });
  vi.mocked(updateAdminIdentity).mockResolvedValue({ ...operator, role: 'platform_owner' });
  vi.mocked(revokeAdminInvitation).mockResolvedValue({
    id: 'invite-1', email: 'new@example.test', role: 'operations_admin', status: 'revoked',
    createdByEmail: owner.email, expiresAtTs: '2026-10-03T00:00:00.000Z',
    acceptedAtTs: null, revokedAtTs: '2026-10-02T00:00:00.000Z', createdAtTs: '2026-10-02T00:00:00.000Z', updatedAtTs: '2026-10-02T00:00:00.000Z',
  });
});

describe('管理员身份页面', () => {
  it('创建邀请前要求确认，并在创建后只显示一次性链接', async () => {
    render(<AdminIdentitiesPage />);
    await screen.findByText('owner@example.test');
    fireEvent.change(screen.getByLabelText('受邀邮箱'), { target: { value: 'new@example.test' } });
    const create = screen.getByRole('button', { name: '创建管理员邀请' });
    expect(create).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /我已核对受邀邮箱/ }));
    fireEvent.click(create);

    await waitFor(() => expect(createAdminInvitation).toHaveBeenCalledWith({
      email: 'new@example.test', role: 'operations_admin', expiresInHours: 24,
    }));
    const link = await screen.findByLabelText('一次性邀请链接');
    expect((link as HTMLInputElement).value).toContain('#invite=one-time-invitation-token');
  });

  it('身份更新需要行级确认并提交乐观锁版本', async () => {
    render(<AdminIdentitiesPage />);
    await screen.findByText('operator@example.test');
    fireEvent.change(screen.getByLabelText('operator@example.test 角色'), { target: { value: 'platform_owner' } });
    const row = screen.getByText('operator@example.test').closest('tr')!;
    const rowTools = within(row);
    const save = rowTools.getByRole('button', { name: '保存' });
    expect(save).toBeDisabled();
    fireEvent.click(rowTools.getByRole('checkbox', { name: '确认' }));
    fireEvent.click(save);

    await waitFor(() => expect(updateAdminIdentity).toHaveBeenCalledWith('operator-1', operator.updatedAtTs, { role: 'platform_owner' }));
    expect(await screen.findByRole('status')).toHaveTextContent('旧管理会话已失效');
  });
});
