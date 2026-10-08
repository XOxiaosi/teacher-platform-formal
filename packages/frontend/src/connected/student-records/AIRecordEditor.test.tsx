import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { AIRecordEditor } from './AIRecordEditor';

const mock = vi.hoisted(() => ({ save: vi.fn(), pending: vi.fn(), acknowledge: vi.fn() }));
vi.mock('../save-student-record', () => ({ createStudentRecordSaver: () => mock.save }));
vi.mock('../student-record-request', () => ({ readStudentRecordRequest: mock.pending, acknowledgeStudentRecordRequest: mock.acknowledge }));
beforeEach(() => { vi.clearAllMocks(); mock.pending.mockReturnValue(null); });

it('新增只需原文，无手选类别或二次确认；回读后通知刷新', async () => {
  const onSaved = vi.fn().mockResolvedValue(undefined);
  mock.save.mockResolvedValue({ id: 'record' });
  render(<AIRecordEditor teacherId="teacher" studentId="student" onCancel={vi.fn()} onSaved={onSaved} />);
  expect(screen.queryByRole('combobox')).toBeNull();
  fireEvent.change(screen.getByLabelText('记录内容'), { target: { value: '本次作业有进步' } });
  fireEvent.click(screen.getByRole('button', { name: '保存记录' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ id: 'record' }));
  expect(mock.save).toHaveBeenCalledWith('teacher', 'student', '本次作业有进步');
  expect(mock.acknowledge).toHaveBeenCalledWith('teacher', 'student', 'record');
});

it('恢复未完成原文且失败后不清空、不伪报已保存', async () => {
  mock.pending.mockReturnValue({ originalText: '未完成原文' });
  mock.save.mockRejectedValue(new Error('AI 服务暂不可用'));
  const onSaved = vi.fn();
  render(<AIRecordEditor teacherId="teacher" studentId="student" onCancel={vi.fn()} onSaved={onSaved} />);
  fireEvent.click(screen.getByRole('button', { name: '保存记录' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('AI 服务暂不可用');
  expect(screen.getByLabelText('记录内容')).toHaveValue('未完成原文');
  expect(onSaved).not.toHaveBeenCalled(); expect(mock.acknowledge).not.toHaveBeenCalled();
});

it('保存成功但列表刷新失败，只重试刷新并保持输入只读', async () => {
  mock.pending.mockReturnValue({ originalText: '原文' }); mock.save.mockResolvedValue({ id: 'record' });
  const onSaved = vi.fn().mockRejectedValueOnce(new Error('网络中断')).mockResolvedValue(undefined);
  render(<AIRecordEditor teacherId="teacher" studentId="student" onCancel={vi.fn()} onSaved={onSaved} />);
  fireEvent.click(screen.getByRole('button', { name: '保存记录' }));
  await screen.findByRole('button', { name: '刷新记录' });
  expect(screen.getByLabelText('记录内容')).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '刷新记录' }));
  await waitFor(() => expect(mock.acknowledge).toHaveBeenCalled());
  expect(mock.save).toHaveBeenCalledTimes(1); expect(onSaved).toHaveBeenCalledTimes(2);
});

it('切换学生时隔离原输入', () => {
  const props = { teacherId: 'teacher', onCancel: vi.fn(), onSaved: vi.fn() };
  const view = render(<AIRecordEditor {...props} studentId="first" />);
  fireEvent.change(screen.getByLabelText('记录内容'), { target: { value: '第一位学生' } });
  view.rerender(<AIRecordEditor {...props} studentId="second" />);
  expect(screen.getByLabelText('记录内容')).toHaveValue('');
});
