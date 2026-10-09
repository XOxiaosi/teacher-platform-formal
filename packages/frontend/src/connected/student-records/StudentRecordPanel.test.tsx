import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StudentRecordPanel } from './StudentRecordPanel';
import { deferred, record } from './test-fixtures';
import type { ListResult, StudentRecordItem } from '../../api/types';
const mock = vi.hoisted(() => ({ list: vi.fn(), review: vi.fn(), source: vi.fn(), delete: vi.fn(), create: vi.fn(), update: vi.fn(), saveAI: vi.fn() }));
vi.mock('../../api/students', () => ({ listStudentRecords: mock.list, reviewStudentRecord: mock.review, getStudentRecordSource: mock.source, deleteStudentRecord: mock.delete, createStudentRecord: mock.create, updateStudentRecord: mock.update }));
vi.mock('../save-student-record', () => ({ createStudentRecordSaver: () => mock.saveAI }));
beforeEach(() => { sessionStorage.clear(); vi.resetAllMocks(); mock.list.mockResolvedValue({ items: [record()], total: 1 }); });
afterEach(() => vi.unstubAllGlobals());
const mount = () => render(<StudentRecordPanel teacherId="teacher-a" studentId="s1" />);
describe('complete formal record panel', () => {
  it('keeps a saved AI record locked when list refresh fails and retries the read without another write', async () => {
    mock.list.mockResolvedValueOnce({ items: [], total: 0 });
    const saved = record({ summary: '自动分类的课堂观察', category: 'lesson_observation' });
    mock.saveAI.mockResolvedValue(saved);
    mount(); await screen.findByText('暂无已保存记录');
    fireEvent.click(screen.getByRole('button', { name: '新增教学记录' }));
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('记录内容'), { target: { value: '自动分类的课堂观察' } });
    mock.list.mockRejectedValueOnce(new Error('核对读取中断'));
    fireEvent.click(screen.getByRole('button', { name: '整理记录' }));
    await screen.findByText('记录已保存，列表刷新失败。请重试刷新。');
    expect(screen.getByLabelText('记录内容')).toBeDisabled();
    expect(mock.saveAI).toHaveBeenCalledTimes(1);
    expect(mock.create).not.toHaveBeenCalled();

    mock.list.mockResolvedValue({ items: [saved], total: 1 });
    const form = screen.getByRole('form', { name: '新增教学记录' });
    fireEvent.click(within(form).getByRole('button', { name: '刷新记录' }));
    await screen.findByText('教学记录已分类保存。');
    expect(screen.queryByRole('form', { name: '新增教学记录' })).not.toBeInTheDocument();
    expect(screen.getByText(saved.summary)).toBeInTheDocument();
    expect(mock.saveAI).toHaveBeenCalledTimes(1);
    expect(mock.create).not.toHaveBeenCalled();
  });
  it('uses business labels and keeps internal identifiers in optional trace details', async () => {
    mock.list.mockResolvedValue({ items: [record({ category: 'lesson_observation', structuredData: { observation: '自主检查步骤', captureEventId: 'capture-123', scheduleId: 'schedule-456', unknownSystemField: '技术内部值' } })], total: 1 });
    mount(); await screen.findByRole('article');
    expect(screen.getByText('2026年9月16日 09:00')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '课堂观察' })).toBeInTheDocument();
    expect(screen.getByText('观察内容')).toBeInTheDocument(); expect(screen.getByText('自主检查步骤')).toBeInTheDocument();
    expect(screen.getByText('来源材料编号：capture-123').closest('details')).not.toHaveAttribute('open');
    expect(screen.getByText('关联课程编号：schedule-456').closest('details')).not.toHaveAttribute('open');
    expect(screen.queryByText(/unknownSystemField|技术内部值/)).not.toBeInTheDocument();
  });
  it('reads more than one page and displays full content and exact version', async () => {
    const all = Array.from({ length: 125 }, (_, i) => record({ id: `r${i}`, summary: `完整记录 ${i}` }));
    mock.list.mockResolvedValueOnce({ items: all.slice(0, 100), total: 125 }).mockResolvedValueOnce({ items: all.slice(100), total: 125 });
    mount(); await screen.findByText('共 125 条记录 · 时间均为北京时间');
    expect(screen.getAllByRole('article')).toHaveLength(125);
    expect(mock.list.mock.calls).toEqual([['teacher-a', 's1', { page: 1, pageSize: 100 }], ['teacher-a', 's1', { page: 2, pageSize: 100 }]]);
    const last = within(screen.getAllByRole('article')[124]);
    expect(last.getByText('完整记录 124')).toBeInTheDocument();
    expect(last.getByText(`当前版本：${all[124].updatedAt}`)).toBeInTheDocument();
  });
  it('does not present partial results as complete when a later page fails, and can retry', async () => {
    mock.list.mockResolvedValueOnce({ items: [record()], total: 2 }).mockRejectedValueOnce(new Error('第二页失败'));
    mount(); await screen.findByText(/本次未能读取完整记录。第二页失败/);
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
    expect(screen.queryByText(/共 .* 条记录/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '刷新记录' }));
    await screen.findByText('共 1 条记录 · 时间均为北京时间');
  });
  it('stops repeated pages instead of looping or silently dropping records', async () => {
    mock.list.mockResolvedValue({ items: [record()], total: 2 }); mount();
    await screen.findByText(/记录顺序发生变化/); expect(mock.list).toHaveBeenCalledTimes(2);
  });
  it('disables old records when refresh fails and reloads when the parent token changes', async () => {
    const view = render(<StudentRecordPanel teacherId="teacher-a" studentId="s1" refreshToken={1} />);
    await screen.findByRole('article');
    mock.list.mockRejectedValueOnce(new Error('刷新失败'));
    view.rerender(<StudentRecordPanel teacherId="teacher-a" studentId="s1" refreshToken={2} />);
    await screen.findByText(/下方保留上次记录/);
    expect(screen.getByLabelText('调整分享范围')).toBeDisabled();
    mock.list.mockResolvedValue({ items: [record({ summary: '同页新增成功后刷新' })], total: 1 });
    view.rerender(<StudentRecordPanel teacherId="teacher-a" studentId="s1" refreshToken={3} />);
    await screen.findByText('同页新增成功后刷新');
  });
  it('isolates teacher and student scopes and ignores a former scope late response', async () => {
    const old = deferred<ListResult<StudentRecordItem>>(); mock.list.mockReturnValueOnce(old.promise);
    const view = mount();
    mock.list.mockResolvedValue({ items: [record({ teacherId: 'teacher-b', studentId: 's2', summary: '乙教师学生' })], total: 1 });
    view.rerender(<StudentRecordPanel teacherId="teacher-b" studentId="s2" />);
    await screen.findByText('乙教师学生');
    await act(async () => old.resolve({ items: [record({ summary: '甲教师旧响应' })], total: 1 }));
    expect(screen.queryByText('甲教师旧响应')).not.toBeInTheDocument();
  });
  it('rejects records from another owner', async () => {
    mock.list.mockResolvedValue({ items: [record({ teacherId: 'teacher-b' })], total: 1 }); mount();
    await screen.findByText(/记录归属不匹配/); expect(screen.queryByRole('article')).not.toBeInTheDocument();
  });
  it('explains deletion impact and retries an uncertain response with the same idempotency key', async () => {
    mock.list.mockResolvedValueOnce({ items: [record()], total: 1 }).mockResolvedValue({ items: [], total: 0 });
    mock.delete.mockRejectedValueOnce(new Error('连接中断')).mockResolvedValue({
      recordId: 'r1', studentId: 's1', redactedAt: '2026-09-16T04:00:00.000Z', redactedRecordIds: ['r1'], replayed: true,
    });
    const randomUUID = vi.fn(() => 'stable-delete-request-id');
    vi.stubGlobal('crypto', { randomUUID });
    mount(); await screen.findByRole('article');
    fireEvent.click(screen.getByRole('button', { name: '删除正式记录' }));
    const dialog = await screen.findByRole('alertdialog', { name: '确认删除正式记录' });
    expect(within(dialog).getByText(/此前保存的反馈报告仍保留生成时的依据/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '确认删除' }));
    await screen.findByRole('button', { name: '使用同一请求重试' });
    expect(within(dialog).getByText(/关闭窗口不会撤销已提交请求/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭并保留状态' }));
    fireEvent.click(screen.getByRole('button', { name: '删除正式记录' }));
    const reopenedDialog = await screen.findByRole('alertdialog', { name: '确认删除正式记录' });
    expect(within(reopenedDialog).getByRole('button', { name: '使用同一请求重试' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '使用同一请求重试' }));
    await screen.findByText(/正式记录已删除；本页已立即移除/);
    await waitFor(() => expect(screen.queryByRole('article')).not.toBeInTheDocument());
    expect(randomUUID).toHaveBeenCalledTimes(1);
    expect(mock.delete).toHaveBeenCalledTimes(2);
    expect(mock.delete.mock.calls[0][3].idempotencyKey).toBe('stable-delete-request-id');
    expect(mock.delete.mock.calls[1][3].idempotencyKey).toBe('stable-delete-request-id');
  });
  it('invalidates related student views even when the local record reload fails after deletion', async () => {
    mock.list.mockResolvedValueOnce({ items: [record()], total: 1 }).mockRejectedValueOnce(new Error('列表服务暂不可用'));
    mock.delete.mockResolvedValue({
      recordId: 'r1', studentId: 's1', redactedAt: '2026-09-16T04:00:00.000Z', redactedRecordIds: ['r1'], replayed: false,
    });
    const onRecordsChanged = vi.fn().mockResolvedValue(undefined);
    render(<StudentRecordPanel teacherId="teacher-a" studentId="s1" onRecordsChanged={onRecordsChanged} />);
    await screen.findByRole('article');
    fireEvent.click(screen.getByRole('button', { name: '删除正式记录' }));
    const dialog = await screen.findByRole('alertdialog', { name: '确认删除正式记录' });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认删除' }));

    await screen.findByText(/删除已完成，但列表暂未重新读取/);
    expect(onRecordsChanged).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
  });
});

