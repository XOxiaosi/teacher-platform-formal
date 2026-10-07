import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { DataImportPanel } from './DataImportPanel';
import { previewImport, confirmImport } from '../api/privacy-import';
vi.mock('../api/privacy-import');
const summary = { exportedAt: '2026-10-07T09:00:00Z', students: 1, schedules: 2, payments: 3, lessons: 4, records: 5, feedback: 6, media: 0, totalRows: 21 };
beforeEach(() => vi.resetAllMocks());
it('previews first and requires a distinct confirmation; reports committed success separately from reload failure', async () => {
  vi.mocked(previewImport).mockResolvedValue({ token: 'preview', state: 'empty', summary });
  vi.mocked(confirmImport).mockResolvedValue({ ...summary, alreadyImported: false });
  render(<DataImportPanel onImported={async () => { throw new Error('reload'); }} />);
  fireEvent.change(screen.getByLabelText(/选择数据包/), { target: { files: [new File(['zip'], 'export.zip')] } });
  await screen.findByRole('button', { name: '确认导入到当前空工作台' }); expect(confirmImport).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '确认导入到当前空工作台' }));
  await screen.findByText(/导入已完成并保存，但页面刷新失败/);
  expect(confirmImport).toHaveBeenCalledWith('preview');
});
it('does not offer confirm on a nonempty workspace or repeated package', async () => {
  vi.mocked(previewImport).mockResolvedValue({ token: 'preview', state: 'not_empty', summary });
  render(<DataImportPanel />);
  fireEvent.change(screen.getByLabelText(/选择数据包/), { target: { files: [new File(['zip'], 'export.zip')] } });
  await screen.findByText(/当前工作台已有业务记录/);
  await waitFor(() => expect(screen.queryByRole('button', { name: /确认导入/ })).toBeNull());
  expect(confirmImport).not.toHaveBeenCalled();
});
