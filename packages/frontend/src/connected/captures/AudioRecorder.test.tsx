import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioRecorder } from './AudioRecorder';
const api = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock('./audio-recording', () => ({ startAudioRecording: api.start }));
beforeEach(() => vi.resetAllMocks());
describe('local microphone recording', () => {
  it('retains recording only after stop and releases it on cancel', async () => {
    const file = new File(['pcm'], '课堂录音.wav'); const finish = vi.fn(() => file); const cancel = vi.fn();
    api.start.mockResolvedValue({ finish, cancel }); const onRecorded = vi.fn();
    render(<AudioRecorder disabled={false} onRecorded={onRecorded} />);
    fireEvent.click(screen.getByRole('button', { name: '录制语音' })); await screen.findByRole('button', { name: '结束并保留录音' });
    expect(onRecorded).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '结束并保留录音' })); expect(onRecorded).toHaveBeenCalledWith(file);
    fireEvent.click(screen.getByRole('button', { name: '录制语音' })); await screen.findByRole('button', { name: '取消录音' });
    fireEvent.click(screen.getByRole('button', { name: '取消录音' })); expect(cancel).toHaveBeenCalled(); expect(onRecorded).toHaveBeenCalledTimes(1);
  });
  it('releases microphone if permission resolves after the teacher leaves the page', async () => {
    let resolve!: (value: unknown) => void; api.start.mockImplementation(() => new Promise(done => { resolve = done; }));
    const view = render(<AudioRecorder disabled={false} onRecorded={vi.fn()} />); fireEvent.click(screen.getByRole('button', { name: '录制语音' }));
    view.unmount(); const cancel = vi.fn(); await act(async () => resolve({ finish: vi.fn(), cancel })); expect(cancel).toHaveBeenCalled();
  });
  it('shows permission failure without creating an audio file', async () => {
    api.start.mockRejectedValue(new Error('denied')); const onRecorded = vi.fn(); render(<AudioRecorder disabled={false} onRecorded={onRecorded} />);
    fireEvent.click(screen.getByRole('button', { name: '录制语音' })); expect(await screen.findByRole('alert')).toHaveTextContent('麦克风权限'); expect(onRecorded).not.toHaveBeenCalled();
  });
});
