import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { SettingsPage } from './SettingsConfiguration';
import { createDemoData } from './data';
import type { PreviewActions } from './PreviewApp';

function Harness({ connected = false, modelSettings, wechatSettings, dataImport }: { connected?: boolean; modelSettings?: ReactNode; wechatSettings?: ReactNode; dataImport?: ReactNode }) {
  const [data, setData] = useState(createDemoData);
  const [ui, setUi] = useState<Record<string, unknown>>({});
  const actions: PreviewActions = { connected, data, setData, ui, setUi, open: vi.fn(), toast: vi.fn(), close: vi.fn(), complete: vi.fn(), saveSchedule: vi.fn(), cancelSchedule: vi.fn(), saveRule: vi.fn(), replaceRuleFrom: vi.fn(), setRuleEnabled: vi.fn(), addPayment: vi.fn() };
  return <SettingsPage actions={actions} modelSettings={modelSettings} wechatSettings={wechatSettings} dataImport={dataImport} />;
}

function setup(hash = '#/settings/models', options?: { connected?: boolean; modelSettings?: ReactNode; wechatSettings?: ReactNode; dataImport?: ReactNode }) {
  window.location.hash = hash;
  return render(<Harness {...options} />);
}

describe('SettingsConfiguration UI-005', () => {
  it('keeps exactly one selected category across every settings subroute', () => {
    setup('#/settings/studio');
    for (const [route, title] of [['account', '个人资料'], ['studio', '工作室'], ['wechat', '微信连接'], ['collaboration', '助教协作'], ['privacy', '数据与隐私'], ['desktop', '设备与应用']]) {
      act(() => { location.hash = `#/settings/${route}`; dispatchEvent(new HashChangeEvent('hashchange')); });
      const navigation = screen.getByRole('navigation', { name: '设置分类' });
      const selected = within(navigation).getAllByRole('link', { current: 'page' });
      expect(selected).toHaveLength(1);
      expect(selected[0]).toHaveTextContent(title);
      expect(selected[0]).toHaveAttribute('href', `#/settings/${route}`);
      expect(navigation.querySelectorAll('.active')).toHaveLength(1);
      expect(navigation.querySelector('.active')).toBe(selected[0]);
    }
  });
  it('redirects the retired model page to studio and removes duplicated connection navigation', () => {
    setup('#/settings/models', { modelSettings: <div>旧模型状态内容</div> });
    expect(window.location.hash).toBe('#/settings/studio');
    expect(screen.getByRole('heading', { level: 1, name: '设置' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '工作室' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('link', { name: 'AI 服务' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '连接与服务' })).not.toBeInTheDocument();
    expect(screen.queryByText('旧模型状态内容')).not.toBeInTheDocument();
  });

  it('keeps the settings navigation around the formal WeChat status', () => {
    setup('#/settings/wechat', { connected: true, wechatSettings: <div role="status">微信服务已停用</div> });
    expect(screen.getByRole('navigation', { name: '设置分类' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '微信连接' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('status')).toHaveTextContent('微信服务已停用');
    expect(screen.queryByRole('button', { name: '打开演示二维码' })).not.toBeInTheDocument();
  });

  it('keeps import and export in the same privacy content pane', () => {
    setup('#/settings/privacy', { dataImport: <div>导入已导出的数据包</div> });
    expect(screen.getByText('导入已导出的数据包')).toBeInTheDocument();
    expect(screen.queryByText('可读导出')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '演示下载可读数据包' })).toBeInTheDocument();
  });

  it('moves the demo QR from scan to optional pairing code to connected state, and keeps it across pages', async () => {
    setup('#/settings/wechat');
    fireEvent.click(screen.getByRole('button', { name: '打开演示二维码' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('二维码仅为不可扫码占位');
    fireEvent.click(screen.getByRole('button', { name: '演示：已扫码' }));
    expect(screen.getByRole('status')).toHaveTextContent('已扫码，等待手机确认');
    fireEvent.click(screen.getByText('手机要求输入配对码？（演示）'));
    fireEvent.change(screen.getByLabelText('演示配对数字'), { target: { value: '482 916' } });
    expect(screen.getByLabelText('演示配对数字')).toHaveValue('482916');
    fireEvent.click(screen.getByRole('button', { name: '演示：手机已确认' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('连接成功（演示）· 真实收发未验证')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: '重新连接（演示）' })).toHaveFocus());
    fireEvent.click(screen.getByRole('link', { name: '工作室' }));
    await screen.findByRole('heading', { name: '工作室名称' });
    fireEvent.click(screen.getByRole('link', { name: '微信连接' }));
    await screen.findByRole('heading', { name: '微信连接' });
    expect(await screen.findByText('连接成功（演示）· 真实收发未验证')).toBeInTheDocument();
  });

  it('supports QR expiry, retry, failure and cancel without claiming a real connection', async () => {
    setup('#/settings/wechat');
    const open = screen.getByRole('button', { name: '打开演示二维码' });
    fireEvent.click(open);
    fireEvent.click(screen.getByRole('button', { name: '演示：二维码已过期' }));
    expect(screen.getByRole('status')).toHaveTextContent('二维码已过期（演示）');
    fireEvent.click(screen.getByRole('button', { name: '刷新演示二维码' }));
    fireEvent.click(screen.getByRole('button', { name: '演示：连接失败' }));
    expect(screen.getByRole('status')).toHaveTextContent('连接失败（演示）');
    fireEvent.click(screen.getByRole('button', { name: '重试演示连接' }));
    fireEvent.click(screen.getByRole('button', { name: '取消演示连接' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(open).toHaveFocus());
    expect(screen.getByText('已取消演示连接')).toBeInTheDocument();
    expect(screen.queryByText('连接成功（演示）· 真实收发未验证')).not.toBeInTheDocument();
  });

  it('does not simulate WeChat success when an integrated connection boundary is present', () => {
    setup('#/settings/wechat', { connected: true });
    expect(screen.getByText('微信连接服务尚未接入，暂无法获取连接状态。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '扫码连接暂不可用' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: '打开演示二维码' })).not.toBeInTheDocument();
  });

  it('keeps preview privacy export local and never calls the real endpoint', () => {
    const fetchSpy = vi.spyOn(window, 'fetch');
    setup('#/settings/privacy');
    fireEvent.click(screen.getByRole('button', { name: '演示下载可读数据包' }));
    expect(screen.getByRole('status')).toHaveTextContent('演示环境未导出数据，也不会请求真实隐私接口。');
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('keeps desktop settings as a static preview when no formal component is injected', () => {
    const fetchSpy = vi.spyOn(window, 'fetch');
    setup('#/settings/desktop');
    expect(screen.getByRole('heading', { level: 1, name: '设备与应用' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('独立预览不连接设备安装或更新服务');
    expect(screen.queryByRole('button', { name: '检查更新' })).not.toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
