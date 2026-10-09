import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { AIRecordEditor } from './AIRecordEditor';

const mock = vi.hoisted(() => ({ save: vi.fn(), pending: vi.fn(), acknowledge: vi.fn(), release: vi.fn(), confirm: vi.fn(), cancel: vi.fn(), get: vi.fn() }));
vi.mock('../save-student-record', () => ({ createStudentRecordSaver: () => mock.save }));
vi.mock('../student-record-request', () => ({ readStudentRecordRequest: mock.pending, acknowledgeStudentRecordRequest: mock.acknowledge, releaseStudentRecordProposal: mock.release }));
vi.mock('../../api/conversations', () => ({ confirmPendingAction: mock.confirm, cancelPendingAction: mock.cancel, getPendingAction: mock.get }));
beforeEach(() => { vi.clearAllMocks(); mock.pending.mockReturnValue(null); });

it('恢复已有真实保存回执后通知刷新，不重复保存', async () => {
  const onSaved = vi.fn().mockResolvedValue(undefined);
  mock.save.mockResolvedValue({ id: 'record' });
  render(<AIRecordEditor teacherId="teacher" studentId="student" onCancel={vi.fn()} onSaved={onSaved} />);
  expect(screen.queryByRole('combobox')).toBeNull();
  fireEvent.change(screen.getByLabelText('记录内容'), { target: { value: '本次作业有进步' } });
  fireEvent.click(screen.getByRole('button', { name: '整理记录' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ id: 'record' }));
  expect(mock.save).toHaveBeenCalledWith('teacher', 'student', '本次作业有进步');
  expect(mock.acknowledge).toHaveBeenCalledWith('teacher', 'student', 'record');
});

const turn = { id: 'intent-turn', conversationId: 'conversation', kind: 'confirmation', actionId: 'intent-v1',
  actionName: 'assistant.intent', target: { type: 'TeacherPreference', id: 'teacher' }, beforeSummary: null,
  afterSummary: '记录林安今天的课堂进步；仅内部可见。', parameterSummary: {}, status: 'pending',
  expiresAt: '2099-01-01T00:00:00Z', actionToken: 'token-v1', error: null, createdAt: '2026-10-09T00:00:00Z' };
it('shows the AI intent and only confirms on an explicit click, then verifies the actual saved record', async () => {
  mock.save.mockResolvedValueOnce({ kind: 'confirmation', turn }).mockResolvedValueOnce({ id: 'record' });
  mock.confirm.mockResolvedValue({ pendingAction: { id: 'intent-v1', status: 'consumed' }, result: { summary: '已保存', references: [] } });
  const onSaved = vi.fn().mockResolvedValue(undefined);
  render(<AIRecordEditor teacherId="teacher" studentId="student" onCancel={vi.fn()} onSaved={onSaved} />);
  fireEvent.change(screen.getByLabelText('记录内容'), { target: { value: '课堂进步' } });
  fireEvent.click(screen.getByRole('button', { name: '整理记录' }));
  const button = await screen.findByRole('button', { name: '确认并执行' });
  expect(onSaved).not.toHaveBeenCalled(); expect(mock.confirm).not.toHaveBeenCalled();
  expect(screen.getByLabelText('记录内容')).toBeDisabled();
  fireEvent.click(button); fireEvent.click(button);
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ id: 'record' }));
  expect(mock.confirm).toHaveBeenCalledExactlyOnceWith('teacher', 'intent-v1', 'token-v1');
  expect(mock.save).toHaveBeenCalledTimes(2);
});
it('cancels the old intent before unlocking its original text for revision', async () => {
  mock.save.mockResolvedValue({ kind: 'confirmation', turn });
  mock.cancel.mockResolvedValue({ pendingAction: { id: 'intent-v1', status: 'cancelled' } });
  const onSaved = vi.fn();
  render(<AIRecordEditor teacherId="teacher" studentId="student" onCancel={vi.fn()} onSaved={onSaved} />);
  fireEvent.change(screen.getByLabelText('记录内容'), { target: { value: '课堂进步' } });
  fireEvent.click(screen.getByRole('button', { name: '整理记录' }));
  fireEvent.click(await screen.findByRole('button', { name: '修改' }));
  await waitFor(() => expect(mock.release).toHaveBeenCalledExactlyOnceWith('teacher', 'student', 'intent-v1'));
  expect(screen.getByLabelText('记录内容')).toBeEnabled(); expect(screen.getByLabelText('记录内容')).toHaveValue('课堂进步');
  expect(mock.confirm).not.toHaveBeenCalled(); expect(onSaved).not.toHaveBeenCalled();
});

it('keeps the original text locked when cancellation returns a different intent receipt', async () => {
  mock.save.mockResolvedValue({ kind: 'confirmation', turn });
  mock.cancel.mockResolvedValue({ pendingAction: { id: 'different-intent', status: 'cancelled' } });
  render(<AIRecordEditor teacherId="teacher" studentId="student" onCancel={vi.fn()} onSaved={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('记录内容'), { target: { value: '课堂进步' } });
  fireEvent.click(screen.getByRole('button', { name: '整理记录' }));
  fireEvent.click(await screen.findByRole('button', { name: '修改' }));
  await screen.findByRole('alert');
  expect(mock.release).not.toHaveBeenCalled();
  expect(screen.getByLabelText('记录内容')).toBeDisabled();
});

it('恢复未完成原文且失败后不清空、不伪报已保存', async () => {
  mock.pending.mockReturnValue({ originalText: '未完成原文' });
  mock.save.mockRejectedValue(new Error('AI 服务暂不可用'));
  const onSaved = vi.fn();
  render(<AIRecordEditor teacherId="teacher" studentId="student" onCancel={vi.fn()} onSaved={onSaved} />);
  fireEvent.click(screen.getByRole('button', { name: '整理记录' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('AI 服务暂不可用');
  expect(screen.getByLabelText('记录内容')).toHaveValue('未完成原文');
  expect(onSaved).not.toHaveBeenCalled(); expect(mock.acknowledge).not.toHaveBeenCalled();
});

it('保存成功但列表刷新失败，只重试刷新并保持输入只读', async () => {
  mock.pending.mockReturnValue({ originalText: '原文' }); mock.save.mockResolvedValue({ id: 'record' });
  const onSaved = vi.fn().mockRejectedValueOnce(new Error('网络中断')).mockResolvedValue(undefined);
  render(<AIRecordEditor teacherId="teacher" studentId="student" onCancel={vi.fn()} onSaved={onSaved} />);
  fireEvent.click(screen.getByRole('button', { name: '整理记录' }));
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
