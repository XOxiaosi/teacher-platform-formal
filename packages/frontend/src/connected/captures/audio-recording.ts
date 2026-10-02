/** Native browser PCM recording; no audio is sent until the teacher submits the file. */
export interface AudioRecording { finish(): File; cancel(): void }

export function pcm16(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(samples.length * 2); const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i += 1) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, Math.round(value < 0 ? value * 32768 : value * 32767), true);
  }
  return bytes;
}

/** RF64 extends WAV for long recordings, avoiding a silent 32-bit length wrap. */
export function wavHeader(sampleCount: number, sampleRate: number): Uint8Array<ArrayBuffer> {
  const dataBytes = sampleCount * 2;
  if (!Number.isSafeInteger(dataBytes) || dataBytes < 0 || !Number.isInteger(sampleRate) || sampleRate < 1) throw new Error('录音长度或采样率无法可靠保存');
  const large = dataBytes + 36 > 0xffffffff;
  const bytes = new Uint8Array(large ? 80 : 44); const view = new DataView(bytes.buffer);
  const text = (offset: number, value: string) => bytes.set(new TextEncoder().encode(value), offset);
  text(0, large ? 'RF64' : 'RIFF'); view.setUint32(4, large ? 0xffffffff : dataBytes + 36, true); text(8, 'WAVE');
  let offset = 12;
  if (large) {
    text(12, 'ds64'); view.setUint32(16, 28, true); view.setBigUint64(20, BigInt(dataBytes) + 72n, true);
    view.setBigUint64(28, BigInt(dataBytes), true); view.setBigUint64(36, BigInt(sampleCount), true); offset = 48;
  }
  text(offset, 'fmt '); view.setUint32(offset + 4, 16, true); view.setUint16(offset + 8, 1, true);
  view.setUint16(offset + 10, 1, true); view.setUint32(offset + 12, sampleRate, true);
  view.setUint32(offset + 16, sampleRate * 2, true); view.setUint16(offset + 20, 2, true); view.setUint16(offset + 22, 16, true);
  text(offset + 24, 'data'); view.setUint32(offset + 28, large ? 0xffffffff : dataBytes, true);
  return bytes;
}

export async function startAudioRecording(onDuration: (seconds: number) => void): Promise<AudioRecording> {
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === 'undefined') throw new Error('当前浏览器无法录音，请选择已有的音频文件。');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  let context: AudioContext | undefined;
  try {
    context = new AudioContext();
    const source = context.createMediaStreamSource(stream);
    const processor = context.createScriptProcessor(4096, 1, 1);
    const pieces: Uint8Array<ArrayBuffer>[] = []; let count = 0; let closed = false; let seconds = -1;
    const sampleRate = context.sampleRate;
    const close = () => {
      if (closed) return; closed = true; processor.onaudioprocess = null;
      source.disconnect(); processor.disconnect(); stream.getTracks().forEach(track => track.stop()); void context!.close();
    };
    processor.onaudioprocess = event => {
      if (closed) return;
      const samples = event.inputBuffer.getChannelData(0);
      pieces.push(pcm16(samples)); count += samples.length;
      const next = Math.floor(count / sampleRate); if (next !== seconds) { seconds = next; onDuration(next); }
    };
    source.connect(processor); processor.connect(context.destination); await context.resume();
    return {
      finish() { close(); if (!count) throw new Error('没有录到声音，请重新录制。'); return new File([wavHeader(count, sampleRate), ...pieces], '课堂录音.wav', { type: 'audio/wav' }); },
      cancel() { close(); pieces.length = 0; },
    };
  } catch (error) { stream.getTracks().forEach(track => track.stop()); if (context) void context.close(); throw error; }
}
