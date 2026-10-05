import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RegisterPage } from './RegisterPage';
import { register } from '../api/auth';

vi.mock('../api/auth', () => ({ register: vi.fn() }));
beforeEach(() => vi.resetAllMocks());

function fillForm(input: { displayName?: string; email?: string; password?: string; confirmPassword?: string } = {}) {
  const password = input.password ?? 'password123';
  fireEvent.change(screen.getByLabelText('姓名'), { target: { value: input.displayName ?? ' 张老师 ' } });
  fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: input.email ?? ' new@example.com ' } });
  fireEvent.change(screen.getByLabelText('密码'), { target: { value: password } });
  fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: input.confirmPassword ?? password } });
}

describe('自助注册', () => {
  it('四字段表单提供返回登录入口，密码使用新密码自动填充', () => {
    render(<RegisterPage onRegistered={vi.fn()} />);
    expect(screen.getByRole('link', { name: '返回登录' })).toHaveAttribute('href', '/');
    expect(screen.getByLabelText('密码')).toHaveAttribute('autocomplete', 'new-password');
    expect(screen.getByLabelText('确认密码')).toHaveAttribute('autocomplete', 'new-password');
    expect(screen.queryByLabelText(/激活码/)).not.toBeInTheDocument();
  });

  it.each([
    [{ displayName: '   ' }, '姓名请填写 1–80 个字符'],
    [{ displayName: '张'.repeat(81) }, '姓名请填写 1–80 个字符'],
    [{ email: 'invalid-address' }, '请填写有效邮箱'],
    [{ email: `${'a'.repeat(243)}@example.com` }, '请填写有效邮箱'],
    [{ password: 'short' }, '密码请使用 8–128 个字符'],
    [{ password: 'p'.repeat(129) }, '密码请使用 8–128 个字符'],
    [{ confirmPassword: 'different-password' }, '两次输入的密码不一致'],
  ])('不合法输入 %j 不提交 API', (input, error) => {
    const onRegistered = vi.fn();
    render(<RegisterPage onRegistered={onRegistered} />);
    fillForm(input);
    fireEvent.submit(screen.getByRole('form', { name: '注册教师账号' }));
    expect(screen.getByRole('alert')).toHaveTextContent(error);
    expect(register).not.toHaveBeenCalled();
    expect(onRegistered).not.toHaveBeenCalled();
  });

  it.each([8, 128])('接受密码长度边界 %i，清理姓名邮箱空白后刷新会话', async length => {
    vi.mocked(register).mockResolvedValue(undefined);
    const onRegistered = vi.fn(async () => undefined);
    render(<RegisterPage onRegistered={onRegistered} />);
    fillForm({ password: 'p'.repeat(length), displayName: '张'.repeat(80) });
    fireEvent.click(screen.getByRole('button', { name: '注册并进入工作台' }));
    await waitFor(() => expect(onRegistered).toHaveBeenCalledOnce());
    expect(register).toHaveBeenCalledWith({ email: 'new@example.com', displayName: '张'.repeat(80), password: 'p'.repeat(length) });
  });

  it('提交中锁住表单且重复提交只请求一次，成功后才刷新会话', async () => {
    let resolveRegistration!: () => void;
    vi.mocked(register).mockReturnValue(new Promise<void>(resolve => { resolveRegistration = resolve; }));
    const onRegistered = vi.fn(async () => undefined);
    render(<RegisterPage onRegistered={onRegistered} />);
    fillForm();
    const form = screen.getByRole('form', { name: '注册教师账号' });
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(register).toHaveBeenCalledOnce();
    expect(onRegistered).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '注册中…' })).toBeDisabled();
    expect(screen.getByLabelText('邮箱')).toBeDisabled();
    resolveRegistration();
    await waitFor(() => expect(onRegistered).toHaveBeenCalledOnce());
  });

  it('注册失败保留所有输入，显示服务器错误且可重试或返回登录', async () => {
    vi.mocked(register).mockRejectedValue(new Error('该邮箱已注册，请直接登录。'));
    render(<RegisterPage onRegistered={vi.fn()} />);
    fillForm();
    fireEvent.click(screen.getByRole('button', { name: '注册并进入工作台' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('该邮箱已注册，请直接登录');
    expect(screen.getByLabelText('姓名')).toHaveValue(' 张老师 ');
    expect(screen.getByLabelText('邮箱')).toHaveValue('new@example.com');
    expect(screen.getByLabelText('密码')).toHaveValue('password123');
    expect(screen.getByLabelText('确认密码')).toHaveValue('password123');
    expect(screen.getByRole('button', { name: '注册并进入工作台' })).toBeEnabled();
  });

  it('已有会话只显示当前账号入口，不提供注册表单或退出操作', () => {
    render(<RegisterPage currentAccount={{ displayName: '已有老师', email: 'existing@example.com' }} onRegistered={vi.fn()} />);
    expect(screen.getByRole('heading', { name: '你已登录教师工作台' })).toBeInTheDocument();
    expect(screen.getByText('已有老师')).toBeInTheDocument();
    expect(screen.getByText(/请先在工作台退出当前账号/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '进入当前账号工作台' })).toHaveAttribute('href', '/#/agent');
    expect(screen.queryByLabelText('邮箱')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /注册|退出/ })).not.toBeInTheDocument();
    expect(register).not.toHaveBeenCalled();
  });
});
