import { createHash } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  DSH_HOST_PROTOCOL_VERSION,
  DSH_HOST_REQUEST_CHUNK_BYTES,
  DSH_HOST_FRAME_MAX_BYTES,
  DSH_HOST_TOOL_RESULT_CHUNK_BYTES,
  DSH_HOST_TOOL_RESULT_INLINE_BYTES,
  DSH_HOST_TOOL_RESULT_MAX_BYTES,
  type DshHostRunRequest,
  type DshHostToolResult,
} from '../../../src/app/teaching-runtime/dsh-adapter-contract.js';
import { DshBudgetHostError } from '../../../../../scripts/dsh-host-budget.js';
import { createDshHostToolResultAssembler, startDshHostProtocol } from '../../../../../scripts/dsh-teaching-host-protocol.js';

const request: DshHostRunRequest = {
  sessionId: 'synthetic-session', sessionRoot: '/tmp/synthetic', executionId: 'synthetic-execution', resume: false,
  message: '合成请求', model: 'synthetic-only', history: [], budget: { model: 'synthetic-only', version: 1,
    maxInputTokens: 1000, maxOutputTokens: 1000 }, tools: [],
};
const result = (content: string): DshHostToolResult => ({ type: 'tool_result', sessionId: request.sessionId,
  executionId: request.executionId, callId: 1, result: { ok: true, value: { content } } });

function frames(value: DshHostToolResult) {
  const payload = Buffer.from(JSON.stringify(value), 'utf8');
  const chunkCount = Math.ceil(payload.byteLength / DSH_HOST_TOOL_RESULT_CHUNK_BYTES);
  const sha256 = createHash('sha256').update(payload).digest('hex');
  return [
    { type: 'tool_result_start', sessionId: request.sessionId, executionId: request.executionId, callId: value.callId,
      totalBytes: payload.byteLength, chunkCount, sha256 },
    ...Array.from({ length: chunkCount }, (_, sequence) => ({ type: 'tool_result_chunk', sessionId: request.sessionId,
      executionId: request.executionId, callId: value.callId, sequence,
      data: payload.subarray(sequence * DSH_HOST_TOOL_RESULT_CHUNK_BYTES,
        Math.min(payload.byteLength, (sequence + 1) * DSH_HOST_TOOL_RESULT_CHUNK_BYTES)).toString('base64') })),
    { type: 'tool_result_end', sessionId: request.sessionId, executionId: request.executionId, callId: value.callId,
      totalBytes: payload.byteLength, chunkCount, sha256 },
  ];
}

function requestFrames() {
  const payload = Buffer.from(JSON.stringify(request), 'utf8');
  const chunkCount = Math.ceil(payload.byteLength / DSH_HOST_REQUEST_CHUNK_BYTES);
  const sha256 = createHash('sha256').update(payload).digest('hex');
  return [
    { type: 'request_start', protocolVersion: DSH_HOST_PROTOCOL_VERSION, requestId: 'synthetic-request',
      totalBytes: payload.byteLength, chunkCount, sha256 },
    ...Array.from({ length: chunkCount }, (_, sequence) => ({ type: 'request_chunk', requestId: 'synthetic-request', sequence,
      data: payload.subarray(sequence * DSH_HOST_REQUEST_CHUNK_BYTES,
        Math.min(payload.byteLength, (sequence + 1) * DSH_HOST_REQUEST_CHUNK_BYTES)).toString('base64') })),
    { type: 'request_end', requestId: 'synthetic-request', totalBytes: payload.byteLength, chunkCount, sha256 },
  ];
}

function readJsonLine(stream: PassThrough): Promise<string> {
  return new Promise(resolve => {
    let buffered = '';
    stream.on('data', chunk => {
      buffered += chunk.toString('utf8');
      const newline = buffered.indexOf('\n');
      if (newline >= 0) resolve(buffered.slice(0, newline));
    });
  });
}

