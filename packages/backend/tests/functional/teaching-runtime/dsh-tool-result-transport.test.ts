import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { encodeDshHostToolResult } from '../../../src/app/teaching-runtime/real-dsh-runtime.js';
import type { DshHostToolResult } from '../../../src/app/teaching-runtime/dsh-adapter-contract.js';
import {
  DSH_HOST_TOOL_RESULT_CHUNK_BYTES,
  DSH_HOST_TOOL_RESULT_INLINE_BYTES,
  DSH_HOST_TOOL_RESULT_MAX_BYTES,
} from '../../../src/app/teaching-runtime/dsh-adapter-contract.js';

const result = (value: unknown): DshHostToolResult => ({
  type: 'tool_result', sessionId: 'session-1', executionId: 'execution-1', callId: 7,
  result: { ok: true, value },
});

describe('parent-to-host tool result transport', () => {
  it('keeps small values on the existing tool_result frame', () => {
    const frame = result({ balance: 12 });
    expect(encodeDshHostToolResult(frame)).toEqual([frame]);
    expect(encodeDshHostToolResult(result(undefined))).toEqual([{ ...result(null), result: { ok: true, value: null } }]);
  });

  it('frames large UTF-8 JSON as contiguous, hashed chunks with exact call identity', () => {
    const value = { note: '课程详情🌤️'.repeat(20_000) };
    const response = result(value);
    const serialized = JSON.stringify(response)!;
    const payload = Buffer.from(serialized, 'utf8');
    expect(payload.byteLength).toBeGreaterThan(DSH_HOST_TOOL_RESULT_INLINE_BYTES);
    expect(payload.byteLength).toBeLessThan(DSH_HOST_TOOL_RESULT_MAX_BYTES);

    const frames = [...encodeDshHostToolResult(response)!];
    expect(frames[0]).toMatchObject({ type: 'tool_result_start', sessionId: response.sessionId,
      executionId: response.executionId, callId: response.callId, totalBytes: payload.byteLength,
      chunkCount: Math.ceil(payload.byteLength / DSH_HOST_TOOL_RESULT_CHUNK_BYTES) });
    expect(frames.at(-1)).toMatchObject({ type: 'tool_result_end', sessionId: response.sessionId,
      executionId: response.executionId, callId: response.callId, totalBytes: payload.byteLength,
      sha256: createHash('sha256').update(payload).digest('hex') });

    const chunks = frames.slice(1, -1) as Array<{ type: string; sequence: number; data: string }>;
    expect(chunks.every((frame, index) => frame.type === 'tool_result_chunk' && frame.sequence === index)).toBe(true);
    expect(chunks.every(frame => Buffer.from(frame.data, 'base64').byteLength <= DSH_HOST_TOOL_RESULT_CHUNK_BYTES)).toBe(true);
    expect(Buffer.concat(chunks.map(frame => Buffer.from(frame.data, 'base64'))).equals(payload)).toBe(true);
    expect(JSON.parse(payload.toString('utf8'))).toEqual(response);
  });

  it('rejects unserializable or over-limit values instead of sending a partial tool result', () => {
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    expect(encodeDshHostToolResult(result(cyclic))).toBeNull();
    expect(encodeDshHostToolResult(result('x'.repeat(DSH_HOST_TOOL_RESULT_MAX_BYTES + 1)))).toBeNull();
  });
});
