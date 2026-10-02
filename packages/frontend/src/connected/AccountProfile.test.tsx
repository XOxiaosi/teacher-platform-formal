import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { me, updateDisplayName } from '../api/auth';
import { AccountProfile } from './AccountProfile';

vi.mock('../api/auth', () => ({ me: vi.fn(), updateDisplayName: vi.fn() }));

const initialProfile = {
  id: 'teacher-1', email: 'teacher@example.com', displayName: '原姓名', teachingSubject: '数学', updatedAtTs: '2026-10-03T01:02:03.000Z',
};

describe('AccountProfile', () => {
  it('编辑多个任教科目并以回读内容呈现', async () => {
    vi.mocked(updateDisplayName).mockResolvedValue({ ...initialProfile, teachingSubject: '数学、英语' });
    render(<AccountProfile />);
    const subject = await screen.findByLabelText('任教科目');
    expect(subject).toHaveValue('数学');
    fireEvent.change(subject, { target: { value: ' 数学、英语 ' } });
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));
    await waitFor(() => expect(updateDisplayName).toHaveBeenCalledWith(expect.objectContaining({ teachingSubject: '数学、英语' })));
    expect(subject).toHaveValue('数学、英语');
  });
  beforeEach(() => {
    vi.mocked(me).mockResolvedValue(initialProfile);
    vi.mocked(updateDisplayName).mockReset();
  });

  it('提交当前姓名版本并显示服务端回读结果，邮箱保持只读', async () => {
    vi.mocked(updateDisplayName).mockResolvedValue({ ...initialProfile, displayName: '新姓名', updatedAtTs: '2026-10-03T01:02:04.000Z' });
    const onSaved = vi.fn();
    render(<AccountProfile onSaved={onSaved} />);

    const input = await screen.findByLabelText('显示姓名');
    expect(screen.getByText('teacher@example.com')).toBeTruthy();
    fireEvent.change(input, { target: { value: '新姓名' } });
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));

    expect(await screen.findByRole('status')).toHaveTextContent('账号资料已保存');
    expect(vi.mocked(updateDisplayName)).toHaveBeenCalledWith({ displayName: '新姓名', teachingSubject: '数学', expectedUpdatedAt: initialProfile.updatedAtTs });
    expect(input).toHaveValue('新姓名');
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ displayName: '新姓名', updatedAtTs: '2026-10-03T01:02:04.000Z' }));
  });

  it('姓名为空时阻止保存', async () => {
    render(<AccountProfile />);
    const input = await screen.findByLabelText('显示姓名');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('姓名不能为空');
    expect(updateDisplayName).not.toHaveBeenCalled();
    expect(input).toHaveValue('   ');
  });

  it('并发冲突和保存失败都保留用户输入', async () => {
    vi.mocked(updateDisplayName).mockRejectedValueOnce(new ApiError({ code: 'VERSION_CONFLICT', message: '记录已变化' }, 409));
    render(<AccountProfile />);
    const input = await screen.findByLabelText('显示姓名');
    fireEvent.change(input, { target: { value: '我输入的新姓名' } });
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('资料已在其他位置更新');
    expect(input).toHaveValue('我输入的新姓名');
    fireEvent.click(screen.getByRole('button', { name: '重新读取最新资料' }));
    await waitFor(() => expect(screen.getByLabelText('显示姓名')).toHaveValue('原姓名'));

    vi.mocked(updateDisplayName).mockRejectedValueOnce(new Error('网络暂不可用'));
    const refreshedInput = screen.getByLabelText('显示姓名');
    fireEvent.change(refreshedInput, { target: { value: '保留输入' } });
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('网络暂不可用');
    expect(refreshedInput).toHaveValue('保留输入');
  });
});
