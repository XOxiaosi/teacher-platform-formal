import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { useAuth } from './teacher-context';
import * as authApi from '../api/auth';
import type { MeData } from '../api/auth';

vi.mock('../api/auth');
vi.mock('../connected/ConnectedWorkspace', () => ({
  ConnectedWorkspace: () => {
    const auth = useAuth();
    const [mountedFor] = useState(auth.teacherId);
    return <main><h1>欢迎回来，{auth.displayName}</h1><p data-testid="workspace-mounted-for">{mountedFor}</p><button type="button" onClick={() => void auth.refresh()}>刷新身份</button><button type="button" onClick={() => void auth.logout()}>退出登录</button>{auth.error && <p role="alert">{auth.error}</p>}</main>;
  },
}));

const demoMe: MeData = { id: 'teacher-1', email: 'teacher@example.com', displayName: '张老师', updatedAtTs: '2026-10-03T00:00:00.000Z' };

beforeEach(() => {
  vi.resetAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('认证壳', () => {
  it('限时注销回执页独立于登录恢复，不加载任何教师工作区', async () => {
    window.history.replaceState(null, '', '/deactivation-result');
    vi.mocked(authApi.me).mockReturnValue(new Promise<MeData | null>(() => undefined));
    render(<App />);
    expect(await screen.findByRole('heading', { name: '查询注销结果' })).toBeInTheDocument();
    expect(screen.queryByTestId('workspace-mounted-for')).not.toBeInTheDocument();
    expect(screen.getByLabelText('只读查询凭据')).toHaveAttribute('type', 'password');
  });
  it('注册路由等待会话恢复，不在已有会话未知时开放注册表单', async () => {
    window.history.replaceState(null, '', '/register/');
    let resolveMe!: (value: MeData | null) => void;
    vi.mocked(authApi.me).mockReturnValue(new Promise<MeData | null>(resolve => { resolveMe = resolve; }));
    render(<App />);
    expect(screen.getByText('正在恢复登录状态…')).toBeInTheDocument();
    expect(screen.queryByLabelText('确认密码')).not.toBeInTheDocument();
    resolveMe(null);
    expect(await screen.findByRole('heading', { name: '注册教师账号' })).toBeInTheDocument();
  });

  it('注册成功重新回读身份并进入助手工作台路由', async () => {
    window.history.replaceState(null, '', '/register');
    vi.mocked(authApi.me).mockResolvedValueOnce(null).mockResolvedValue(demoMe);
    vi.mocked(authApi.register).mockResolvedValue(undefined);
    render(<App />);
    await screen.findByRole('heading', { name: '注册教师账号' });
    fireEvent.change(screen.getByLabelText('姓名'), { target: { value: ' 张老师 ' } });
    fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: 'teacher@example.com' } });
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'password123' } });
    fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: 'password123' } });
    fireEvent.click(screen.getByRole('button', { name: '注册并进入工作台' }));
    expect(await screen.findByRole('heading', { name: '欢迎回来，张老师' })).toBeInTheDocument();
    expect(authApi.register).toHaveBeenCalledWith({ email: 'teacher@example.com', displayName: '张老师', password: 'password123' });
    expect(authApi.me).toHaveBeenCalledTimes(2);
    expect(window.location.pathname).toBe('/');
    expect(window.location.hash).toBe('#/agent');
  });

  it('已登录访问注册路由保留当前身份，不调用注册或退出接口', async () => {
    window.history.replaceState(null, '', '/register');
    vi.mocked(authApi.me).mockResolvedValue(demoMe);
    render(<App />);
    expect(await screen.findByRole('heading', { name: '你已登录教师工作台' })).toBeInTheDocument();
    expect(screen.getByText('张老师')).toBeInTheDocument();
    expect(screen.queryByLabelText('确认密码')).not.toBeInTheDocument();
    expect(authApi.register).not.toHaveBeenCalled();
    expect(authApi.logout).not.toHaveBeenCalled();
    expect(authApi.login).not.toHaveBeenCalled();
  });

  it('邀请接受路由绕过登录页并显示创建账号表单', async () => {
    window.history.replaceState(null, '', '/accept-invitation#token=synthetic-token');
    vi.mocked(authApi.me).mockReturnValue(new Promise<MeData | null>(() => undefined));
    render(<App />);

    expect(await screen.findByRole('heading', { name: '创建你的工作空间' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '开启今天的教学工作' })).not.toBeInTheDocument();
    window.history.replaceState(null, '', '/');
  });

  it('恢复会话期间显示加载状态，不加载业务工作区', () => {
    vi.mocked(authApi.me).mockReturnValue(new Promise<MeData | null>(() => undefined));

    render(<App />);

    expect(screen.getByText('正在恢复登录状态…')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /欢迎回来/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '开启今天的教学工作' })).not.toBeInTheDocument();
  });

  it('服务不可用时显示可重试错误，重试成功后进入登录态', async () => {
    vi.mocked(authApi.me).mockRejectedValueOnce(new Error('network down')).mockResolvedValue(null);
    render(<App />);

    expect(await screen.findByRole('alert')).toHaveTextContent('无法连接服务器');
    fireEvent.click(screen.getByRole('button', { name: '重试连接' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: '开启今天的教学工作' })).toBeInTheDocument());
    expect(authApi.me).toHaveBeenCalledTimes(2);
  });

  it('登录失败显示错误且不加载业务工作区', async () => {
    vi.mocked(authApi.me).mockResolvedValue(null);
    vi.mocked(authApi.login).mockRejectedValue(new Error('邮箱或密码不正确'));
    render(<App />);

    await screen.findByRole('heading', { name: '开启今天的教学工作' });
    fireEvent.change(screen.getByLabelText(/邮箱/), { target: { value: 'teacher@example.com' } });
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'wrong-password' } });
    fireEvent.click(screen.getByRole('button', { name: '登录' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('邮箱或密码不正确');
    expect(screen.getByLabelText(/邮箱/)).toHaveValue('teacher@example.com');
    expect(screen.getByLabelText('密码')).toHaveValue('wrong-password');
    expect(screen.queryByRole('heading', { name: /欢迎回来/ })).not.toBeInTheDocument();
  });

  it('登录成功后重新读取会话并进入受保护工作区', async () => {
    vi.mocked(authApi.me).mockResolvedValueOnce(null).mockResolvedValue(demoMe);
    vi.mocked(authApi.login).mockResolvedValue(undefined);
    render(<App />);

    await screen.findByRole('heading', { name: '开启今天的教学工作' });
    fireEvent.change(screen.getByLabelText(/邮箱/), { target: { value: ' teacher@example.com ' } });
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'correct-password' } });
    fireEvent.click(screen.getByRole('button', { name: '登录' }));

    expect(await screen.findByRole('heading', { name: '欢迎回来，张老师' })).toBeInTheDocument();
    expect(authApi.login).toHaveBeenCalledWith({ email: 'teacher@example.com', password: 'correct-password' });
  });

  it('教师身份变化时重新挂载工作区，避免沿用旧教师草稿', async () => {
    const secondTeacher: MeData = { id: 'teacher-2', email: 'second@example.com', displayName: '李老师', updatedAtTs: '2026-10-03T00:00:00.000Z' };
    vi.mocked(authApi.me).mockResolvedValueOnce(demoMe).mockResolvedValue(secondTeacher);
    render(<App />);

    await screen.findByRole('heading', { name: '欢迎回来，张老师' });
    expect(screen.getByTestId('workspace-mounted-for')).toHaveTextContent('teacher-1');
    fireEvent.click(screen.getByRole('button', { name: '刷新身份' }));

    await screen.findByRole('heading', { name: '欢迎回来，李老师' });
    expect(screen.getByTestId('workspace-mounted-for')).toHaveTextContent('teacher-2');
  });

  it('退出失败保留受保护工作区并提示错误', async () => {
    vi.mocked(authApi.me).mockResolvedValue(demoMe);
    vi.mocked(authApi.logout).mockRejectedValue(new Error('network down'));
    render(<App />);

    await screen.findByRole('heading', { name: '欢迎回来，张老师' });
    fireEvent.click(screen.getByRole('button', { name: '退出登录' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('退出登录失败');
    expect(screen.getByRole('heading', { name: '欢迎回来，张老师' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '开启今天的教学工作' })).not.toBeInTheDocument();
  });
});
