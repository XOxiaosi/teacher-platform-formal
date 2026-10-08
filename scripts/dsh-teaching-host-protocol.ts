import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import {
  DSH_HOST_FRAME_MAX_BYTES,
  DSH_HOST_PROTOCOL_VERSION,
  DSH_HOST_REQUEST_CHUNK_BYTES,
  DSH_HOST_REQUEST_MAX_BYTES,
  DSH_HOST_TOOL_RESULT_CHUNK_BYTES,
  DSH_HOST_TOOL_RESULT_INLINE_BYTES,
  DSH_HOST_TOOL_RESULT_MAX_BYTES,
  type DshHostToolResult,
  type DshHostToolResultChunkFrame,
  type DshHostToolResultEndFrame,
  type DshHostToolResultStartFrame,
  type DshHostRequestStartFrame,
  type DshHostRequestChunkFrame,
  type DshHostRequestEndFrame,
  type DshHostRunRequest,
} from '../packages/backend/src/app/teaching-runtime/dsh-adapter-contract.js';
import { DshBudgetHostError } from './dsh-host-budget.js';

type HostRequest = DshHostRunRequest;
const MAX_FRAME_BYTES = DSH_HOST_FRAME_MAX_BYTES;
const object = (value: unknown): value is Record<string, any> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const TOOL_RESULT_ERROR_CODES = new Set(['NOT_FOUND', 'VALIDATION_ERROR', 'PERMISSION_DENIED', 'ALREADY_CONSUMED',
  'VERSION_CONFLICT', 'INTERNAL_ERROR', 'RATE_LIMITED', 'BUDGET_EXCEEDED']);
function protocolError() { return new Error('DSH_TOOL_PROTOCOL_REJECTED'); }
type MultipartRequest = {
  start: DshHostRequestStartFrame;
  chunks: Buffer[];
  bytesReceived: number;
};

function exactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  const actual = Object.keys(value).sort();
  return actual.length === keys.length && actual.every((key, index) => key === [...keys].sort()[index]);
}

function requestStartFrame(value: unknown): DshHostRequestStartFrame {
  if (!object(value) || !exactKeys(value, ['type', 'protocolVersion', 'requestId', 'totalBytes', 'chunkCount', 'sha256'])
    || value.type !== 'request_start' || value.protocolVersion !== DSH_HOST_PROTOCOL_VERSION
    || typeof value.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value.requestId)
    || !Number.isSafeInteger(value.totalBytes) || value.totalBytes < 1 || value.totalBytes > DSH_HOST_REQUEST_MAX_BYTES
    || !Number.isSafeInteger(value.chunkCount) || value.chunkCount !== Math.ceil(value.totalBytes / DSH_HOST_REQUEST_CHUNK_BYTES)
    || typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256)) throw protocolError();
  return value as unknown as DshHostRequestStartFrame;
}

function requestChunkFrame(value: unknown, state: MultipartRequest): DshHostRequestChunkFrame {
  const { start } = state;
  const expectedSequence = state.chunks.length;
  if (!object(value) || !exactKeys(value, ['type', 'requestId', 'sequence', 'data'])
    || value.type !== 'request_chunk' || value.requestId !== start.requestId
    || value.sequence !== expectedSequence || expectedSequence >= start.chunkCount
    || typeof value.data !== 'string') throw protocolError();
  const remaining = start.totalBytes - state.bytesReceived;
  const expectedSize = Math.min(DSH_HOST_REQUEST_CHUNK_BYTES, remaining);
  const encoded = value.data;
  if (!encoded || encoded.length > Math.ceil(expectedSize / 3) * 4) throw protocolError();
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length !== expectedSize || bytes.toString('base64') !== encoded) throw protocolError();
  return value as unknown as DshHostRequestChunkFrame;
}

function requestEndFrame(value: unknown, state: MultipartRequest): DshHostRequestEndFrame {
  const { start } = state;
  if (!object(value) || !exactKeys(value, ['type', 'requestId', 'totalBytes', 'chunkCount', 'sha256'])
    || value.type !== 'request_end' || value.requestId !== start.requestId
    || value.totalBytes !== start.totalBytes || value.chunkCount !== start.chunkCount || value.sha256 !== start.sha256
    || state.chunks.length !== start.chunkCount || state.bytesReceived !== start.totalBytes) throw protocolError();
  return value as unknown as DshHostRequestEndFrame;
}

