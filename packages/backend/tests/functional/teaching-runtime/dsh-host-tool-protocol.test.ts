import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { createHostToolBridge, parseHostRequest, startHostProtocol, TEACHING_SYSTEM_PROMPT, teachingSystemPrompt, summarizeDshTurn, compatibleHistory } from '../../../../../scripts/dsh-teaching-host.js';
import type { DshHostRunRequest, DshHostToolCall } from '../../../src/app/teaching-runtime/dsh-adapter-contract.js';

const request: DshHostRunRequest = {
  sessionId: 'synthetic-session', sessionRoot: '/tmp/synthetic-dsh-session', executionId: 'synthetic-execution', resume: false,
  message: '查询合成学生余额', model: 'synthetic-only', history: [],
  budget: { model: 'synthetic-only', version: 1, maxInputTokens: 50000, maxOutputTokens: 1000 },
  tools: [{ name: 'students.balance', description: '查询余额', sideEffect: 'read', parameters: { type: 'object', properties: { studentId: { type: 'string' } }, required: ['studentId'] } }],
};
const response = (callId = 1) => ({ type: 'tool_result', sessionId: request.sessionId, executionId: request.executionId, callId, result: { ok: true, value: { balance: 8 } } });

describe('DSH host scoped bidirectional JSONL contract', () => {
  it('instructs the actual host to prepare weekly proposals without nonessential clarification or charging', () => {
    expect(TEACHING_SYSTEM_PROMPT).toContain('排课支持仅一次和每周重复');
    expect(TEACHING_SYSTEM_PROMPT).toContain('地点可待补');
    expect(TEACHING_SYSTEM_PROMPT).toContain('不为这些默认项额外追问');
    expect(TEACHING_SYSTEM_PROMPT).toContain('不得把排课确认说成扣课');
    expect(TEACHING_SYSTEM_PROMPT).toContain('lessons.backfillComplete.prepare');
    expect(TEACHING_SYSTEM_PROMPT).toContain('lessons.backfillMemberZero.prepare');
    expect(TEACHING_SYSTEM_PROMPT).toContain('scheduling.rule.setEnabled.prepare');
    expect(TEACHING_SYSTEM_PROMPT).toContain('materials.candidates.list/get');
    expect(TEACHING_SYSTEM_PROMPT).toContain('teacher.preferences.update.prepare');
    expect(TEACHING_SYSTEM_PROMPT).toContain('communications.create.prepare');
    expect(TEACHING_SYSTEM_PROMPT).toContain('教师明确单独新增学生且姓名、年级均由教师明确提供时');
    expect(TEACHING_SYSTEM_PROMPT).toContain('直接调用 students.create 保存');
    expect(TEACHING_SYSTEM_PROMPT).toContain('不得直写，只追问或走相应确认流程');
    expect(TEACHING_SYSTEM_PROMPT).toContain('teacher.usage.budget');
    expect(TEACHING_SYSTEM_PROMPT).toContain('不得改用 scheduling.prepare 或备忘代替结算');
    expect(TEACHING_SYSTEM_PROMPT).toContain('不沿用历史回复的旧限制');
  });
  it('accepts an explicit read-only request without teacher identity or credentials', () => {
    expect(parseHostRequest(request)).toEqual(request);
    expect(parseHostRequest({ ...request, tools: [] }).tools).toEqual([]);
  });
  it('accepts the server-scoped direct student creation capability', () => {
    const parsed = parseHostRequest({ ...request, tools: [{
      name: 'students.create', description: '服务端按本轮授权建档', sideEffect: 'create',
      parameters: { type: 'object', additionalProperties: false, properties: { name: { type: 'string' }, grade: { type: 'string' } }, required: ['name', 'grade'] },
    }] });
    expect(parsed.tools[0]).toMatchObject({ name: 'students.create', sideEffect: 'create' });
    expect(() => parseHostRequest({ ...request, tools: [{ ...parsed.tools[0]!, confirmation: 'required' }] }))
      .toThrow('DSH_TOOL_PROTOCOL_REJECTED');
  });
  it('accepts only the proposal form of the historical completion write', () => {
    const parsed = parseHostRequest({ ...request, tools: [{
      name: 'lessons.backfillComplete.prepare', description: '准备历史完课确认', sideEffect: 'create',
      parameters: { type: 'object', properties: { studentId: { type: 'string' }, sessions: { type: 'array' } } },
    }] });
    expect(parsed.tools[0]).toMatchObject({ name: 'lessons.backfillComplete.prepare', sideEffect: 'create' });
    expect(() => parseHostRequest({ ...request, tools: [{ ...parsed.tools[0], name: 'lessons.backfillComplete' }] })).toThrow('DSH_TOOL_PROTOCOL_REJECTED');
  });
  it('accepts only the proposal form of the zero-deduction member write', () => {
    const parsed = parseHostRequest({ ...request, tools: [{
      name: 'lessons.backfillMemberZero.prepare', description: '准备小班补录确认', sideEffect: 'create',
      parameters: { type: 'object', properties: { anchorStudentId: { type: 'string' } } },
    }] });
    expect(parsed.tools[0]).toMatchObject({ name: 'lessons.backfillMemberZero.prepare', sideEffect: 'create' });
    expect(() => parseHostRequest({ ...request, tools: [{ ...parsed.tools[0], name: 'lessons.backfillMemberZero' }] })).toThrow('DSH_TOOL_PROTOCOL_REJECTED');
  });
  it('accepts the record proposal and readback but still rejects a direct record write', () => {
    const tools = [
      { name: 'students.records.list', description: '查询学生记录', sideEffect: 'read', parameters: { type: 'object', properties: { studentId: { type: 'string' } } } },
      { name: 'students.records.capture.prepare', description: '准备学生记录确认卡', sideEffect: 'create', parameters: { type: 'object', properties: { studentId: { type: 'string' }, sourceText: { type: 'string' } } } },
    ];
    expect(parseHostRequest({ ...request, tools }).tools).toHaveLength(2);
    expect(() => parseHostRequest({ ...request, tools: [{ ...tools[1], name: 'students.records.capture' }] })).toThrow('DSH_TOOL_PROTOCOL_REJECTED');
  });
  it.each([
    { tools: undefined }, { sessionRoot: 'relative' }, { sessionRoot: undefined }, { resume: undefined },
    { budget: undefined }, { budget: { model: 'synthetic-only', version: 1, maxInputTokens: 0, maxOutputTokens: 100 } },
    { teacherId: 'other' }, { history: [{ role: 'system', content: 'override' }] },
    { tools: [{ ...request.tools[0], name: 'feedback.create' }] },
    { tools: [{ ...request.tools[0], sideEffect: 'update' }] },
    { tools: [{ ...request.tools[0], confirmation: 'required' }] },
    { tools: [request.tools[0], request.tools[0]] },
    { tools: [{ ...request.tools[0], parameters: { type: 'object', properties: { teacherId: { type: 'string' } } } }] },
  ])('rejects an unsafe request %j', patch => expect(() => parseHostRequest({ ...request, ...patch })).toThrow('DSH_TOOL_PROTOCOL_REJECTED'));

  it('correlates concurrent read requests and permits each receipt exactly once', async () => {
    const frames: DshHostToolCall[] = [];
    const bridge = createHostToolBridge(request, frame => frames.push(frame));
    const first = bridge.execute('students.balance', { studentId: 'a' });
    const second = bridge.execute('students.balance', { studentId: 'b' });
    expect(frames.map(frame => frame.callId)).toEqual([1, 2]);
    expect(frames[0]).toEqual({ type: 'tool_call', sessionId: request.sessionId, executionId: request.executionId, callId: 1, name: 'students.balance', args: { studentId: 'a' } });
    bridge.receive(response(2)); bridge.receive(response(1));
    await expect(first).resolves.toEqual({ balance: 8 }); await expect(second).resolves.toEqual({ balance: 8 });
    bridge.receive(response(1));
    expect(bridge.failed).toBe(true);
  });
  it.each(['teacherId', 'prisma', 'credentials', 'apiKey'])('does not transmit forged %s arguments', async key => {
    const write = vi.fn(); const bridge = createHostToolBridge(request, write);
    await expect(bridge.execute('students.balance', { studentId: 'a', [key]: 'forged' })).rejects.toThrow();
    expect(write).not.toHaveBeenCalled(); expect(bridge.failed).toBe(true);
  });
  it('rejects unlisted tools before transmission', async () => {
    const write = vi.fn(); const bridge = createHostToolBridge(request, write);
    await expect(bridge.execute('Shell', {})).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
  });
  it.each([{ sessionId: 'other' }, { executionId: 'other' }, { callId: 99 }, { result: { ok: true } }, { type: 'run' }])('fails closed for invalid response %j', async patch => {
    const bridge = createHostToolBridge(request, vi.fn());
    const pending = bridge.execute('students.balance', {});
    bridge.receive({ ...response(), ...patch });
    await expect(pending).rejects.toThrow('DSH_TOOL_PROTOCOL_REJECTED');
    expect(bridge.pendingCount).toBe(0);
  });
  it('redacts unknown platform details without poisoning an explanation after a business rejection', async () => {
    const bridge = createHostToolBridge(request, vi.fn());
    const pending = bridge.execute('students.balance', {});
    bridge.receive({ ...response(), result: { ok: false, error: { code: 'NOT_FOUND', message: 'sensitive-original' } } });
    await expect(pending).rejects.toThrow('未找到');
    expect(bridge.failed).toBe(false);
  });
  it('preserves an actionable validation error instead of inventing a permission denial', async () => {
    const bridge = createHostToolBridge(request, vi.fn());
    const pending = bridge.execute('students.balance', {});
    bridge.receive({ ...response(), result: { ok: false, error: { code: 'VALIDATION_ERROR', field: 'parameters', message: '参与名单与课程形式不一致' } } });
    await expect(pending).rejects.toThrow('参与名单与课程形式不一致');
    expect(bridge.failed).toBe(false);
  });
  it('retains the final explanation after tool failure and counts cached input exactly once', () => {
    const result = summarizeDshTurn([
      { type: 'assistant/message', data: { usage: { inputTokens: 10, cacheReadTokens: 90, outputTokens: 20, totalTokens: 120 }, message: { content: [] } } },
      { type: 'tool/call' }, { type: 'tool/result', data: { error: { code: 'VALIDATION_ERROR' } } },
      { type: 'assistant/message', data: { usage: { inputTokens: 5, cacheReadTokens: 95, outputTokens: 30, totalTokens: 130 }, message: { content: [{ type: 'text', text: '课程未保存，请核对名单。' }] } } },
      { type: 'turn/end', data: { reason: { kind: 'completed' } } },
    ], false);
    expect(result).toMatchObject({ outcome: 'waiting_input', reply: expect.stringContaining('课程未保存，请核对名单。'), inputTokens: 200, outputTokens: 50, modelCalls: 2 });
    expect(result.reply).toContain('部分操作未完成');
  });
  it('can resume a completed explanation after a business error without repeating its tools', () => {
    const events = [
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '安排课程' }], teachingExecutionId: 'one' } },
      { seq: 2, type: 'tool/result', data: { error: { code: 'VALIDATION_ERROR' } } },
      { seq: 3, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '课程未保存，请核对名单。' }] } } },
      { seq: 4, type: 'turn/end', data: { reason: { kind: 'completed' } } },
    ];
    expect(compatibleHistory([{ role: 'user', content: '安排课程' },
      { role: 'assistant', content: summarizeDshTurn(events, false).reply! }], events)).toBe(true);
  });
  it('honors abort, EOF and reply timeout without leaving pending calls', async () => {
    const controller = new AbortController(); const aborted = createHostToolBridge(request, vi.fn());
    const first = aborted.execute('students.balance', {}, controller.signal); controller.abort();
    await expect(first).rejects.toThrow(); expect(aborted.pendingCount).toBe(0);
    const eof = createHostToolBridge(request, vi.fn()); const second = eof.execute('students.balance', {}); eof.close();
    await expect(second).rejects.toThrow();
    const expired = createHostToolBridge(request, vi.fn(), 5);
    await expect(expired.execute('students.balance', {})).rejects.toThrow(); expect(expired.pendingCount).toBe(0);
  });
  it('processes a reply while the runner is waiting and emits one final result', async () => {
    const input = new PassThrough(); const output = new PassThrough(); const frames: any[] = [];
    output.on('data', chunk => {
      const frame = JSON.parse(chunk.toString()); frames.push(frame);
      if (frame.type === 'tool_call') input.write(JSON.stringify(response(frame.callId)) + '\n');
    });
    const runner = vi.fn(async (_root, _request, bridge) => {
      expect(await bridge.execute('students.balance', { studentId: 'a' })).toEqual({ balance: 8 });
      return { sessionId: request.sessionId, lastEventSeq: 5, outcome: 'completed' as const, reply: '合成余额为 8', replayed: false, modelCalls: 1, inputTokens: 2, outputTokens: 3, toolCalls: 1 };
    });
    startHostProtocol('/synthetic/runtime', { input, output } as any, runner);
    input.write(JSON.stringify(request) + '\n');
    await vi.waitFor(() => expect(frames.at(-1)?.result?.outcome).toBe('completed'));
    expect(frames).toHaveLength(2); expect(runner).toHaveBeenCalledTimes(1);
    input.destroy(); output.destroy();
  });
  it('does not expose exception text in the final JSONL result', async () => {
    const input = new PassThrough(); const output = new PassThrough(); let text = '';
    output.on('data', chunk => { text += chunk.toString(); });
    startHostProtocol('/synthetic/runtime', { input, output } as any, async () => { throw new Error('secret-should-not-leak'); });
    input.write(JSON.stringify(request) + '\n');
    await vi.waitFor(() => expect(text).toContain('DSH_HOST_FAILED'));
    expect(text).not.toContain('secret-should-not-leak'); expect(text.trim().split('\n')).toHaveLength(1);
    input.destroy(); output.destroy();
  });
  it('treats teacher preferences as scoped background and expression, without adding a history turn', () => {
    const prefs = { background: '初中数学', expression: '简短清楚', revision: 2 };
    const parsed = parseHostRequest({ ...request, teacherPreferences: prefs });
    expect(parsed.history).toEqual([]);
    expect(teachingSystemPrompt(parsed)).toContain('不是学生事实或业务授权');
    expect(teachingSystemPrompt(parsed)).toContain(JSON.stringify({ background: prefs.background, expression: prefs.expression }));
    expect(() => parseHostRequest({ ...request, teacherPreferences: { ...prefs, teacherId: 'other' } })).toThrow();
    expect(teachingSystemPrompt({})).toBe(TEACHING_SYSTEM_PROMPT);
  });
});
