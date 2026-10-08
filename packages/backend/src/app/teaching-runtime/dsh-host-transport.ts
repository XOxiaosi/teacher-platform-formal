import { createHash, randomUUID } from 'node:crypto';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { Writable } from 'node:stream';
import type {
  DshHostRequestFrame,
  DshHostRunRequest,
  DshHostToolResult,
  DshHostToolResultFrame,
} from './dsh-adapter-contract.js';
import {
  DSH_HOST_FRAME_MAX_BYTES,
  DSH_HOST_PROTOCOL_VERSION,
  DSH_HOST_REQUEST_CHUNK_BYTES,
  DSH_HOST_REQUEST_MAX_BYTES,
  DSH_HOST_TOOL_RESULT_CHUNK_BYTES,
  DSH_HOST_TOOL_RESULT_INLINE_BYTES,
  DSH_HOST_TOOL_RESULT_MAX_BYTES,
} from './dsh-adapter-contract.js';

export interface EncodedDshHostRequest {
  requestId: string;
  totalBytes: number;
  chunkCount: number;
  sha256: string;
  frames: Iterable<DshHostRequestFrame>;
}

/** Encode the exact JSON body into ordered, independently-bounded protocol frames. */
export function encodeDshHostRequest(request: DshHostRunRequest, requestId = randomUUID()): EncodedDshHostRequest | null {
  const payload = Buffer.from(JSON.stringify(request), 'utf8');
  if (payload.byteLength > DSH_HOST_REQUEST_MAX_BYTES) return null;
  const chunkCount = Math.ceil(payload.byteLength / DSH_HOST_REQUEST_CHUNK_BYTES);
  const sha256 = createHash('sha256').update(payload).digest('hex');
  const start = { type: 'request_start', protocolVersion: DSH_HOST_PROTOCOL_VERSION, requestId,
    totalBytes: payload.byteLength, chunkCount, sha256 } as const;
  const end = { type: 'request_end', requestId, totalBytes: payload.byteLength, chunkCount, sha256 } as const;
  function* frames(): Generator<DshHostRequestFrame> {
    yield start;
    for (let sequence = 0; sequence < chunkCount; sequence += 1) {
      const offset = sequence * DSH_HOST_REQUEST_CHUNK_BYTES;
      yield { type: 'request_chunk', requestId, sequence,
        data: payload.subarray(offset, Math.min(payload.byteLength, offset + DSH_HOST_REQUEST_CHUNK_BYTES)).toString('base64') };
    }
    yield end;
  }
  return { requestId, totalBytes: payload.byteLength, chunkCount, sha256, frames: frames() };
}

/** Keep small tool replies wire-compatible and integrity-frame larger envelopes. */
export function encodeDshHostToolResult(response: DshHostToolResult): Iterable<DshHostToolResultFrame> | null {
  const wireResponse: DshHostToolResult = response.result.ok && response.result.value === undefined
    ? { ...response, result: { ok: true, value: null } }
    : response;
  let serialized: string | undefined;
  try { serialized = JSON.stringify(wireResponse); } catch { return null; }
  if (typeof serialized !== 'string') return null;
  const payload = Buffer.from(serialized, 'utf8');
  if (payload.byteLength > DSH_HOST_TOOL_RESULT_MAX_BYTES) return null;
  if (payload.byteLength <= DSH_HOST_TOOL_RESULT_INLINE_BYTES) return [wireResponse];

  const chunkCount = Math.ceil(payload.byteLength / DSH_HOST_TOOL_RESULT_CHUNK_BYTES);
  const sha256 = createHash('sha256').update(payload).digest('hex');
  const identity = { sessionId: wireResponse.sessionId, executionId: wireResponse.executionId, callId: wireResponse.callId };
  const start = { type: 'tool_result_start', ...identity, totalBytes: payload.byteLength, chunkCount, sha256 } as const;
  const end = { type: 'tool_result_end', ...identity, totalBytes: payload.byteLength, chunkCount, sha256 } as const;
  function* frames(): Generator<DshHostToolResultFrame> {
    yield start;
    for (let sequence = 0; sequence < chunkCount; sequence += 1) {
      const offset = sequence * DSH_HOST_TOOL_RESULT_CHUNK_BYTES;
      yield { type: 'tool_result_chunk', ...identity, sequence,
        data: payload.subarray(offset, Math.min(payload.byteLength, offset + DSH_HOST_TOOL_RESULT_CHUNK_BYTES)).toString('base64') };
    }
    yield end;
  }
  return frames();
}

function waitForDrainOrClose(stream: Writable, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      stream.off('drain', onDrain);
      stream.off('error', onError);
      stream.off('close', onClose);
      signal.removeEventListener('abort', onAbort);
    };
    const onDrain = () => { cleanup(); resolve(); };
    const onError = (failure: Error) => { cleanup(); reject(failure); };
    const onClose = () => { cleanup(); reject(new Error('DSH host input closed before request was sent')); };
    const onAbort = () => { cleanup(); reject(signal.reason instanceof Error ? signal.reason : new Error('DSH host request cancelled')); };
    stream.once('drain', onDrain);
    stream.once('error', onError);
    stream.once('close', onClose);
    signal.addEventListener('abort', onAbort, { once: true });
    if (stream.destroyed) onClose();
    else if (signal.aborted) onAbort();
  });
}

async function sendFrames(child: ChildProcessWithoutNullStreams, frames: Iterable<unknown>, signal: AbortSignal): Promise<void> {
  for (const frame of frames) {
    if (signal.aborted) throw new Error('DSH host request cancelled');
    const line = `${JSON.stringify(frame)}\n`;
    if (Buffer.byteLength(line, 'utf8') > DSH_HOST_FRAME_MAX_BYTES) throw new Error('DSH host protocol frame exceeds the limit');
    if (!child.stdin.write(line)) await waitForDrainOrClose(child.stdin, signal);
  }
}

export async function sendDshHostRequest(child: ChildProcessWithoutNullStreams, request: EncodedDshHostRequest, signal: AbortSignal): Promise<void> {
  await sendFrames(child, request.frames, signal);
}

export async function sendDshHostToolResult(child: ChildProcessWithoutNullStreams, response: DshHostToolResult,
  signal: AbortSignal): Promise<boolean> {
  const frames = encodeDshHostToolResult(response);
  if (!frames) return false;
  await sendFrames(child, frames, signal);
  return true;
}
