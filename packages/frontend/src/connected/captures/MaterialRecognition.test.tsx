import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MaterialRecognition } from './MaterialRecognition';

const api = vi.hoisted(() => ({ get: vi.fn(), start: vi.fn() }));
vi.mock('../../api/materials', () => ({
  getMaterialRecognition: api.get,
  startMaterialRecognition: api.start,
}));

const available = {
  assetId: 'asset-image-1', mediaType: 'image' as const, originalRetentionStatus: 'available' as const,
  ocrStatus: 'none' as const, ocrText: null, ocrConfidence: null,
};

beforeEach(() => {
  vi.resetAllMocks();
  api.get.mockResolvedValue(available);
  api.start.mockResolvedValue({ jobId: 'job-1', assetId: available.assetId, ocrStatus: 'pending' });
});
afterEach(() => vi.useRealTimers());

describe('per-image recognition review', () => {
  it('restores status on entry without automatically submitting recognition', async () => {
    render(<MaterialRecognition assetId={available.assetId} label="图片 1" />);
    await screen.findByText('未开始');
    expect(api.get).toHaveBeenCalledWith(available.assetId);
    expect(api.start).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '识别这张图片' })).toBeEnabled();
  });

  it('keeps polling through repeated pending states and stops on completion without another job', async () => {
    vi.useFakeTimers();
    const pending = { ...available, ocrStatus: 'pending' };
    api.get.mockResolvedValueOnce(pending).mockResolvedValueOnce(pending)
      .mockResolvedValue({ ...available, ocrStatus: 'completed', ocrText: '耗时识别完成后的文字' });
    render(<MaterialRecognition assetId={available.assetId} label="图片 1" />);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getByText('识别处理中')).toBeInTheDocument();
    expect(api.start).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(api.start).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1800); });
    expect(api.get).toHaveBeenCalledTimes(3);
    expect(screen.getByLabelText('图片 1识别结果')).toHaveTextContent('耗时识别完成后的文字');
    await act(async () => { await vi.advanceTimersByTimeAsync(18000); });
    expect(api.get).toHaveBeenCalledTimes(3);
    expect(api.start).not.toHaveBeenCalled();
  });

  it('keeps completed text manual and copies it without changing the candidate', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    api.get.mockResolvedValue({ ...available, ocrStatus: 'completed', ocrText: '识别出的课堂文字' });
    render(<MaterialRecognition assetId={available.assetId} label="图片 1" />);
    expect(await screen.findByLabelText('图片 1识别结果')).toHaveTextContent('识别出的课堂文字');
    expect(screen.getByText(/不会自动写入学生档案/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '复制识别文字' }));
    expect(writeText).toHaveBeenCalledWith('识别出的课堂文字');
    expect(await screen.findByText(/识别文字已复制/)).toBeInTheDocument();
    expect(api.start).not.toHaveBeenCalled();
  });

  it('allows an explicit retry after failure', async () => {
    api.get.mockResolvedValueOnce({ ...available, ocrStatus: 'failed' })
      .mockResolvedValueOnce({ ...available, ocrStatus: 'pending' });
    render(<MaterialRecognition assetId={available.assetId} label="图片 1" />);
    await screen.findByText('识别失败');
    fireEvent.click(screen.getByRole('button', { name: '重试识别' }));
    await screen.findByText('识别处理中');
    expect(api.start).toHaveBeenCalledTimes(1);
  });

  it('shows saved recognition after original expiry and prevents a new job', async () => {
    api.get.mockResolvedValue({ ...available, originalRetentionStatus: 'deleted', ocrStatus: 'completed', ocrText: '已保存的识别文字' });
    render(<MaterialRecognition assetId={available.assetId} label="图片 1" />);
    expect(await screen.findByLabelText('图片 1识别结果')).toHaveTextContent('已保存的识别文字');
    expect(screen.getByText(/原件已删除/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /识别这张图片|重试识别/ })).not.toBeInTheDocument();
    expect(api.start).not.toHaveBeenCalled();
  });
});
