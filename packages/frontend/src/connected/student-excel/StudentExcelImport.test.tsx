import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StudentExcelImport } from './StudentExcelImport';
import readXlsxFile from 'read-excel-file/browser';
import { recognizeColumns } from './recognize';
import { workspaceCommand } from '../workspace-api';

vi.mock('read-excel-file/browser', () => ({ default: vi.fn() }));
vi.mock('./recognize', () => ({ recognizeColumns: vi.fn() }));
vi.mock('../workspace-api', () => ({ workspaceCommand: vi.fn() }));

beforeEach(() => { vi.resetAllMocks(); });
describe('Excel 导入入口', () => {
  it('导入学生及明确的缴费和课次，并提示余额冲突和未导入的列', async () => {
    vi.mocked(readXlsxFile).mockResolvedValue([{ sheet: '合成名单', data: [
      ['姓名', '年级', '缴费金额', '购买课时', '缴费日期', '上课日期', '开始时间', '结束时间', '课程形式', '出勤状态', '扣课', '剩余课时', '联系方式'],
      ['小甲', '高一', 2000, 10, '2026-01-02', '2026-01-03', '09:00', '10:00', '一对一', '出勤', 1, 8, '假电话'],
    ] }] as never);
    vi.mocked(recognizeColumns).mockResolvedValue({ headerRow: 0, columns: { name: 0, grade: 1, paymentAmount: 2, purchasedLessons: 3, paidDate: 4, lessonDate: 5, lessonStart: 6, lessonEnd: 7, lessonFormat: 8, lessonStatus: 9, lessonDeduction: 10, balance: 11 } });
    vi.mocked(workspaceCommand).mockResolvedValue([{ row: 2, status: 'created', payment: 'created', lesson: 'created', balance: 'mismatch' }]);
    const onImported = vi.fn().mockResolvedValue(undefined); const onBusyChange = vi.fn(); const onViewStudents = vi.fn();
    render(<StudentExcelImport teacherId="fake-teacher" onImported={onImported} onBusyChange={onBusyChange} onViewStudents={onViewStudents} />);
    fireEvent.change(screen.getByLabelText('选择 Excel 学生表格'), { target: { files: [new File(['fake'], 'students.xlsx')] } });
    await waitFor(() => expect(onImported).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/已新增 1 位学生/)).toBeInTheDocument();
    expect(screen.getByText(/联系方式/)).toBeInTheDocument();
    expect(screen.getByText(/表格课时余额无效或与流水不一致/)).toBeInTheDocument();
    await waitFor(() => expect(onBusyChange).toHaveBeenLastCalledWith(false));
    expect(onBusyChange).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByRole('link', { name: '查看学生名单' }));
    expect(onViewStudents).toHaveBeenCalledTimes(1);
    expect(workspaceCommand).toHaveBeenCalledWith('student-excel-import', expect.objectContaining({ rows: [expect.objectContaining({ name: '小甲', payment: expect.objectContaining({ amount: 2000, lessonCount: 10 }), lesson: expect.objectContaining({ day: '2026-01-03', deduction: 1 }), balance: 8 })] }));
  });
  it('分批时把相同小班的成员放入同一批', async () => {
    const headers = ['姓名', '日期', '开始', '结束', '形式', '出勤', '扣课'];
    const group = (name: string) => [name, '2026-01-03', '14:00', '15:00', '小班', '出勤', 1];
    const rows = [group('小班甲'), ...Array.from({ length: 10 }, (_, index) => [`学生${index}`]), group('小班乙')];
    vi.mocked(readXlsxFile).mockResolvedValue([{ sheet: '合成名单', data: [headers, ...rows] }] as never);
    vi.mocked(recognizeColumns).mockResolvedValue({ headerRow: 0, columns: { name: 0, lessonDate: 1, lessonStart: 2, lessonEnd: 3, lessonFormat: 4, lessonStatus: 5, lessonDeduction: 6 } });
    vi.mocked(workspaceCommand).mockImplementation(async (_operation, body) => (body as { rows: { row: number }[] }).rows.map(row => ({ row: row.row, status: 'created' })));
    const onImported = vi.fn().mockResolvedValue(undefined);
    render(<StudentExcelImport teacherId="fake-teacher" onImported={onImported} />);
    fireEvent.change(screen.getByLabelText('选择 Excel 学生表格'), { target: { files: [new File(['fake'], 'students.xlsx')] } });
    await waitFor(() => expect(onImported).toHaveBeenCalledTimes(1));
    const batches = vi.mocked(workspaceCommand).mock.calls.map(call => (call[1] as { rows: { name: string }[] }).rows.map(row => row.name));
    expect(batches.some(batch => batch.includes('小班甲') && batch.includes('小班乙'))).toBe(true);
  });
  it('小班有表内同名时不为其余成员创建不完整课次', async () => {
    const headers = ['姓名', '日期', '开始', '结束', '形式', '出勤', '扣课'];
    const group = (name: string) => [name, '2026-01-03', '14:00', '15:00', '小班', '出勤', 1];
    vi.mocked(readXlsxFile).mockResolvedValue([{ sheet: '合成名单', data: [headers, group('同名'), group('同名'), group('小甲'), group('小乙')] }] as never);
    vi.mocked(recognizeColumns).mockResolvedValue({ headerRow: 0, columns: { name: 0, lessonDate: 1, lessonStart: 2, lessonEnd: 3, lessonFormat: 4, lessonStatus: 5, lessonDeduction: 6 } });
    vi.mocked(workspaceCommand).mockImplementation(async (_operation, body) => (body as { rows: { row: number }[] }).rows.map(row => ({ row: row.row, status: 'created' })));
    const onImported = vi.fn().mockResolvedValue(undefined);
    render(<StudentExcelImport teacherId="fake-teacher" onImported={onImported} />);
    fireEvent.change(screen.getByLabelText('选择 Excel 学生表格'), { target: { files: [new File(['fake'], 'students.xlsx')] } });
    await waitFor(() => expect(onImported).toHaveBeenCalledTimes(1));
    const rows = (vi.mocked(workspaceCommand).mock.calls[0][1] as { rows: { lesson?: unknown }[] }).rows;
    expect(rows).toHaveLength(2); expect(rows.every(row => row.lesson === undefined)).toBe(true);
    expect(screen.getAllByText(/小班成员无法完整确认/)).toHaveLength(2);
  });
});
