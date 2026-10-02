import { describe, expect, it } from 'vitest';
import { pcm16, wavHeader } from './audio-recording';
describe('original WAV recording encoding', () => {
  it('clamps waveform samples and writes little-endian PCM', () => {
    const result = pcm16(new Float32Array([-2, -1, 0, 0.5, 1, 2])); const view = new DataView(result.buffer);
    expect(Array.from({ length: 6 }, (_, i) => view.getInt16(i * 2, true))).toEqual([-32768, -32768, 0, 16384, 32767, 32767]);
  });
  it('retains exact sample count, rate, and container size', () => {
    const header = wavHeader(48000, 48000); const view = new DataView(header.buffer);
    expect(new TextDecoder().decode(header.subarray(0, 4))).toBe('RIFF'); expect(header.length).toBe(44);
    expect(view.getUint32(4, true)).toBe(96036); expect(view.getUint32(24, true)).toBe(48000); expect(view.getUint32(40, true)).toBe(96000);
  });
  it('uses RF64 for recordings beyond 4GiB without truncating the data length', () => {
    const count = 0x100000000; const header = wavHeader(count, 48000); const view = new DataView(header.buffer);
    expect(new TextDecoder().decode(header.subarray(0, 4))).toBe('RF64'); expect(header.length).toBe(80);
    expect(view.getBigUint64(28, true)).toBe(BigInt(count) * 2n); expect(view.getBigUint64(36, true)).toBe(BigInt(count));
  });
});
