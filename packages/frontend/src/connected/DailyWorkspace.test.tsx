import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DailyWorkspace } from './DailyWorkspace';
import { getDailyWorkspace, saveDailyNote, saveLinkedMemo, type DailyWorkspace as DailyWorkspaceData } from '../api/daily-workspace';
import { createDemoData } from '../preview/data';
vi.mock('../api/daily-workspace', () => ({ getDailyWorkspace: vi.fn(), saveDailyNote: vi.fn(), saveLinkedMemo: vi.fn() }));
const data = { ...createDemoData(), businessDate: '2026-10-02' };
const state: DailyWorkspaceData = { date: data.businessDate, records: [], memos: [], note: null, savedDates: [] };
beforeEach(() => { vi.resetAllMocks(); vi.mocked(getDailyWorkspace).mockResolvedValue(state); vi.mocked(saveDailyNote).mockResolvedValue({} as never); vi.mocked(saveLinkedMemo).mockResolvedValue({} as never); });
const setup = () => render(<DailyWorkspace teacherId="teacher-1" data={data} onChanged={vi.fn().mockResolvedValue(undefined)} />);
describe('memo and daily review workspace', () => {
  it('persists reflections separately from plans with a Beijing follow-up time and refreshes readback', async () => {
    setup(); await screen.findByRole('button', { name: '保存每日复盘' });
    fireEvent.change(screen.getByLabelText('当天复盘'), { target: { value: '当天已核对课堂记录' } }); fireEvent.change(screen.getByLabelText('下一步行动'), { target: { value: '下次复查作业' } });
    fireEvent.change(screen.getByLabelText('跟进时间（可选，北京时间）'), { target: { value: '2026-10-03T18:20' } });
    vi.mocked(getDailyWorkspace).mockResolvedValue({ ...state, note: { id: 'note', updatedAt: '2026-10-02T12:00:00Z', reflection: '当天已核对课堂记录', nextAction: '下次复查作业', followUpAt: '2026-10-03T10:20:00Z' }, savedDates: [state.date] });
    fireEvent.click(screen.getByRole('button', { name: '保存每日复盘' }));
    await waitFor(() => expect(saveDailyNote).toHaveBeenCalledWith('teacher-1', expect.objectContaining({ date: state.date, expectedUpdatedAt: null, reflection: '当天已核对课堂记录', nextAction: '下次复查作业', followUpAt: '2026-10-03T10:20:00.000Z', clientRequestId: expect.any(String) })));
    expect(await screen.findByText('已保存，可在以后再次查看。')).toBeInTheDocument(); expect(screen.getByLabelText('下一步行动')).toHaveValue('下次复查作业');
  });
  it('preserves a conflicting review and does not show a false saved state', async () => {
    vi.mocked(saveDailyNote).mockRejectedValue(new Error('回顾已变化，请刷新')); setup(); await screen.findByRole('button', { name: '保存每日复盘' });
    fireEvent.change(screen.getByLabelText('当天复盘'), { target: { value: '需要保留的复盘' } }); fireEvent.click(screen.getByRole('button', { name: '保存每日复盘' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('回顾已变化'); expect(screen.getByLabelText('当天复盘')).toHaveValue('需要保留的复盘'); expect(screen.queryByText('已保存，可在以后再次查看。')).not.toBeInTheDocument();
  });
  it('creates a linked memo with explicit completion state and a follow-up time', async () => {
    setup(); await screen.findByRole('button', { name: '新增备忘' }); fireEvent.click(screen.getByRole('button', { name: '新增备忘' }));
    fireEvent.change(screen.getByLabelText('备忘标题'), { target: { value: '核对作业' } }); fireEvent.change(screen.getByLabelText('备忘内容'), { target: { value: '下节课核对订正' } });
    fireEvent.change(screen.getByLabelText('关联学生'), { target: { value: 's1' } }); fireEvent.change(screen.getByLabelText('关联课程'), { target: { value: 'sc1' } });
    fireEvent.change(screen.getByLabelText('备忘跟进时间（北京时间）'), { target: { value: '2026-10-03T18:20' } }); fireEvent.click(screen.getByLabelText('已完成'));
    fireEvent.click(screen.getByRole('button', { name: '保存备忘' }));
    await waitFor(() => expect(saveLinkedMemo).toHaveBeenCalledWith('teacher-1', expect.objectContaining({ title: '核对作业', content: '下节课核对订正', studentId: 's1', scheduleId: 'sc1', done: true, dueAt: '2026-10-03T10:20:00.000Z' })));
  });
  it('reads older saved dates without showing a late response for the prior selected date', async () => {
    let complete!: (value: DailyWorkspaceData) => void;
    vi.mocked(getDailyWorkspace).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; })).mockResolvedValueOnce({ ...state, date: '2026-10-01', note: { id: 'past', updatedAt: '2026-10-01T10:00:00Z', reflection: '昨天的回顾', nextAction: '', followUpAt: null }, savedDates: ['2026-10-01'] });
    setup(); fireEvent.change(screen.getByLabelText('回顾日期（北京时间）'), { target: { value: '2026-10-01' } });
    await screen.findByDisplayValue('昨天的回顾'); complete({ ...state, note: { id: 'today', updatedAt: '2026-10-02T10:00:00Z', reflection: '不能串入旧日期', nextAction: '', followUpAt: null } });
    await waitFor(() => expect(screen.getByLabelText('当天复盘')).toHaveValue('昨天的回顾'));
  });
  it('does not reload the old date when its save completes after switching dates', async () => {
    let complete!: () => void;
    vi.mocked(saveDailyNote).mockImplementation(() => new Promise(resolve => { complete = () => resolve({} as never); }));
    vi.mocked(getDailyWorkspace).mockImplementation(async (_teacherId, date) => ({ ...state, date,
      note: date === '2026-10-01' ? { id: 'past', updatedAt: '2026-10-01T10:00:00Z', reflection: '昨天的回顾', nextAction: '', followUpAt: null } : null }));
    setup(); await screen.findByRole('button', { name: '保存每日复盘' });
    fireEvent.change(screen.getByLabelText('当天复盘'), { target: { value: '今天保存中的回顾' } }); fireEvent.click(screen.getByRole('button', { name: '保存每日复盘' }));
    fireEvent.change(screen.getByLabelText('回顾日期（北京时间）'), { target: { value: '2026-10-01' } }); await screen.findByDisplayValue('昨天的回顾');
    await act(async () => { complete(); });
    expect(screen.getByLabelText('当天复盘')).toHaveValue('昨天的回顾');
    expect(getDailyWorkspace).toHaveBeenCalledTimes(2); expect(screen.queryByText('已保存，可在以后再次查看。')).not.toBeInTheDocument();
  });
});
