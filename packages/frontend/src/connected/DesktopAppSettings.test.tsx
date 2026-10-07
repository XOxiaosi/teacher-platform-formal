import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DesktopAppSettings, DesktopNetworkNotice } from './DesktopAppSettings';

const controller = vi.hoisted(() => ({
  state: { installed: false, installAvailable: false, online: true, ready: true, updateAvailable: false, busy: false, message: '' },
  install: vi.fn(), check: vi.fn(), apply: vi.fn(),
}));
vi.mock('../app/desktop-app', () => ({
  getDesktopState: () => controller.state, subscribeDesktopState: () => () => {},
  installDesktopApp: controller.install, checkDesktopUpdate: controller.check, applyDesktopUpdate: controller.apply,
}));

beforeEach(() => {
  vi.clearAllMocks();
  controller.state = { installed: false, installAvailable: false, online: true, ready: true, updateAvailable: false, busy: false, message: '' };
});

describe('desktop installation and update', () => {
  it('provides usable fallback instructions without claiming the application is installed', () => {
    render(<DesktopAppSettings />);
    expect(screen.getByText(/Edge 或 Chrome/)).toBeInTheDocument();
    expect(screen.queryByText(/手机|主屏幕/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '安装教师工作室' })).not.toBeInTheDocument();
    expect(screen.getByText(/卸载不会删除账号/)).toBeInTheDocument();
  });
  it('starts an offered installation only from the user action', () => {
    controller.state.installAvailable = true;
    render(<DesktopAppSettings />);
    expect(controller.install).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '安装教师工作室' }));
    expect(controller.install).toHaveBeenCalledOnce();
    expect(screen.queryByText('当前已在应用窗口中使用。')).not.toBeInTheDocument();
  });
  it('requires saving work before reload, and never applies updates automatically', () => {
    controller.state.updateAvailable = true;
    render(<DesktopAppSettings />);
    const apply = screen.getByRole('button', { name: '更新并重新打开' });
    expect(apply).toBeDisabled();
    expect(controller.apply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: /我已保存/ }));
    fireEvent.click(apply);
    expect(controller.apply).toHaveBeenCalledOnce();
  });
  it('shows network interruption without promising offline saves or sending a retry', () => {
    controller.state.online = false;
    render(<><DesktopNetworkNotice /><DesktopAppSettings /></>);
    expect(screen.getByRole('status')).toHaveTextContent('恢复连接后先核对已保存的操作');
    expect(screen.getByRole('button', { name: '检查更新' })).toBeDisabled();
    expect(controller.apply).not.toHaveBeenCalled();
  });
});