describe('DSH host large tool-result framing', () => {
  it('delivers a complete Unicode result only after every ordered chunk and digest validate', () => {
    const expected = result('正式回读：2600元、第二人五次出勤、排除同音写法🙂'.repeat(4_000));
    const encoded = frames(expected);
    expect(Buffer.byteLength(JSON.stringify(expected), 'utf8')).toBeGreaterThan(DSH_HOST_TOOL_RESULT_INLINE_BYTES);
    expect(encoded.slice(0, -1).every(frame => Buffer.byteLength(JSON.stringify(frame), 'utf8') < 1024 * 1024)).toBe(true);
    const assembler = createDshHostToolResultAssembler(request);
    expect(assembler.consume(encoded[0])).toEqual({ kind: 'buffered' });
    for (const frame of encoded.slice(1, -1)) expect(assembler.consume(frame)).toEqual({ kind: 'buffered' });
    expect(assembler.hasPending()).toBe(true);
    expect(assembler.consume(encoded.at(-1))).toEqual({ kind: 'result', result: expected });
    expect(assembler.hasPending()).toBe(false);
  });

  it('keeps the original single-frame form for small results and rejects oversized inline envelopes', () => {
    const small = result('可核对的简短回执');
    const assembler = createDshHostToolResultAssembler(request);
    expect(assembler.consume(small)).toEqual({ kind: 'result', result: small });
    expect(() => createDshHostToolResultAssembler(request).consume(result('x'.repeat(DSH_HOST_TOOL_RESULT_INLINE_BYTES))))
      .toThrow('DSH_TOOL_PROTOCOL_REJECTED');
  });

  it.each([
    ['missing chunk', (value: any[]) => { value.splice(2, 1); return value; }],
    ['duplicate chunk', (value: any[]) => { value.splice(2, 0, structuredClone(value[1])); return value; }],
    ['out-of-order chunk', (value: any[]) => [value[0], value[2], value[1], ...value.slice(3)]],
    ['damaged payload', (value: any[]) => { value[1].data = `${value[1].data.slice(0, -4)}AAAA`; return value; }],
    ['wrong end digest', (value: any[]) => { value.at(-1).sha256 = '0'.repeat(64); return value; }],
    ['wrong end length', (value: any[]) => { value.at(-1).totalBytes += 1; return value; }],
    ['wrong call identity', (value: any[]) => { value[1].callId = 2; return value; }],
    ['interleaved frame', (value: any[]) => [value[0], { type: 'budget_result' }, ...value.slice(1)]],
  ])('rejects %s without releasing a partial tool result', (_name, mutate) => {
    const encoded = mutate(frames(result('学生资料🙂'.repeat(4_000))));
    const assembler = createDshHostToolResultAssembler(request);
    expect(assembler.consume(encoded[0])).toEqual({ kind: 'buffered' });
    let failed = false;
    for (const frame of encoded.slice(1)) {
      try {
        const output = assembler.consume(frame);
        if (output.kind === 'result') failed = true;
      } catch {
        expect(failed).toBe(false);
        return;
      }
    }
    throw new Error('corrupt or incomplete transport was accepted');
  });

  it('rejects an impossible total before allocating chunk storage', () => {
    const assembler = createDshHostToolResultAssembler(request);
    expect(() => assembler.consume({ type: 'tool_result_start', sessionId: request.sessionId,
      executionId: request.executionId, callId: 1, totalBytes: DSH_HOST_TOOL_RESULT_MAX_BYTES + 1,
      chunkCount: 2, sha256: 'a'.repeat(64) })).toThrow('DSH_TOOL_PROTOCOL_REJECTED');
  });

  it('routes a result to the waiting tool only after the JSONL host protocol reassembles it', async () => {
    const expected = result('完整合成回执🙂'.repeat(5_000));
    const input = new PassThrough(), output = new PassThrough();
    let acceptResult!: (value: unknown) => void;
    const received = new Promise<unknown>(resolve => { acceptResult = resolve; });
    const responseText = readJsonLine(output);
    const bridge = { failed: false, receive: acceptResult, close() {}, fail() { this.failed = true; } };
    startDshHostProtocol('synthetic-root', { input, output }, async (_root, _request, activeBridge) => {
      const frame = await received as DshHostToolResult;
      return { sessionId: request.sessionId, lastEventSeq: 1, outcome: 'completed', reply: JSON.stringify(frame),
        replayed: false, modelCalls: 1, inputTokens: 1, outputTokens: 1, toolCalls: activeBridge.pendingCount ?? 0 };
    }, () => bridge, value => value as DshHostRunRequest);
    input.end([...requestFrames(), ...frames(expected)].map(frame => JSON.stringify(frame)).join('\n') + '\n');
    const response = JSON.parse(await responseText);
    expect(response.ok).toBe(true);
    expect(response.result.reply).toContain('完整合成回执');
    expect(response.result.reply.length).toBeGreaterThan(DSH_HOST_TOOL_RESULT_INLINE_BYTES / 2);
    input.destroy(); output.destroy();
  });

  it('rejects a JSONL frame over the one-megabyte line cap', async () => {
    const input = new PassThrough(), output = new PassThrough();
    const responseText = readJsonLine(output);
    let rejectRun!: () => void;
    const rejected = new Promise<void>(resolve => { rejectRun = resolve; });
    const bridge = { failed: false, receive() {}, close() {}, fail() { this.failed = true; rejectRun(); } };
    startDshHostProtocol('synthetic-root', { input, output }, async () => {
      await rejected;
      return { sessionId: request.sessionId, lastEventSeq: 1, outcome: 'completed', reply: 'invalid', replayed: false,
        modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 0 };
    }, () => bridge, value => value as DshHostRunRequest);
    const oversized = JSON.stringify({ type: 'budget_result', padding: 'x'.repeat(DSH_HOST_FRAME_MAX_BYTES) });
    input.end([...requestFrames().map(frame => JSON.stringify(frame)), oversized].join('\n') + '\n');
    const response = JSON.parse(await responseText);
    expect(response.ok).toBe(true);
    expect(response.result.outcome).toBe('failed');
    expect(response.result.reply).toBeNull();
    input.destroy(); output.destroy();
  });

  it.each([false, true, undefined])('preserves typed input-failure attempt state (%s)', async mainRequestAttempted => {
    const input = new PassThrough(), output = new PassThrough();
    const responseText = readJsonLine(output);
    startDshHostProtocol('synthetic-root', { input, output }, async () => {
      throw new DshBudgetHostError('DSH_BUDGET_INPUT_TOO_LARGE', mainRequestAttempted);
    }, () => ({ failed: false, receive() {}, close() {}, fail() {} }), value => value as DshHostRunRequest);
    input.end(requestFrames().map(frame => JSON.stringify(frame)).join('\n') + '\n');
    const response = JSON.parse(await responseText);
    expect(response).toMatchObject({ ok: false, error: 'DSH_BUDGET_INPUT_TOO_LARGE' });
    if (mainRequestAttempted === undefined) expect(response).not.toHaveProperty('mainRequestAttempted');
    else expect(response.mainRequestAttempted).toBe(mainRequestAttempted);
    input.destroy(); output.destroy();
  });
});
