import { useEffect, useRef, useState } from 'react';
import { startAudioRecording, type AudioRecording } from './audio-recording';

export function AudioRecorder({ disabled, onRecorded, onActiveChange }: { disabled: boolean; onRecorded: (file: File) => void; onActiveChange?: (active: boolean) => void }) {
  const recording = useRef<AudioRecording | null>(null); const alive = useRef(true); const lock = useRef(false);
  const [active, setActive] = useState(false); const [starting, setStarting] = useState(false); const [seconds, setSeconds] = useState(0); const [error, setError] = useState('');
  useEffect(() => { alive.current = true; return () => { alive.current = false; recording.current?.cancel(); }; }, []);
  async function start() {
    if (disabled || lock.current) return; lock.current = true; setStarting(true); setError(''); setSeconds(0);
    onActiveChange?.(true);
    try {
      const session = await startAudioRecording(value => { if (alive.current) setSeconds(value); });
      if (!alive.current) { session.cancel(); return; }
      recording.current = session; setActive(true);
    } catch { if (alive.current) { setError('录音未开始。请检查麦克风权限，或选择已有的 M4A、MP3、WAV 文件。'); onActiveChange?.(false); } lock.current = false; }
    finally { if (alive.current) setStarting(false); }
  }
  function stop(cancel: boolean) {
    if (!recording.current) return;
    try { if (cancel) recording.current.cancel(); else onRecorded(recording.current.finish()); }
    catch (failure) { setError(failure instanceof Error ? failure.message : '录音尚未保存，请重试。'); }
    finally { recording.current = null; lock.current = false; setActive(false); onActiveChange?.(false); }
  }
  return <div className="audio-recorder">
    {active ? <><p role="status">正在录音 · {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}。录音保留在当前页面，尚未提交。</p>
      <button type="button" className="button secondary" onClick={() => stop(false)}>结束并保留录音</button><button type="button" onClick={() => stop(true)}>取消录音</button></>
      : <button type="button" className="button secondary" disabled={disabled || starting} onClick={() => void start()}>{starting ? '正在打开麦克风…' : '录制语音'}</button>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
