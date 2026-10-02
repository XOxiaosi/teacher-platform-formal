import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { acceptAdminInvitation } from '../api/adminAuth';
import { AdminBootstrapPage } from './AdminBootstrapPage';
import { AdminAcceptInvitationPage } from './AdminAcceptInvitationPage';

const authState = vi.hoisted(() => ({
  email: 'bootstrap@example.test',
  error: null as string | null,
  bootstrapOwner: vi.fn(),
  logout: vi.fn(),
}));

vi.mock('../app/admin-auth-context', () => ({ useAdminAuth: () => authState }));
vi.mock('../api/adminAuth', () => ({ acceptAdminInvitation: vi.fn() }));

beforeEach(() => {
  vi.resetAllMocks();
  authState.email = 'bootstrap@example.test';
  authState.error = null;
  authState.bootstrapOwner.mockResolvedValue(undefined);
  vi.mocked(acceptAdminInvitation).mockResolvedValue({ id: 'admin-1', email: 'invitee@example.test', role: 'operations_admin' });
});

describe('管理员首次设置与邀请接受', () => {
  it('显式确认后创建首位负责人', async () => {
    render(<AdminBootstrapPage />);
    fireEvent.change(screen.getByLabelText('负责人邮箱'), { target: { value: 'owner@example.test' } });
    fireEvent.change(screen.getByLabelText('设置密码（至少 12 位）'), { target: { value: 'owner-password-123' } });
    fireEvent.change(screen.getByLabelText('再次输入密码'), { target: { value: 'owner-password-123' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /我确认创建此邮箱/ }));
    fireEvent.click(screen.getByRole('button', { name: '创建负责人' }));

    await waitFor(() => expect(authState.bootstrapOwner).toHaveBeenCalledWith('owner@example.test', 'owner-password-123'));
    expect(await screen.findByRole('status')).toHaveTextContent('负责人已创建并登录');
  });

  it('接受邀请时要求明确确认与重复密码', async () => {
    render(<AdminAcceptInvitationPage token="single-use-token" onGoToLogin={() => undefined} />);
    fireEvent.change(screen.getByLabelText('设置密码'), { target: { value: 'invite-password-123' } });
    fireEvent.change(screen.getByLabelText('再次输入密码'), { target: { value: 'invite-password-123' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /我确认接受此管理员邀请/ }));
    fireEvent.click(screen.getByRole('button', { name: '接受邀请并设置密码' }));

    await waitFor(() => expect(acceptAdminInvitation).toHaveBeenCalledWith('single-use-token', 'invite-password-123'));
    expect(await screen.findByRole('status')).toHaveTextContent('邀请已接受');
  });
});
