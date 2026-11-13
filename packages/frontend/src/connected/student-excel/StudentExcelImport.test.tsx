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
    const onImported = vi.fn().mockResolvedValue(undefined);
    render(<StudentExcelImport teacherId="fake-teacher" onImported={onImported} />);
    fireEvent.change(screen.getByLabelText('选择 Excel 学生表格'), { target: { files: [new File(['fake'], 'students.xlsx')] } });
    await waitFor(() => expect(onImported).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/已新增 1 位学生/)).toBeInTheDocument();
    expect(screen.getByText(/联系方式/)).toBeInTheDocument();
    expect(screen.getByText(/表格课时余额无效或与流水不一致/)).toBeInTheDocument();
    expect(workspaceCommand).toHaveBeenCalledWith('student-excel-import', expect.objectContaining({ rows: [expect.objectContaining({ name: '小甲', payment: expect.objectContaining({ amount: 2000, lessonCount: 10 }), lesson: expect.objectContaining({ day: '2026-01-03', deduction: 1 }), balance: 8 })] }));
  });
});