function decodeMultipartRequest(state: MultipartRequest, parseRequest: (value: unknown) => HostRequest): HostRequest {
  const bytes = Buffer.concat(state.chunks, state.bytesReceived);
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (bytes.length !== state.start.totalBytes || digest !== state.start.sha256) throw protocolError();
  let body: string;
  try { body = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw protocolError(); }
  let value: unknown;
  try { value = JSON.parse(body); } catch { throw protocolError(); }
  return parseRequest(value);
}

type MultipartToolResult = {
  start: DshHostToolResultStartFrame;
  chunks: Buffer[];
  bytesReceived: number;
};

function toolResultEnvelope(value: unknown, request: HostRequest): DshHostToolResult {
  if (!object(value) || !exactKeys(value, ['type', 'sessionId', 'executionId', 'callId', 'result'])
    || value.type !== 'tool_result' || value.sessionId !== request.sessionId || value.executionId !== request.executionId
    || !Number.isSafeInteger(value.callId) || value.callId < 1 || value.callId > 128 || !object(value.result)
    || typeof value.result.ok !== 'boolean') throw protocolError();
  if (value.result.ok) {
    if (!exactKeys(value.result, ['ok', 'value'])) throw protocolError();
  } else {
    const error = value.result.error;
    if (!exactKeys(value.result, ['ok', 'error']) || !object(error)
      || Object.keys(error).some(key => !['code', 'message', 'field'].includes(key))
      || !TOOL_RESULT_ERROR_CODES.has(error.code) || typeof error.message !== 'string'
      || error.field !== undefined && typeof error.field !== 'string') throw protocolError();
  }
  return value as unknown as DshHostToolResult;
}

function toolResultStartFrame(value: unknown, request: HostRequest): DshHostToolResultStartFrame {
  if (!object(value) || !exactKeys(value, ['type', 'sessionId', 'executionId', 'callId', 'totalBytes', 'chunkCount', 'sha256'])
    || value.type !== 'tool_result_start' || value.sessionId !== request.sessionId || value.executionId !== request.executionId
    || !Number.isSafeInteger(value.callId) || value.callId < 1 || value.callId > 128
    || !Number.isSafeInteger(value.totalBytes) || value.totalBytes <= DSH_HOST_TOOL_RESULT_INLINE_BYTES
    || value.totalBytes > DSH_HOST_TOOL_RESULT_MAX_BYTES
    || !Number.isSafeInteger(value.chunkCount)
    || value.chunkCount !== Math.ceil(value.totalBytes / DSH_HOST_TOOL_RESULT_CHUNK_BYTES)
    || typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256)) throw protocolError();
  return value as unknown as DshHostToolResultStartFrame;
}

/** Reassembles only one ordered result at a time; no partial payload reaches a tool promise. */
export function createDshHostToolResultAssembler(request: HostRequest) {
  let multipart: MultipartToolResult | undefined;
  return {
    consume(value: unknown): { kind: 'buffered' } | { kind: 'result'; result: DshHostToolResult } | { kind: 'pass' } {
      if (multipart) {
        const { start } = multipart;
        if (object(value) && value.type === 'tool_result_chunk') {
          const expectedSequence = multipart.chunks.length;
          if (!exactKeys(value, ['type', 'sessionId', 'executionId', 'callId', 'sequence', 'data'])
            || value.sessionId !== start.sessionId || value.executionId !== start.executionId || value.callId !== start.callId
            || value.sequence !== expectedSequence || expectedSequence >= start.chunkCount || typeof value.data !== 'string') throw protocolError();
          const remaining = start.totalBytes - multipart.bytesReceived;
          const expectedSize = Math.min(DSH_HOST_TOOL_RESULT_CHUNK_BYTES, remaining);
          if (!value.data || value.data.length > Math.ceil(expectedSize / 3) * 4) throw protocolError();
          const bytes = Buffer.from(value.data, 'base64');
          if (bytes.length !== expectedSize || bytes.toString('base64') !== value.data) throw protocolError();
          multipart.chunks.push(bytes);
          multipart.bytesReceived += bytes.length;
          return { kind: 'buffered' };
        }
        if (!object(value) || value.type !== 'tool_result_end') throw protocolError();
        if (!exactKeys(value, ['type', 'sessionId', 'executionId', 'callId', 'totalBytes', 'chunkCount', 'sha256'])
          || value.sessionId !== start.sessionId || value.executionId !== start.executionId || value.callId !== start.callId
          || value.totalBytes !== start.totalBytes || value.chunkCount !== start.chunkCount || value.sha256 !== start.sha256
          || multipart.chunks.length !== start.chunkCount || multipart.bytesReceived !== start.totalBytes) throw protocolError();
        const bytes = Buffer.concat(multipart.chunks, multipart.bytesReceived);
        if (bytes.length !== start.totalBytes || createHash('sha256').update(bytes).digest('hex') !== start.sha256) throw protocolError();
        let body: string;
        try { body = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw protocolError(); }
        let parsed: unknown;
        try { parsed = JSON.parse(body); } catch { throw protocolError(); }
        if (JSON.stringify(parsed) !== body) throw protocolError();
        const result = toolResultEnvelope(parsed, request);
        if (result.callId !== start.callId) throw protocolError();
        multipart = undefined;
        return { kind: 'result', result };
      }
      if (object(value) && value.type === 'tool_result_start') {
        multipart = { start: toolResultStartFrame(value, request), chunks: [], bytesReceived: 0 };
        return { kind: 'buffered' };
      }
      if (object(value) && (value.type === 'tool_result_chunk' || value.type === 'tool_result_end')) throw protocolError();
      if (object(value) && value.type === 'tool_result') {
        const result = toolResultEnvelope(value, request);
        if (Buffer.byteLength(JSON.stringify(result), 'utf8') > DSH_HOST_TOOL_RESULT_INLINE_BYTES) throw protocolError();
        return { kind: 'result', result };
      }
      return { kind: 'pass' };
    },
    hasPending() { return multipart !== undefined; },
  };
}

