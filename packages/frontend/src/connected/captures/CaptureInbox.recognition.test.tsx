import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CaptureInbox } from './CaptureInbox';

const api = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), recognition: vi.fn(), start: vi.fn() }));
vi.mock('../../api/captures', () => ({ listCaptures: api.list, getCapture: api.get }));
vi.mock('../../api/materials', () => ({
  materialDownloadUrl: (id: string) => '/api/v1/materials/' + id + '/file',
  getMaterialRecognition: api.recognition,
  startMaterialRecognition: api.start,
}));
vi.mock('./CandidateCard', () => ({ CandidateCard: () => null }));
vi.mock('./MaterialUpload', () => ({ MaterialUpload: () => null }));

const candidate = {
  id: 'candidate-1', candidateType: 'verbatim_note' as const, payload: { text: '' }, originalPayload: { text: '' },
  reviewStatus: 'pending' as const, version: 1, confidence: null, confirmedRecord: null,
};
function record(sourceType: 'image' | 'audio', materialStatus: 'available' | 'deleted' | 'unavailable' = 'available') {
  return {
    id: 'capture-1', sourceType, sourceChannel: 'web' as const, mediaAssetIds: ['asset-1'],
    materialStatus, rawText: '', occurredAt: '2026-10-02T00:00:00Z',
    createdAt: '2026-10-02T00:00:00Z', task: { id: 'task-1', status: 'waiting_input', processorVersion: 'manual-v1' },
    candidate, candidates: [candidate],
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  api.list.mockResolvedValue({ items: [record('image')], nextCursor: null });
  api.get.mockImplementation(async () => record('image'));
  api.recognition.mockResolvedValue({
    assetId: 'asset-1', mediaType: 'image', originalRetentionStatus: 'available',
    ocrStatus: 'none', ocrText: null, ocrConfidence: null,
  });
});

describe('recognition entry in the material inbox', () => {
  it('shows independent image recognition only after opening an image capture', async () => {
    render(<CaptureInbox teacherId="teacher-a" students={[]} />);
    expect(api.recognition).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: /图片材料/ }));
    expect(await screen.findByRole('button', { name: '识别这张图片' })).toBeInTheDocument();
    expect(screen.getByText(/不会自动写入学生档案/)).toBeInTheDocument();
  });

  it('shows saved recognition for an expired original while hiding download and new submission', async () => {
    api.list.mockResolvedValue({ items: [record('image', 'deleted')], nextCursor: null });
    api.get.mockImplementation(async () => record('image', 'deleted'));
    api.recognition.mockResolvedValue({
      assetId: 'asset-1', mediaType: 'image', originalRetentionStatus: 'deleted',
      ocrStatus: 'completed', ocrText: '保留的识别文字', ocrConfidence: 0.8,
    });
    render(<CaptureInbox teacherId="teacher-a" students={[]} />);
    fireEvent.click(await screen.findByRole('button', { name: /图片材料/ }));
    expect(await screen.findByLabelText('图片 1识别结果')).toHaveTextContent('保留的识别文字');
    expect(screen.getByText(/原件已删除/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /下载图片原件/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /识别这张图片|重试识别/ })).not.toBeInTheDocument();
    expect(api.start).not.toHaveBeenCalled();
  });
  it('explains that audio recognition is unavailable without creating an OCR request', async () => {
    api.list.mockResolvedValue({ items: [record('audio')], nextCursor: null });
    api.get.mockImplementation(async () => record('audio'));
    render(<CaptureInbox teacherId="teacher-a" students={[]} />);
    fireEvent.click(await screen.findByRole('button', { name: /音频材料/ }));
    expect(await screen.findByText(/音频识别目前暂不可用/)).toBeInTheDocument();
    expect(api.recognition).not.toHaveBeenCalled();
    expect(api.start).not.toHaveBeenCalled();
  });
});