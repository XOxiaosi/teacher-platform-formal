import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RecordEditor } from './RecordEditor';
import { record } from './test-fixtures';
import { createStudentRecord, updateStudentRecord } from '../../api/students';

vi.mock('../../api/students', () => ({
  createStudentRecord: vi.fn(), updateStudentRecord: vi.fn(),
}));

const savedRecord = record({
  id: 'r2', category: 'learning_state', summary: '整理后的课堂内容', sourceRecordId: 'source2',
  reviewStatus: 'candidate', visibility: 'needs_review', importance: 'important',
});
const callbacks = () => ({ onCancel: vi.fn(), onSaved: vi.fn(async () => {}), onReconcile: vi.fn(async () => []) });

beforeEach(() => { vi.resetAllMocks(); });

describe('RecordEditor', () => {
  it('saves the displayed Beijing time as the same instant regardless of device timezone', async () => {
    const saved = record({ summary: '时区核验记录', reviewStatus: 'candidate', visibility: 'needs_review' });
    vi.mocked(createStudentRecord).mockResolvedValue(saved);
    render(<RecordEditor teacherId="teacher-a" studentId="s1" {...callbacks()} />);
    fireEvent.change(screen.getByLabelText('教师原话'), { target: { value: '时区核验记录' } });
    fireEvent.change(screen.getByLabelText('发生时间（北京时间）'), { target: { value: '2026-10-03T00:30' } });
    fireEvent.click(screen.getByRole('button', { name: '保存正式记录' }));
    await waitFor(() => expect(createStudentRecord).toHaveBeenCalledWith('teacher-a', 's1', expect.objectContaining({
      occurredAt: '2026-10-02T16:30:00.000Z',
    })));
  });

  it('prefills an existing instant in Beijing time and preserves it when only content changes', async () => {
    const previous = record({ occurredAt: '2026-10-02T16:30:00.000Z' });
    vi.mocked(updateStudentRecord).mockResolvedValue(record({ ...previous, id: 'r2', supersedesId: previous.id, summary: '修订文字保留时间' }));
    render(<RecordEditor teacherId="teacher-a" studentId="s1" record={previous} {...callbacks()} />);
    expect(screen.getByLabelText('发生时间（北京时间）')).toHaveValue('2026-10-03T00:30');
    fireEvent.change(screen.getByLabelText('正式记录内容'), { target: { value: '修订文字保留时间' } });
    fireEvent.click(screen.getByRole('button', { name: '保存为新版本' }));
    await waitFor(() => expect(updateStudentRecord).toHaveBeenCalledWith('teacher-a', 's1', previous.id, expect.objectContaining({
      occurredAt: previous.occurredAt,
    })));
  });

  it('creates a categorized record while keeping teacher original separate from the final text', async () => {
    vi.mocked(createStudentRecord).mockResolvedValue(savedRecord);
    const cb = callbacks();
    render(<RecordEditor teacherId="teacher-a" studentId="s1" {...cb} />);
    fireEvent.change(screen.getByLabelText('记录类别'), { target: { value: 'learning_state' } });
    fireEvent.change(screen.getByLabelText('教师原话'), { target: { value: '教师原话：先独立检查。' } });
    fireEvent.change(screen.getByLabelText('正式记录内容'), { target: { value: '整理后的课堂内容' } });
    fireEvent.change(screen.getByLabelText('重要程度'), { target: { value: 'important' } });
    fireEvent.click(screen.getByRole('button', { name: '保存正式记录' }));

    await waitFor(() => expect(createStudentRecord).toHaveBeenCalledWith('teacher-a', 's1', expect.objectContaining({
      category: 'learning_state', summary: '整理后的课堂内容', originalText: '教师原话：先独立检查。', importance: 'important',
    })));
    expect(cb.onSaved).toHaveBeenCalledWith(savedRecord);
  });

  it('saves an edit as a new version with the displayed CAS version', async () => {
    const previous = record({ id: 'r1', summary: '修订前内容', reviewStatus: 'confirmed', visibility: 'parent_shareable' });
    const replacement = record({ ...previous, id: 'r2', summary: '修订后内容', importance: 'critical', supersedesId: 'r1' });
    vi.mocked(updateStudentRecord).mockResolvedValue(replacement);
    const cb = callbacks();
    render(<RecordEditor teacherId="teacher-a" studentId="s1" record={previous} {...cb} />);
    fireEvent.change(screen.getByLabelText('正式记录内容'), { target: { value: '修订后内容' } });
    fireEvent.change(screen.getByLabelText('重要程度'), { target: { value: 'critical' } });
    fireEvent.click(screen.getByRole('button', { name: '保存为新版本' }));
    await waitFor(() => expect(updateStudentRecord).toHaveBeenCalledWith('teacher-a', 's1', 'r1', expect.objectContaining({
      expectedUpdatedAt: previous.updatedAt, summary: '修订后内容', importance: 'critical',
    })));
    expect(cb.onSaved).toHaveBeenCalledWith(replacement);
  });

  it('keeps input and requires a refresh before retrying an uncertain create', async () => {
    vi.mocked(createStudentRecord).mockRejectedValueOnce(new Error('连接中断'));
    const cb = callbacks();
    render(<RecordEditor teacherId="teacher-a" studentId="s1" {...cb} />);
    fireEvent.change(screen.getByLabelText('教师原话'), { target: { value: '不能丢失的教师原话' } });
    fireEvent.click(screen.getByRole('button', { name: '保存正式记录' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('保存结果暂时无法确认');
    expect(screen.getByLabelText('教师原话')).toHaveValue('不能丢失的教师原话');
    expect(screen.getByRole('button', { name: '保存正式记录' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '刷新记录并核对' }));
    await screen.findByText(/未发现刚才提交的内容/);
    expect(screen.getByLabelText('教师原话')).toHaveValue('不能丢失的教师原话');
    expect(screen.getByRole('button', { name: '保存正式记录' })).toBeEnabled();
  });
});
