import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as privacy from '../api/privacy';
import { AccountDeactivation } from './AccountDeactivation';
import { DeactivationResultPage } from '../app/DeactivationResultPage';

vi.mock('../api/privacy');
const pending: privacy.PrivacyDeactivationRequest = { requestId: 'synthetic-request', status: 'pending',
  requestedAt: '2026-10-27T00:00:00.000Z', updatedAt: '2026-10-27T00:00:00.000Z', maintenanceRequired: true,
  receiptExpiresAt: '2026-11-03T00:00:00.000Z' };
beforeEach(() => { vi.resetAllMocks(); vi.mocked(privacy.deactivationStatus).mockResolvedValue(null); });
function fill() {
  fireEvent.change(screen.getByLabelText('账号邮箱'), { target: { value: 'synthetic@example.com' } });
  fireEvent.change(screen.getByLabelText('当前密码'), { target: { value: 'synthetic-password' } });
  fireEvent.change(screen.getByLabelText('再次输入邮箱确认'), { target: { value: 'synthetic@example.com' } });
}
describe('account deactivation states', () => {
  it('submits existing confirmation fields, clears secrets, and labels pending without claiming deletion', async () => {
    vi.mocked(privacy.deactivate).mockResolvedValue({ ...pending, receiptCredential: 'opaque-synthetic' });
    render(<AccountDeactivation ownerKey="A" />);
    await screen.findByLabelText('账号邮箱'); fill();
    fireEvent.click(screen.getByRole('button', { name: '提交注销请求' }));
    expect(await screen.findByText('注销请求已受理，等待维护处理；账号与数据尚未删除。')).toBeInTheDocument();
    expect(privacy.deactivate).toHaveBeenCalledWith({ email: 'synthetic@example.com', password: 'synthetic-password', confirm: 'synthetic@example.com' });
    expect(screen.queryByLabelText('当前密码')).not.toBeInTheDocument();
    expect(screen.getByLabelText('只读查询凭据')).toHaveValue('opaque-synthetic');
    expect(screen.queryByText(/注销已完成/)).not.toBeInTheDocument();
  });
  it.each(['failed', 'unknown', 'processing', 'completed'] as const)('restores %s after remount, only reads original request', async status => {
    vi.mocked(privacy.deactivationStatus).mockResolvedValue({ ...pending, status });
    render(<AccountDeactivation ownerKey="A" />);
    await screen.findByText(/请求编号：synthetic-request/);
    expect(screen.queryByRole('button', { name: '提交注销请求' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查询原请求状态' }));
    await waitFor(() => expect(privacy.deactivationStatus).toHaveBeenCalledTimes(2));
    expect(privacy.deactivate).not.toHaveBeenCalled();
  });
  it('unknown POST result cannot be blindly submitted again and is recovered by owner lookup', async () => {
    vi.mocked(privacy.deactivate).mockRejectedValue(new Error('connection interrupted'));
    render(<AccountDeactivation ownerKey="A" />); await screen.findByLabelText('账号邮箱'); fill();
    fireEvent.click(screen.getByRole('button', { name: '提交注销请求' }));
    await screen.findByText('受理结果尚未确认。请查询原请求状态，避免重复操作。');
    expect(screen.queryByLabelText('当前密码')).not.toBeInTheDocument();
    vi.mocked(privacy.deactivationStatus).mockResolvedValue(pending);
    fireEvent.click(screen.getByRole('button', { name: '查询原请求状态' }));
    await screen.findByText(/请求编号：synthetic-request/);
    expect(privacy.deactivate).toHaveBeenCalledTimes(1);
    vi.mocked(privacy.deactivate).mockResolvedValue({ ...pending, receiptCredential: 'original-credential' });
    fireEvent.click(screen.getByRole('button', { name: '恢复/更新只读查询凭据' }));
    fill(); fireEvent.click(screen.getByRole('button', { name: '确认恢复/更新只读查询凭据' }));
    expect(await screen.findByLabelText('只读查询凭据')).toHaveValue('original-credential');
    expect(privacy.deactivate).toHaveBeenCalledTimes(2);
    expect(screen.getByText('注销请求已受理，等待维护处理；账号与数据尚未删除。')).toBeInTheDocument();
    expect(screen.queryByLabelText('当前密码')).not.toBeInTheDocument();
  });
  it.each(['pending', 'failed', 'unknown'] as const)('after refresh, explicitly revalidates all three fields to restore/update %s request credential', async status => {
    const stored = { ...pending, status, receiptExpiresAt: '2020-01-01T00:00:00.000Z' };
    const rotated = { ...stored, receiptExpiresAt: '2099-01-01T00:00:00.000Z', receiptCredential: 'renewed-credential' };
    vi.mocked(privacy.deactivationStatus).mockResolvedValue(stored);
    vi.mocked(privacy.deactivate).mockResolvedValue(rotated);
    render(<AccountDeactivation ownerKey="A" />);
    await screen.findByText(/请求编号：synthetic-request/);
    expect(privacy.deactivate).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('当前密码')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '恢复/更新只读查询凭据' }));
    fill(); fireEvent.click(screen.getByRole('button', { name: '确认恢复/更新只读查询凭据' }));
    expect(await screen.findByLabelText('只读查询凭据')).toHaveValue('renewed-credential');
    expect(privacy.deactivate).toHaveBeenCalledWith({ email: 'synthetic@example.com', password: 'synthetic-password', confirm: 'synthetic@example.com' });
    expect(screen.getByText(/请求编号：synthetic-request/)).toBeInTheDocument();
    expect(screen.getByText({ pending: '注销请求已受理，等待维护处理；账号与数据尚未删除。',
      failed: '本次维护处理失败，未确认删除完成。请保留凭据并查询原结果。',
      unknown: '当前无法确认删除结果。请保留凭据并查询原结果，避免重复操作。' }[status])).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '提交注销请求' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('当前密码')).not.toBeInTheDocument();
  });
  it('rejects a credential response for a different request', async () => {
    vi.mocked(privacy.deactivationStatus).mockResolvedValue(pending);
    vi.mocked(privacy.deactivate).mockResolvedValue({ ...pending, requestId: 'different-request', receiptCredential: 'wrong-credential' });
    render(<AccountDeactivation ownerKey="A" />); await screen.findByText(/请求编号：synthetic-request/);
    fireEvent.click(screen.getByRole('button', { name: '恢复/更新只读查询凭据' })); fill();
    fireEvent.click(screen.getByRole('button', { name: '确认恢复/更新只读查询凭据' }));
    await screen.findByText('凭据核验结果与原请求不一致，请查询原请求状态。');
    expect(screen.queryByLabelText('只读查询凭据')).not.toBeInTheDocument();
    expect(screen.getByText(/请求编号：synthetic-request/)).toBeInTheDocument();
  });
  it('late credential recovery for owner A cannot populate switched owner B', async () => {
    let resolveA!: (value: privacy.PrivacyDeactivateResult) => void;
    vi.mocked(privacy.deactivationStatus).mockResolvedValueOnce(pending).mockResolvedValue(null);
    vi.mocked(privacy.deactivate).mockReturnValue(new Promise(resolve => { resolveA = resolve; }));
    const view = render(<AccountDeactivation ownerKey="A" />); await screen.findByText(/请求编号：synthetic-request/);
    fireEvent.click(screen.getByRole('button', { name: '恢复/更新只读查询凭据' })); fill();
    fireEvent.click(screen.getByRole('button', { name: '确认恢复/更新只读查询凭据' }));
    view.rerender(<AccountDeactivation ownerKey="B" />); await screen.findByLabelText('账号邮箱');
    await act(async () => resolveA({ ...pending, receiptCredential: 'private-A-credential' }));
    expect(screen.queryByLabelText('只读查询凭据')).not.toBeInTheDocument();
    expect(screen.queryByText(/请求编号：synthetic-request/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('当前密码')).toHaveValue('');
  });
  it('a late owner A result cannot populate owner B after account switch', async () => {
    let resolveA!: (value: privacy.PrivacyDeactivationRequest | null) => void;
    vi.mocked(privacy.deactivationStatus).mockReturnValueOnce(new Promise(resolve => { resolveA = resolve; })).mockResolvedValue(null);
    const view = render(<AccountDeactivation ownerKey="A" />);
    view.rerender(<AccountDeactivation ownerKey="B" />);
    await screen.findByLabelText('账号邮箱');
    await act(async () => resolveA(pending));
    expect(screen.queryByText(/请求编号：synthetic-request/)).not.toBeInTheDocument();
  });
  it('limited result page queries only credential, never presents a deletion action', async () => {
    vi.mocked(privacy.deactivationResult).mockResolvedValue({ ...pending, status: 'completed' });
    render(<DeactivationResultPage />);
    fireEvent.change(screen.getByLabelText('只读查询凭据'), { target: { value: 'opaque-only' } });
    fireEvent.click(screen.getByRole('button', { name: '查询原结果' }));
    await screen.findByText('注销已完成，账号及本次注销范围内的数据已删除。');
    expect(privacy.deactivationResult).toHaveBeenCalledWith('opaque-only');
    expect(privacy.deactivate).not.toHaveBeenCalled();
  });
});
