import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TeacherUsage } from './TeacherUsage';
import { getUsageSummary } from '../api/providerConfigs';

vi.mock('../app/teacher-context', () => ({ useAuth: () => ({ teacherId: 'teacher-only' }) }));
vi.mock('../api/providerConfigs', () => ({ getUsageSummary: vi.fn() }));
const summary = {
  from: '2026-09-01T00:00:00Z', to: '2026-10-01T00:00:00Z',
  totals: { promptTokens: 0, completionTokens: 0, totalTokens: 0, requests: 1 }, byProvider: [],
  quality: { reportedRequests: 0, estimatedRequests: 0, unknownRequests: 1, unclassifiedRequests: 0,
    failedRequests: 0, cancelledRequests: 0, unsettledRequests: 1, syntheticRequests: 0 },
};
beforeEach(() => { vi.clearAllMocks(); vi.mocked(getUsageSummary).mockResolvedValue(summary); });
describe('teacher usage', () => {
  it('displays missing provider usage as incomplete instead of free or unlimited', async () => {
    render(<TeacherUsage />);
    expect(await screen.findByText(/当前数字可能不完整/)).toBeInTheDocument();
    expect(screen.getByText(/结果待核对 1 次/)).toBeInTheDocument();
    expect(getUsageSummary).toHaveBeenCalledWith('teacher-only', expect.any(String), expect.any(String));
    expect(screen.queryByText(/无限额度|费用为零/)).not.toBeInTheDocument();
  });
  it('keeps query failure visible and supports retry without inventing statistics', async () => {
    vi.mocked(getUsageSummary).mockRejectedValueOnce(new Error('network'));
    render(<TeacherUsage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('暂时无法读取用量');
    expect(screen.queryByText(/请求记录/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '刷新用量' }));
    await waitFor(() => expect(screen.getByText(/请求记录 1 次/)).toBeInTheDocument());
  });
});
