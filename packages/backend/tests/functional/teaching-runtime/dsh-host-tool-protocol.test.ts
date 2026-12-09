import { PassThrough } from 'node:stream';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createHostToolBridge, parseHostRequest, startHostProtocol, TEACHING_SYSTEM_PROMPT, teachingSystemPrompt, summarizeDshTurn, compatibleHistory } from '../../../../../scripts/dsh-teaching-host.js';
import { DSH_HOST_FRAME_MAX_BYTES, DSH_HOST_PROTOCOL_VERSION, DSH_HOST_REQUEST_CHUNK_BYTES, type DshHostRunRequest, type DshHostToolCall } from '../../../src/app/teaching-runtime/dsh-adapter-contract.js';

const request: DshHostRunRequest = {
  sessionId: 'synthetic-session', sessionRoot: '/tmp/synthetic-dsh-session', executionId: 'synthetic-execution', resume: false,
  message: '查询合成学生余额', model: 'synthetic-only', history: [],
  budget: { model: 'synthetic-only', version: 1, maxInputTokens: 50000, maxOutputTokens: 1000 },
  tools: [{ name: 'students.balance', description: '查询余额', sideEffect: 'read', parameters: { type: 'object', properties: { studentId: { type: 'string' } }, required: ['studentId'] } }],
};
const response = (callId = 1) => ({ type: 'tool_result', sessionId: request.sessionId, executionId: request.executionId, callId, result: { ok: true, value: { balance: 8 } } });
const requestFrames = (value: DshHostRunRequest, requestId = 'synthetic-request') => {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  const chunks = Array.from({ length: Math.ceil(body.length / DSH_HOST_REQUEST_CHUNK_BYTES) }, (_, sequence) => {
    const bytes = body.subarray(sequence * DSH_HOST_REQUEST_CHUNK_BYTES, (sequence + 1) * DSH_HOST_REQUEST_CHUNK_BYTES);
    return { type: 'request_chunk', requestId, sequence, data: bytes.toString('base64') };
  });
  const sha256 = createHash('sha256').update(body).digest('hex');
  return [
    { type: 'request_start', protocolVersion: DSH_HOST_PROTOCOL_VERSION, requestId, totalBytes: body.length, chunkCount: chunks.length, sha256 },
    ...chunks,
    { type: 'request_end', requestId, totalBytes: body.length, chunkCount: chunks.length, sha256 },
  ];
};
const sendFrames = (input: PassThrough, frames: unknown[]) => input.write(frames.map(frame => `${JSON.stringify(frame)}\n`).join(''));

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
    expect(TEACHING_SYSTEM_PROMPT).toContain('students.create 直写已停用');
    expect(TEACHING_SYSTEM_PROMPT).toContain('不得直写，只追问或走相应确认流程');
    expect(TEACHING_SYSTEM_PROMPT).toContain('teacher.usage.budget');
    expect(TEACHING_SYSTEM_PROMPT).toContain('不得改用 scheduling.prepare 或备忘代替结算');
    expect(TEACHING_SYSTEM_PROMPT).toContain('不沿用历史回复的旧限制');
  });
  it('accepts an explicit read-only request without teacher identity or credentials', () => {
    expect(parseHostRequest(request)).toEqual(request);
    expect(parseHostRequest({ ...request, tools: [] }).tools).toEqual([]);
  });
  it('keeps replies concise while asking only the missing business fields together', () => {
    expect(TEACHING_SYSTEM_PROMPT).toContain('回复直接给结果、缺少的字段或下一步');
    expect(TEACHING_SYSTEM_PROMPT).toContain('不要在正文再抄一遍确认卡');
    expect(TEACHING_SYSTEM_PROMPT).toContain('一次只问1–3个明确问题');
    expect(TEACHING_SYSTEM_PROMPT).toContain('不复述已明确的整段需求，直接列出缺失问题');
    expect(TEACHING_SYSTEM_PROMPT).toContain('已有信息不要重复询问');
    expect(TEACHING_SYSTEM_PROMPT).toContain('不能为减少问题而猜付款日、历史日期或实际参加名单');
    expect(TEACHING_SYSTEM_PROMPT).toContain('以工具实际回执为准');
  });
  it('applies the known weekly start default without asking another intake question', () => {
    expect(TEACHING_SYSTEM_PROMPT).toContain('直接省略startDate，让平台按北京时间建议最近尚未开始的一次并列入确认卡');
    expect(TEACHING_SYSTEM_PROMPT).toContain('不得把周课起始日作为缺失项单独追问');
    expect(TEACHING_SYSTEM_PROMPT).toContain('此规则同样适用于完整建档安排');
  });
  it('reports verified idempotent replay concisely without inventing a double-booking warning', () => {
    expect(TEACHING_SYSTEM_PROMPT).toContain('先查本轮正式结果或保存回执');
    expect(TEACHING_SYSTEM_PROMPT).toContain('证实已保存后只答“已保存，未重复记账”及本轮必要余额');
    expect(TEACHING_SYSTEM_PROMPT).toContain('不警告重复保存会生成重复记录或多记一笔，不添加劝阻理由');
    expect(TEACHING_SYSTEM_PROMPT).toContain('不用“落库”等内部词');
  });
  it('prepares one complete intake draft with stable references before any formal write', () => {
    expect(TEACHING_SYSTEM_PROMPT).toContain('只用 students.intake.prepare 整合一张完整确认卡');
    expect(TEACHING_SYSTEM_PROMPT).toContain('确认前不新增正式学生、不记缴费、不建课、不扣课');
    expect(TEACHING_SYSTEM_PROMPT).toContain('不要先调用 students.create');
    expect(TEACHING_SYSTEM_PROMPT).toContain('新学生使用本次草稿稳定key关联');
    expect(TEACHING_SYSTEM_PROMPT).toContain('studentKey引用同一草稿key');
    expect(TEACHING_SYSTEM_PROMPT).toContain('不能要求教师先单独确认建档或缴费');
    expect(TEACHING_SYSTEM_PROMPT).toContain('每堂历史课实际成员/出勤/扣次以及保存后的课时余额');
    expect(TEACHING_SYSTEM_PROMPT).toContain('一次排课填写onceSchedule的day/start/end/participants，不得改成周课');
    expect(TEACHING_SYSTEM_PROMPT).toContain('未要求的部分省略且不追问');
    expect(TEACHING_SYSTEM_PROMPT).toContain('即使整份草稿只有一名学生，也必须填写historyFormat为小班');
    expect(TEACHING_SYSTEM_PROMPT).toContain('不能只在weeklySchedules或onceSchedule的format中填写');
    expect(TEACHING_SYSTEM_PROMPT).toContain('教师明确单价时按人民币每节填写unitPriceCents整数分');
    expect(TEACHING_SYSTEM_PROMPT).toContain('新周课使用weeklySchedules数组');
    expect(TEACHING_SYSTEM_PROMPT).toContain('仅兼容旧确认卡中的单数weeklySchedule');
    expect(TEACHING_SYSTEM_PROMPT).toContain('多人小班中某一堂只有一人参加仍保持小班');
    expect(TEACHING_SYSTEM_PROMPT).not.toContain('建档确认保存后重新查询编号');
    expect(TEACHING_SYSTEM_PROMPT).not.toContain('缴费必须确认保存并重新查余额');
  });
  it('asks for the teacher’s explicit choice when queried names are ambiguous', () => {
    expect(TEACHING_SYSTEM_PROMPT).toContain('让教师明确选择');
    expect(TEACHING_SYSTEM_PROMPT).toContain('不由模型自行选一个studentId');
    expect(TEACHING_SYSTEM_PROMPT).toContain('不把模型选的编号当作教师已选择');
    expect(TEACHING_SYSTEM_PROMPT).toContain('教师已有明确选择时沿用，不重复询问');
  });
  it('numbers same-name candidates in persisted query order instead of trusting assistant-created choices', () => {
    expect(TEACHING_SYSTEM_PROMPT).toContain('按本轮students.list返回的同名同年级候选原顺序编号1、2');
    expect(TEACHING_SYSTEM_PROMPT).toContain('不得自行重排候选');
    expect(TEACHING_SYSTEM_PROMPT).toContain('教师回答“用第二个”时，由服务端依据真实持久students.list查询结果绑定');
    expect(TEACHING_SYSTEM_PROMPT).toContain('不依赖助手文本的编号或顺序');
  });
  it('accepts the intake proposal but rejects direct composite writes by the model', () => {
    const parsed = parseHostRequest({ ...request, tools: [{
      name: 'students.intake.prepare', description: '准备完整安排确认卡', sideEffect: 'create',
      parameters: { type: 'object', properties: { students: { type: 'array' } }, required: ['students'] },
    }] });
    expect(parsed.tools[0]).toMatchObject({ name: 'students.intake.prepare', sideEffect: 'create' });
    expect(() => parseHostRequest({ ...request, tools: [{ ...parsed.tools[0], name: 'students.intake' }] })).toThrow('DSH_TOOL_PROTOCOL_REJECTED');
  });
  it('rejects the retired direct student creation capability', () => {
    expect(() => parseHostRequest({ ...request, tools: [{
      name: 'students.create', description: '旧直写入口', sideEffect: 'create', parameters: { type: 'object' },
    }] })).toThrow('DSH_TOOL_PROTOCOL_REJECTED');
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
  it.each([
    ['history.31', '这次要补 31 堂课，一次最多能补 30 堂。这次没有补录，也没扣课时。先发前 30 堂课的补录要求，看到已保存后，再发剩下的 1 堂。'],
    ['students.201', '这次名单上有 201 人，一次最多能新增 200 人。这次没有新增学生档案。先发前 200 人的名单，看到已保存后，再发剩下的 1 人。'],
    ['history.61', '这次要补 61 堂课，一次最多能补 30 堂。这次没有补录，也没扣课时。先发前 30 堂课的补录要求，看到已保存后，剩下的 31 堂再分几次发，每次最多 30 堂。'],
  ])('forwards the safe batch rejection %s and drops internal error text', async (reason, notice) => {
    const bridge = createHostToolBridge(request, vi.fn());
    const pending = bridge.execute('students.balance', {});
    bridge.receive({ ...response(), result: { ok: false, error: {
      code: 'VALIDATION_ERROR', field: `teachingBatchLimit.${reason}`, message: 'sensitive-original',
    } } });
    await expect(pending).rejects.toThrow(`VALIDATION_ERROR: ${notice}`);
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
  it('assembles exact bounded multipart UTF-8 JSON before launching the host', async () => {
    const input = new PassThrough(); const output = new PassThrough(); const frames: any[] = [];
    const bodyRequest = { ...request, history: [{ role: 'user' as const, content: '课堂资料🙂'.repeat(110_000) }] };
    const wireFrames = requestFrames(bodyRequest);
    expect(Buffer.byteLength(JSON.stringify(wireFrames[0]))).toBeLessThan(DSH_HOST_FRAME_MAX_BYTES);
    expect(Math.max(...wireFrames.map(frame => Buffer.byteLength(JSON.stringify(frame))))).toBeLessThan(DSH_HOST_FRAME_MAX_BYTES);
    output.on('data', chunk => frames.push(JSON.parse(chunk.toString())));
    const runner = vi.fn(async (_root, parsedRequest) => ({ sessionId: parsedRequest.sessionId, lastEventSeq: 1, outcome: 'completed' as const,
      reply: '已接收', replayed: false, modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 0 }));
    startHostProtocol('/synthetic/runtime', { input, output } as any, runner);
    sendFrames(input, wireFrames);
    await vi.waitFor(() => expect(frames.at(-1)?.result?.reply).toBe('已接收'));
    expect(runner).toHaveBeenCalledTimes(1);
    expect(runner.mock.calls[0]![1].history).toEqual(bodyRequest.history);
    input.destroy(); output.destroy();
  });
  it.each([
    'legacy single JSON body',
    'chunk before start',
    'out-of-order chunks',
    'missing chunk',
    'end digest mismatch',
    'chunk body mismatch',
  ])('rejects malformed multipart input before launching the host: %s', async scenario => {
    const input = new PassThrough(); const output = new PassThrough(); let responseText = '';
    const runner = vi.fn();
    output.on('data', chunk => { responseText += chunk.toString(); });
    startHostProtocol('/synthetic/runtime', { input, output } as any, runner as any);
    const frames = requestFrames(request);
    let malformed: unknown[];
    if (scenario === 'legacy single JSON body') malformed = [request];
    else if (scenario === 'chunk before start') malformed = [frames[1]];
    else if (scenario === 'out-of-order chunks') {
      const large = requestFrames({ ...request, history: [{ role: 'user', content: 'x'.repeat(DSH_HOST_REQUEST_CHUNK_BYTES + 1) }] });
      malformed = [large[0], large[2], ...large.slice(3)];
    } else if (scenario === 'missing chunk') malformed = [frames[0], frames.at(-1)];
    else if (scenario === 'end digest mismatch') malformed = [frames[0], ...frames.slice(1, -1), { ...frames.at(-1), sha256: '0'.repeat(64) }];
    else malformed = [frames[0], { ...frames[1], data: `${(frames[1] as any).data}A` }];
    sendFrames(input, malformed);
    await vi.waitFor(() => expect(responseText).toContain('DSH_HOST_PROTOCOL_REJECTED'));
    expect(runner).not.toHaveBeenCalled();
    input.destroy(); output.destroy();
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
    sendFrames(input, requestFrames(request));
    await vi.waitFor(() => expect(frames.at(-1)?.result?.outcome).toBe('completed'));
    expect(frames).toHaveLength(2); expect(runner).toHaveBeenCalledTimes(1);
    input.destroy(); output.destroy();
  });
  it('does not expose exception text in the final JSONL result', async () => {
    const input = new PassThrough(); const output = new PassThrough(); let text = '';
    output.on('data', chunk => { text += chunk.toString(); });
    startHostProtocol('/synthetic/runtime', { input, output } as any, async () => { throw new Error('secret-should-not-leak'); });
    sendFrames(input, requestFrames(request));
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
    expect(teachingSystemPrompt({})).toContain(TEACHING_SYSTEM_PROMPT);
    expect(teachingSystemPrompt({})).not.toContain('以下 JSON 是偏好资料');
  });
  it.each(['UTC', 'America/Los_Angeles', 'Asia/Tokyo'])('renders the same full Beijing clock across host timezone %s and UTC day rollover', timezone => {
    const previous = process.env.TZ;
    process.env.TZ = timezone;
    try {
      const prompt = teachingSystemPrompt({}, new Date('2026-10-02T16:05:06Z'));
      expect(prompt).toContain('本轮当前北京时间：2026-10-03 00:05:06 Asia/Shanghai');
      expect(prompt).toBe(teachingSystemPrompt({}, new Date('2026-10-02T09:05:06-07:00')));
      expect(prompt).toContain('结束时间不晚于此刻才算已结束');
      expect(prompt).toContain('今天的课如果已经结束，应计入最近的已结束课程');
      expect(prompt).toContain('不要求教师重报已知事实');
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });
  it.each([
    ['2026-10-03T07:59:59Z', '2026-10-03 15:59:59'],
    ['2026-10-03T08:00:00Z', '2026-10-03 16:00:00'],
    ['2026-10-03T08:00:01Z', '2026-10-03 16:00:01'],
  ])('exposes seconds before, at and after the Saturday lesson end: %s', (instant, expected) => {
    const prompt = teachingSystemPrompt({ teacherPreferences: { background: '高二数学', expression: '简短', revision: 1 } }, new Date(instant));
    expect(prompt).toContain(`本轮当前北京时间：${expected} Asia/Shanghai`);
    expect(prompt).toContain('尚未到结束时间则不计入，不要仅因日期是今天就排除');
    expect(prompt).toContain('不是学生事实或业务授权');
  });
});