export function startDshHostProtocol(root: string, streams: { input: any; output: any }, runner: (root: string, request: HostRequest, bridge: any) => Promise<any>, createBridge: (request: HostRequest, write: (frame: any) => void) => any, parseRequest: (value: unknown) => HostRequest) {
  const input = createInterface({ input: streams.input, crlfDelay: Infinity });
  let bridge: any;
  let toolResults: ReturnType<typeof createDshHostToolResultAssembler> | undefined;
  let requestAccepted = false;
  let multipart: MultipartRequest | undefined;
  let finished = false;
  const write = (frame: unknown) => streams.output.write(`${JSON.stringify(frame)}\n`);
  const finish = (frame: unknown) => {
    if (finished) return;
    finished = true; bridge?.close(); write(frame); input.close(); streams.input.pause();
  };
  const launch = (request: HostRequest) => {
    requestAccepted = true;
    toolResults = createDshHostToolResultAssembler(request);
    bridge = createBridge(request, write);
    void runner(root, request, bridge).then(result => {
      finish({ ok: true, result: bridge!.failed ? { ...result, outcome: 'failed', reply: null } : result });
    }, failure => finish({ ok: false, error: failure instanceof DshBudgetHostError ? failure.code : 'DSH_HOST_FAILED',
      ...(failure instanceof DshBudgetHostError && failure.code === 'DSH_BUDGET_INPUT_TOO_LARGE'
        && typeof failure.mainRequestAttempted === 'boolean' ? { mainRequestAttempted: failure.mainRequestAttempted } : {}) }));
  };
  input.on('line', (line) => {
    if (finished || !line.trim()) return;
    try {
      if (Buffer.byteLength(line) > MAX_FRAME_BYTES) throw protocolError();
      const frame: unknown = JSON.parse(line);
      if (requestAccepted) {
        const result = toolResults!.consume(frame);
        if (result.kind === 'result') bridge!.receive(result.result);
        else if (result.kind === 'pass') bridge!.receive(frame);
        return;
      }
      if (!multipart) {
        multipart = { start: requestStartFrame(frame), chunks: [], bytesReceived: 0 };
        return;
      }
      if (object(frame) && frame.type === 'request_chunk') {
        const chunk = requestChunkFrame(frame, multipart);
        const bytes = Buffer.from(chunk.data, 'base64');
        multipart.chunks.push(bytes);
        multipart.bytesReceived += bytes.length;
        return;
      }
      if (object(frame) && frame.type === 'request_end') {
        requestEndFrame(frame, multipart);
        const request = decodeMultipartRequest(multipart, parseRequest);
        multipart = undefined;
        launch(request);
        return;
      }
      throw protocolError();
    } catch {
      bridge?.fail();
      if (!requestAccepted || !bridge) finish({ ok: false, error: 'DSH_HOST_PROTOCOL_REJECTED' });
    }
  });
  input.on('close', () => {
    bridge?.close();
    if (!finished && !requestAccepted) finish({ ok: false, error: 'DSH_HOST_PROTOCOL_REJECTED' });
  });
  input.on('error', () => { bridge?.fail(); finish({ ok: false, error: 'DSH_HOST_PROTOCOL_REJECTED' }); });
}
