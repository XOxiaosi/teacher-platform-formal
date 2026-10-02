import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TeachingPreferences } from './TeachingPreferences';
const api = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn() }));
vi.mock('../api/teaching-preferences', () => ({ getTeachingPreferences: api.get, saveTeachingPreferences: api.save }));
beforeEach(() => { vi.resetAllMocks(); api.get.mockResolvedValue({ background: '初中数学', expression: '简洁', revision: 2 }); });
describe('saved teacher-authored preferences', () => {
  it('loads and saves deliberate edits, then clears saved preferences', async () => {
    api.save.mockResolvedValueOnce({ background: '高中数学', expression: '简洁', revision: 3 }).mockResolvedValueOnce({ background: '', expression: '', revision: 4 });
    render(<TeachingPreferences />); await screen.findByDisplayValue('初中数学');
    fireEvent.change(screen.getByLabelText('教学背景'), { target: { value: '高中数学' } });
    expect(api.save).not.toHaveBeenCalled(); fireEvent.click(screen.getByRole('button', { name: '保存教学偏好' }));
    await screen.findByText('教学偏好已保存，将用于之后的助手请求。');
    expect(api.save).toHaveBeenCalledWith({ background: '高中数学', expression: '简洁', expectedRevision: 2 });
    fireEvent.click(screen.getByRole('button', { name: '清除已保存偏好' })); await screen.findByText('已保存的教学偏好已清除。');
    expect(api.save).toHaveBeenLastCalledWith({ background: '', expression: '', expectedRevision: 3 });
  });
  it('preserves unsaved input during a conflict and shows the newer server values for review', async () => {
    api.save.mockRejectedValue(new Error('其他页面已更新')); render(<TeachingPreferences />); await screen.findByDisplayValue('初中数学');
    fireEvent.change(screen.getByLabelText('教学背景'), { target: { value: '我的未保存输入' } }); fireEvent.click(screen.getByRole('button', { name: '保存教学偏好' }));
    await screen.findByText('其他页面已更新'); expect(screen.getByLabelText('教学背景')).toHaveValue('我的未保存输入');
    api.get.mockResolvedValue({ background: '服务器更新', expression: '分点', revision: 3 });
    fireEvent.click(screen.getByRole('button', { name: '重新读取偏好' })); await screen.findByText('教学背景：服务器更新');
    expect(screen.getByLabelText('教学背景')).toHaveValue('我的未保存输入');
    fireEvent.click(screen.getByRole('button', { name: '取消修改' })); expect(screen.getByLabelText('教学背景')).toHaveValue('服务器更新');
  });
  it('disables writes until the initial saved state can be read', async () => {
    api.get.mockRejectedValue(new Error('离线')); render(<TeachingPreferences />); await screen.findByText('离线');
    expect(screen.getByRole('button', { name: '保存教学偏好' })).toBeDisabled();
    expect(screen.getByLabelText('教学背景')).toBeDisabled();
    api.get.mockResolvedValue({ background: '', expression: '', revision: 0 }); fireEvent.click(screen.getByRole('button', { name: '重新读取偏好' }));
    await waitFor(() => expect(screen.getByLabelText('教学背景')).not.toBeDisabled()); expect(api.save).not.toHaveBeenCalled();
  });
});
