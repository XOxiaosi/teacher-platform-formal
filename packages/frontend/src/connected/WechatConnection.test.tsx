import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WechatConnection } from './WechatConnection';
const api = vi.hoisted(() => ({ get: vi.fn(), begin: vi.fn(), poll: vi.fn(), cancel: vi.fn(), unbind: vi.fn(), messages: vi.fn() }));
vi.mock('../api/wechat', () => ({ getWechatConnection: api.get, beginWechatConnection: api.begin,
  pollWechatConnection: api.poll, cancelWechatConnection: api.cancel, unbindWechatConnection: api.unbind, getWechatMessages: api.messages }));
beforeEach(() => {
  vi.useFakeTimers(); vi.resetAllMocks();
  api.get.mockResolvedValue({ available: true, status: 'disconnected', bound: false });
  api.messages.mockResolvedValue({ items: [] });
  api.begin.mockResolvedValue({ state: 'state-a', qrContent: 'https://weixin.qq.com/provider-content', expiresInMs: 10000 });
  api.poll.mockResolvedValue({ status: 'pending', bound: false }); api.cancel.mockResolvedValue({ cancelled: true }); api.unbind.mockResolvedValue({ unbound: true });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });
async function flush() { await act(async () => { await Promise.resolve(); }); }
async function advance(ms: number) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }
describe('formal WeChat connection', () => {
  it('releases verification busy state at expiry and ignores the late response', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    api.poll.mockResolvedValueOnce({ status: 'verification_required', bound: false });
    let resolveVerify!: (result: unknown) => void;
    api.poll.mockImplementationOnce(() => new Promise(done => { resolveVerify = done; }));
    render(<WechatConnection />); await flush();
    fireEvent.click(screen.getByRole('button', { name: '打开连接二维码' })); await flush(); await advance(300);
    fireEvent.change(screen.getByLabelText('手机微信显示的验证码'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: '提交验证码' })); await flush();
    expect(screen.getByRole('button', { name: '刷新二维码' })).toBeDisabled();
    clock.mockReturnValue(10_001); await advance(1000); await flush();
    expect(screen.getByRole('button', { name: '刷新二维码' })).toBeEnabled();
    await act(async () => { resolveVerify({ status: 'connected', bound: true }); });
    await advance(3000);
    expect(screen.getByText('二维码已过期')).toBeInTheDocument();
    expect(api.poll).toHaveBeenCalledTimes(2);
  });
  it('expires the displayed QR even while waiting for a phone verification code', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    api.poll.mockResolvedValue({ status: 'verification_required', bound: false });
    render(<WechatConnection />); await flush();
    fireEvent.click(screen.getByRole('button', { name: '打开连接二维码' })); await flush(); await advance(300);
    expect(screen.getByLabelText('手机微信显示的验证码')).toBeInTheDocument();
    clock.mockReturnValue(10_001); await advance(1000); await flush();
    expect(screen.getByText('二维码已过期')).toBeInTheDocument();
    expect(screen.queryByTitle('使用手机微信扫描连接二维码')).not.toBeInTheDocument();
    expect(api.cancel).toHaveBeenCalledWith('state-a');
    expect(api.begin).toHaveBeenCalledTimes(1);
  });
  it('reads back a binding committed just before QR expiry instead of claiming it was cancelled', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    api.poll.mockResolvedValue({ status: 'verification_required', bound: false });
    render(<WechatConnection />); await flush();
    fireEvent.click(screen.getByRole('button', { name: '打开连接二维码' })); await flush(); await advance(300);
    api.get.mockResolvedValue({ available: true, status: 'connecting', bound: true });
    clock.mockReturnValue(10_001); await advance(1000); await flush();
    expect(screen.getByText('正在连接')).toBeInTheDocument();
    expect(screen.queryByText('已连接')).not.toBeInTheDocument();
    expect(screen.queryByTitle('使用手机微信扫描连接二维码')).not.toBeInTheDocument();
  });
  it('shows completed teaching processing separately from failed reply delivery and preserves the full source text', async () => {
    const text = '完整原话'.repeat(100);
    api.messages.mockResolvedValue({ items: [{ id: 'message-a', receivedAt: '2026-10-02T02:00:00Z', text, contentType: 'text', processing: 'processed', delivery: 'failed' }] });
    render(<WechatConnection />); await flush();
    expect(screen.getByText('教学请求已处理 · 回复发送失败或结果不确定')).toBeInTheDocument();
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '打开助手查看结果' })).toHaveAttribute('href', '#/agent');
    expect(screen.getByText('教学结果会保留在工作空间；请先查看结果，避免重复提交同一项变更。')).toBeInTheDocument();
  });
  it('shows provider QR and scan confirmation states; does not manufacture success', async () => {
    render(<WechatConnection />); await flush();
    fireEvent.click(screen.getByRole('button', { name: '打开连接二维码' })); await flush();
    expect(screen.getByTitle('使用手机微信扫描连接二维码')).toBeInTheDocument();
    expect(screen.queryByText('已连接')).not.toBeInTheDocument();
    api.poll.mockResolvedValueOnce({ status: 'scanned', bound: false }); await advance(300);
    expect(screen.getByText('等待手机确认')).toBeInTheDocument();
    api.poll.mockResolvedValueOnce({ status: 'connecting', bound: true }); await advance(2000);
    expect(screen.getByText('正在连接')).toBeInTheDocument();
    api.poll.mockResolvedValueOnce({ status: 'connected', bound: true }); await advance(2000);
    expect(screen.getByText('已连接')).toBeInTheDocument(); expect(screen.queryByTitle('使用手机微信扫描连接二维码')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/测试版|演示|模拟/);
  });
  it('continues reading a restored connecting state without a QR attempt', async () => {
    api.get.mockResolvedValueOnce({ available: true, status: 'connecting', bound: true }).mockResolvedValue({ available: true, status: 'connected', bound: true });
    render(<WechatConnection />); await flush(); expect(screen.getByText('正在连接')).toBeInTheDocument();
    await advance(2000); expect(screen.getByText('已连接')).toBeInTheDocument(); expect(api.poll).not.toHaveBeenCalled();
  });
  it('waits for server unbind confirmation and preserves the bound state on failure', async () => {
    api.get.mockResolvedValue({ available: true, status: 'connected', bound: true }); api.unbind.mockRejectedValue(new Error('解除失败'));
    render(<WechatConnection />); await flush(); fireEvent.click(screen.getByRole('button', { name: '解除关联' }));
    expect(api.unbind).not.toHaveBeenCalled(); fireEvent.click(screen.getByRole('button', { name: '确认解除关联' })); await flush();
    expect(screen.getByRole('alert')).toHaveTextContent('解除失败'); expect(screen.getByText('已连接')).toBeInTheDocument();
  });
  it('cancels the server attempt and ignores late scan results', async () => {
    let resolve!: (result: unknown) => void; api.poll.mockImplementation(() => new Promise(done => { resolve = done; }));
    render(<WechatConnection />); await flush(); fireEvent.click(screen.getByRole('button', { name: '打开连接二维码' })); await flush(); await advance(300);
    fireEvent.click(screen.getByRole('button', { name: '取消连接' })); await flush();
    await act(async () => { resolve({ status: 'connected', bound: true }); });
    expect(api.cancel).toHaveBeenCalledWith('state-a'); expect(screen.queryByText('已连接')).not.toBeInTheDocument();
  });
  it('shows unavailable state without a QR or disabled placeholder connection', async () => {
    api.get.mockResolvedValue({ available: false, status: 'unavailable', bound: false }); render(<WechatConnection />); await flush();
    expect(screen.getByText('暂不可用')).toBeInTheDocument(); expect(screen.queryByRole('button', { name: '打开连接二维码' })).not.toBeInTheDocument();
  });
});
