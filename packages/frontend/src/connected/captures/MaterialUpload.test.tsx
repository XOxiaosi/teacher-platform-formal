import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MaterialUpload } from './MaterialUpload';
import { ApiError } from '../../api/client';
const api = vi.hoisted(() => ({ upload: vi.fn(), capture: vi.fn(), conversation: vi.fn() }));
vi.mock('../../api/materials', () => ({ uploadMaterial: api.upload, createMaterialCapture: api.capture }));
vi.mock('../../api/teaching-tasks', () => ({ createTeachingConversation: api.conversation }));
function file(name: string) {
  const value = new File(['original'], name);
  Object.defineProperty(value, 'slice', { value: () => ({ arrayBuffer: async () => new ArrayBuffer(8) }) });
  return value;
}
async function select(files: File[]) {
  fireEvent.change(screen.getByLabelText('选择图片或音频'), { target: { files } });
  await waitFor(() => expect(screen.getByLabelText('选择图片或音频')).not.toBeDisabled());
}
beforeEach(() => {
  vi.resetAllMocks(); api.upload.mockImplementation(async (_file, mediaType, id) => ({ id, mediaType }));
  api.capture.mockResolvedValue({ capture: { id: 'capture-1' } }); api.conversation.mockResolvedValue({ id: 'shared-1' });
});
describe('formal material input', () => {
  it('retains supported files when another file is invalid and permits cancellation before submit', async () => {
    render(<MaterialUpload teacherId="teacher-a" />);
    fireEvent.click(screen.getByRole('button', { name: '图片与语音' }));
    await select([file('课堂.png'), file('资料.pdf'), file('补充.heic')]);
    expect(screen.getByText('课堂.png · 待提交')).toBeInTheDocument();
    expect(screen.getByText('补充.heic · 待提交')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('资料.pdf');
    fireEvent.click(screen.getByRole('button', { name: '取消所选材料' }));
    expect(screen.queryByText('课堂.png · 待提交')).not.toBeInTheDocument(); expect(api.upload).not.toHaveBeenCalled();
  });
  it('saves one media group and a shared conversation while truthfully indicating no recognition', async () => {
    const onSaved = vi.fn(); render(<MaterialUpload teacherId="teacher-a" inAssistant onSaved={onSaved} />);
    fireEvent.click(screen.getByRole('button', { name: '图片与语音' }));
    await select([file('课堂.png'), file('补充.jpg')]);
    fireEvent.change(screen.getByLabelText('补充说明（可选）'), { target: { value: '化名学生的课堂记录' } });
    fireEvent.click(screen.getByRole('button', { name: '提交材料' }));
    await screen.findByText(/图片材料已保存/);
    expect(api.upload).toHaveBeenCalledTimes(2);
    expect(api.capture).toHaveBeenCalledWith(expect.objectContaining({ assetIds: expect.any(Array), conversationId: 'shared-1', text: '化名学生的课堂记录' }));
    expect(onSaved).toHaveBeenCalledWith('shared-1');
  });
  it('keeps the same receipt id and uploaded originals after an uncertain group response', async () => {
    api.capture.mockRejectedValueOnce(new Error('回执未收到')).mockResolvedValueOnce({ capture: { id: 'capture-1' } });
    render(<MaterialUpload teacherId="teacher-a" />); fireEvent.click(screen.getByRole('button', { name: '图片与语音' }));
    await select([file('语音.wav')]); fireEvent.click(screen.getByRole('button', { name: '提交材料' }));
    await screen.findByText('回执未收到');
    expect(screen.getByLabelText('补充说明（可选）')).toBeDisabled();
    expect(screen.getByRole('button', { name: '取消所选材料' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '重试本次提交' })); await screen.findByText(/音频识别目前暂不可用/);
    expect(api.upload).toHaveBeenCalledTimes(1);
    expect(api.capture.mock.calls[0][0]).toEqual(api.capture.mock.calls[1][0]);
  });
  it('lets the teacher edit after a definite registration rejection without uploading again', async () => {
    api.capture.mockRejectedValueOnce(new ApiError({ code: 'INTERNAL_ERROR', message: 'request too large' }, 413));
    render(<MaterialUpload teacherId="teacher-a" />);
    fireEvent.click(screen.getByRole('button', { name: '图片与语音' }));
    await select([file('课堂.png')]);
    const description = screen.getByLabelText('补充说明（可选）');
    fireEvent.change(description, { target: { value: '较长的说明' } });
    fireEvent.click(screen.getByRole('button', { name: '提交材料' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('请缩短说明或分组提交');
    expect(description).toBeEnabled();
    fireEvent.change(description, { target: { value: '课堂笔记' } });
    fireEvent.click(screen.getByRole('button', { name: '提交材料' }));
    await screen.findByText(/图片材料已保存/);
    expect(api.upload).toHaveBeenCalledTimes(1);
    expect(api.capture.mock.calls[1][0]).toMatchObject({ assetIds: api.capture.mock.calls[0][0].assetIds, text: '课堂笔记' });
    expect(api.capture.mock.calls[1][0].clientRequestId).not.toBe(api.capture.mock.calls[0][0].clientRequestId);
  });
  it('rejects mixed image/audio and multiple audio without discarding the valid selection', async () => {
    render(<MaterialUpload teacherId="teacher-a" />); fireEvent.click(screen.getByRole('button', { name: '图片与语音' }));
    await select([file('第一段.mp3'), file('第二段.m4a'), file('图片.jpg')]);
    expect(screen.getByText('第一段.mp3 · 待提交')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('第二段.m4a');
    expect(screen.queryByText('第二段.m4a · 待提交')).not.toBeInTheDocument();
  });
  it('aborts a local upload on unmount and never creates a material group after account change', async () => {
    let resolve!: (asset: { id: string }) => void;
    api.upload.mockImplementation(() => new Promise(done => { resolve = done; }));
    const view = render(<MaterialUpload teacherId="teacher-a" />); fireEvent.click(screen.getByRole('button', { name: '图片与语音' }));
    await select([file('课堂.png')]); fireEvent.click(screen.getByRole('button', { name: '提交材料' }));
    await waitFor(() => expect(api.upload).toHaveBeenCalled()); const signal = api.upload.mock.calls[0][3] as AbortSignal;
    view.unmount(); expect(signal.aborted).toBe(true);
    await act(async () => resolve({ id: 'late-asset' })); expect(api.capture).not.toHaveBeenCalled();
  });
});
