import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as usageCostApi from '../api/adminUsageCostReport';
import type { AdminUsageCostReport } from '../api/adminUsageCostReport';
import { AdminUsageCostReport as Report } from './AdminUsageCostReport';

vi.mock('../api/adminUsageCostReport');

const metrics: AdminUsageCostReport['totals'] = {
  calls: 3, knownUsageCalls: 2, unresolvedCalls: 1, overrunCalls: 0,
  promptTokens: 120, completionTokens: 45, totalTokens: 165,
  estimatedCostMicroCny: 320_000, heldCostMicroCny: 80_000,
  failedExecutions: 1, cancelledExecutions: 0, unknownExecutions: 1,
};
const report: AdminUsageCostReport = {
  from: '2026-10-01T16:00:00.000Z', to: '2026-10-03T16:00:00.000Z', filters: {}, totals: metrics,
  byDay: [{ key: '2026-10-02', ...metrics }],
  byTeacher: [{ key: 'teacher-synthetic', ...metrics }],
  byChannel: [{ key: 'web', ...metrics }],
  byFunction: [{ key: 'students', ...metrics }],
  byTask: [{ taskId: 'task-synthetic', teacherId: 'teacher-synthetic', channel: 'web', functionCategory: 'students', ...metrics }],
  otherOperatingCosts: { status: 'unregistered', amountMicroCny: null },
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(usageCostApi.getAdminUsageCostReport).mockResolvedValue(report);
});

describe('AdminUsageCostReport', () => {
  it('renders estimated and held amounts separately, multi-call task totals, and unregistered operational cost', async () => {
    render(<Report />);
    expect(await screen.findByText('逐次调用用量与估算费用')).toBeInTheDocument();
    expect(screen.getAllByText('¥0.32').length).toBeGreaterThan(0);
    expect(screen.getAllByText('¥0.08').length).toBeGreaterThan(0);
    expect(screen.getByText('task-synthetic')).toBeInTheDocument();
    expect(screen.getAllByText(/其他运营成本：未登记/).length).toBe(1);
    expect(screen.getByText(/费用为费率估算/)).toBeInTheDocument();
  });

  it('applies date, teacher, channel, and function filters as one report request', async () => {
    render(<Report />);
    await screen.findByText('task-synthetic');
    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2026-09-01' } });
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2026-09-30' } });
    fireEvent.change(screen.getByLabelText('用量报表教师 ID'), { target: { value: 'teacher-42' } });
    fireEvent.change(screen.getByLabelText('渠道筛选'), { target: { value: 'wechat' } });
    fireEvent.change(screen.getByLabelText('功能筛选'), { target: { value: 'feedback' } });
    fireEvent.click(screen.getByRole('button', { name: '应用筛选' }));
    await waitFor(() => expect(usageCostApi.getAdminUsageCostReport).toHaveBeenCalledTimes(2));
    expect(vi.mocked(usageCostApi.getAdminUsageCostReport).mock.calls.at(-1)?.[0]).toEqual({
      from: '2026-08-31T16:00:00.000Z', to: '2026-09-30T16:00:00.000Z',
      teacherId: 'teacher-42', channel: 'wechat', functionCategory: 'feedback',
    });
  });

  it('filters and labels every persisted materials and teacher function category', async () => {
    vi.mocked(usageCostApi.getAdminUsageCostReport).mockResolvedValue({
      ...report,
      byFunction: ['materials', 'material_ocr', 'teacher'].map(key => ({ key, ...metrics })),
    });
    render(<Report />);
    await screen.findByText('task-synthetic');

    const functionBreakdown = screen.getByRole('heading', { name: '按功能' }).parentElement!;
    expect(within(functionBreakdown).getByText('材料工具')).toBeInTheDocument();
    expect(within(functionBreakdown).getByText('材料识别')).toBeInTheDocument();
    expect(within(functionBreakdown).getByText('教学偏好')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '材料工具' })).toHaveValue('materials');
    expect(screen.getByRole('option', { name: '材料识别' })).toHaveValue('material_ocr');
    expect(screen.getByRole('option', { name: '教学偏好' })).toHaveValue('teacher');

    fireEvent.change(screen.getByLabelText('功能筛选'), { target: { value: 'material_ocr' } });
    fireEvent.click(screen.getByRole('button', { name: '应用筛选' }));
    await waitFor(() => expect(usageCostApi.getAdminUsageCostReport).toHaveBeenCalledTimes(2));
    expect(vi.mocked(usageCostApi.getAdminUsageCostReport).mock.calls.at(-1)?.[0].functionCategory).toBe('material_ocr');
  });

  it('ignores an older response that finishes after newer filters are applied', async () => {
    const pending = new Map<string, (value: AdminUsageCostReport) => void>();
    vi.mocked(usageCostApi.getAdminUsageCostReport).mockImplementation(params => new Promise(resolve => {
      pending.set(params.channel ?? 'all', resolve);
    }));
    render(<Report />);
    await waitFor(() => expect(pending.has('all')).toBe(true));
    fireEvent.change(screen.getByLabelText('渠道筛选'), { target: { value: 'wechat' } });
    fireEvent.click(screen.getByRole('button', { name: '应用筛选' }));
    await waitFor(() => expect(pending.has('wechat')).toBe(true));
    const newest = { ...report, totals: { ...metrics, calls: 2 } };
    const oldest = { ...report, totals: { ...metrics, calls: 99 } };
    pending.get('wechat')!(newest);
    await screen.findByText('task-synthetic');
    const totalCalls = screen.getByText('模型调用').parentElement!;
    await waitFor(() => expect(totalCalls).toHaveTextContent('2'));
    pending.get('all')!(oldest);
    await waitFor(() => expect(totalCalls).not.toHaveTextContent('99'));
    expect(totalCalls).toHaveTextContent('2');
  });

  it('shows request failure and retries without presenting stale totals as current', async () => {
    vi.mocked(usageCostApi.getAdminUsageCostReport).mockRejectedValueOnce(new Error('服务暂不可用'))
      .mockResolvedValueOnce(report);
    render(<Report />);
    expect(await screen.findByRole('alert')).toHaveTextContent('服务暂不可用');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('task-synthetic')).toBeInTheDocument();
    expect(usageCostApi.getAdminUsageCostReport).toHaveBeenCalledTimes(2);
  });
});