describe('source originals', () => {
  it('separates full original text from saved content and reloads source on record refresh', async () => {
    mock.source.mockResolvedValue({ recordId: 'r1', state: 'available', source: { id: 'source1', sourceType: 'text', captureStatus: 'captured', rawText: '来源原文完整\n家长转述而非教师观察。', occurredAt: record().occurredAt, updatedAt: record().updatedAt } });
    mount(); fireEvent.click(await screen.findByRole('button', { name: '查看来源原文' }));
    expect(await screen.findByText(/来源原文完整/)).toHaveTextContent('家长转述而非教师观察。');
    mock.source.mockResolvedValue({ recordId: 'r1', state: 'deleted', source: { id: 'source1', sourceType: 'text', captureStatus: 'deleted', rawText: '不应泄露的缓存', occurredAt: record().occurredAt, updatedAt: record().updatedAt } });
    fireEvent.click(screen.getByRole('button', { name: '刷新记录' }));
    await screen.findByText(/来源材料已删除/);
    expect(screen.queryByText(/来源原文完整/)).not.toBeInTheDocument(); expect(screen.queryByText('不应泄露的缓存')).not.toBeInTheDocument();
    expect(screen.getByText(/教师核对后的完整记录/)).toBeInTheDocument();
    expect(screen.getByText(/来源类型：文本材料/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '收起来源原文' }));
    expect(screen.getByText('来源状态：原件已删除')).toBeInTheDocument();
  });
  it('distinguishes unavailable source from network failure with retry', async () => {
    mock.source.mockRejectedValueOnce(new Error('来源断网')).mockResolvedValue({ recordId: 'r1', state: 'unavailable', source: null });
    mount(); fireEvent.click(await screen.findByRole('button', { name: '查看来源原文' }));
    await screen.findByText(/来源读取失败：来源断网/);
    fireEvent.click(screen.getByRole('button', { name: '重试读取来源' }));
    await screen.findByText('来源当前不可用，不能核对原文。');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
  it('ignores a source response from the previous student', async () => {
    const late = deferred<unknown>(); mock.source.mockReturnValueOnce(late.promise);
    const view = mount(); fireEvent.click(await screen.findByRole('button', { name: '查看来源原文' }));
    mock.list.mockResolvedValue({ items: [record({ studentId: 's2', sourceRecordId: null })], total: 1 });
    view.rerender(<StudentRecordPanel teacherId="teacher-a" studentId="s2" />);
    await screen.findByText('来源：无关联来源材料');
    await act(async () => late.resolve({ recordId: 'r1', state: 'available', source: { id: 'source1', rawText: '旧学生隐私' } }));
    expect(screen.queryByText('旧学生隐私')).not.toBeInTheDocument();
    await waitFor(() => expect(mock.source).toHaveBeenCalledTimes(1));
  });
});
