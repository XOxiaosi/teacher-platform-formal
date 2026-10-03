import { describe, expect, it } from 'vitest';
import { compatibleHistory, summarizeDshTurn } from '../../../../../scripts/dsh-teaching-host.js';

// Public replies are projected separately from the untouched DSH event history.
const cardReply = '已整理好，请核对下方完整安排后确认。';
const verboseReply = '完整安排如下：小a和小吧建档、缴费、周课与历史记录，请核对下方卡片。';
function toolEvents(name = 'students_intake_prepare', payload: unknown = {
  status: 'pending_confirmation', saved: false, pendingActionId: 'synthetic-pending', toolCallId: 'intake:synthetic:0', summary: '完整安排',
}, seq = 25, step = 2) {
  const callId = `synthetic-call-${seq}`;
  return [
    { type: 'tool/call', seq, data: { turn: 2, step, callId, name, arguments: '{}' } },
    { type: 'tool/result', seq: seq + 1, sourceEventSeqs: [seq], data: { turn: 2, step, message: {
      source: { kind: 'tool', callId }, role: 'user', content: [{ type: 'tool-result', toolCallId: callId, isError: false,
        content: [{ type: 'text', text: JSON.stringify(payload) }] }],
    } } },
  ];
}
function finalEvents(reply = verboseReply, reason = 'completed'): any[] {
  return [
    { type: 'assistant/message', seq: 30, data: { turn: 2, step: 4,
      usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 }, message: { content: [{ type: 'text', text: reply }] } } },
    { type: 'turn/end', seq: 31, data: { turn: 2, reason: { kind: reason } } },
  ];
}
function preparedEvents() { return [...toolEvents(), ...finalEvents()]; }

describe('intake confirmation reply projection from real DSH event shapes', () => {
  it('uses the correlated successful card and keeps raw history plus usage intact', () => {
    const events = [...toolEvents('students_list', { items: [], total: 0 }, 20, 1), ...toolEvents(),
      ...toolEvents('students_balance', { balance: 0 }, 27, 3), ...finalEvents()];
    const original = structuredClone(events);
    expect(summarizeDshTurn(events, false, true)).toMatchObject({ outcome: 'completed', reply: cardReply,
      modelCalls: 1, inputTokens: 10, outputTokens: 20, toolCalls: 3 });
    expect(events).toEqual(original);
  });
  it.each(['cancelled', 'error', 'max-tokens', 'interrupted'])('preserves raw text for incomplete outcome %s', reason => {
    expect(summarizeDshTurn([...toolEvents(), ...finalEvents(verboseReply, reason)], false, true).reply).toBe(verboseReply);
  });
  it('retains protocol failure and tool failure rather than displaying a ready card', () => {
    expect(summarizeDshTurn(preparedEvents(), true, true)).toMatchObject({ outcome: 'failed', reply: null });
    for (const error of [
      { type: 'tool/result', data: { error: { code: 'TOOL_OUTCOME_UNKNOWN' } } },
      { type: 'tool/result', data: { message: { content: [{ type: 'tool-result', isError: true }] } } },
    ]) {
      const result = summarizeDshTurn([error, ...preparedEvents()], false, true);
      expect(result.outcome).toBe('waiting_input');
      expect(result.reply).toContain(verboseReply);
      expect(result.reply).toContain('部分操作未完成');
    }
  });
  it.each([
    ['another tool', (events: any[]) => { events[0].data.name = 'scheduling_prepare'; }],
    ['call turn', (events: any[]) => { events[0].data.turn = 1; }],
    ['result turn', (events: any[]) => { events[1].data.turn = 1; }],
    ['result step', (events: any[]) => { events[1].data.step = 3; }],
    ['result source kind', (events: any[]) => { events[1].data.message.source.kind = 'assistant'; }],
    ['result source call', (events: any[]) => { events[1].data.message.source.callId = 'other'; }],
    ['block call', (events: any[]) => { events[1].data.message.content[0].toolCallId = 'other'; }],
    ['call source seq', (events: any[]) => { events[1].sourceEventSeqs = [20]; }],
    ['missing source seq', (events: any[]) => { delete events[1].sourceEventSeqs; }],
    ['result before call', (events: any[]) => { events[1].seq = 24; }],
    ['result after turn', (events: any[]) => { events[1].seq = 32; }],
    ['missing ending seq', (events: any[]) => { delete events[3].seq; }],
    ['missing successful flag', (events: any[]) => { delete events[1].data.message.content[0].isError; }],
    ['malformed result', (events: any[]) => { events[1].data.message.content[0].content[0].text = 'not-json'; }],
  ] as const)('does not infer a card from mismatched %s', (_label, mutate) => {
    const events: any[] = preparedEvents();
    mutate(events);
    expect(summarizeDshTurn(events, false, true).reply).toBe(verboseReply);
  });
  it.each([
    { status: 'already_saved', saved: true }, { status: 'outcome_unknown', saved: false },
    { status: 'failed', saved: false }, { status: 'pending_confirmation', saved: true, pendingActionId: 'pending' },
    { status: 'pending_confirmation', saved: false },
    { result: { status: 'pending_confirmation', saved: false, pendingActionId: 'pending' } },
  ])('keeps non-ready payload %j and ordinary results untouched', payload => {
    const reply = '已保存，未重复记账。小a剩7节，小吧剩13节。';
    expect(summarizeDshTurn([...toolEvents('students_intake_prepare', payload), ...finalEvents(reply)], false, true).reply).toBe(reply);
  });
  it('does not trust a model statement that a card exists', () => {
    expect(summarizeDshTurn(finalEvents(verboseReply), false, true).reply).toBe(verboseReply);
  });
  it('compares persisted raw turns with the canonical platform reply without altering them', () => {
    const events = [{ seq: 1, type: 'user/message', data: { teachingExecutionId: 'current-intake',
      content: [{ type: 'text', text: '补齐日期' }] } }, ...preparedEvents()];
    expect(compatibleHistory([{ role: 'user', content: '补齐日期' }, { role: 'assistant', content: cardReply }], events, true)).toBe(true);
    expect(events.at(-2)?.data?.message.content[0].text).toBe(verboseReply);
  });
});

// Exact synthetic replies captured in the two actual A08 model runs.
const firstReplies = [
  '已查到目前没有已有学生，两名都按新生建档。还缺两项就能整理完整确认卡：\n\n1. **缴费日期**：小a（10课时）和小吧（15课时）分别在哪天预交的？\n2. **历史补课日期**：小a上过的3次、小吧上过的2次要补录，请给出各自的具体日期（如果是共同上的，说明哪几次一起上、哪次只有一人上）。\n\n其余已记：每周六14:00–16:00（起始日让平台按最近的周六给建议）；每次课260，小a预交2600、小吧预交3900；历史出勤每次扣1课时。',
  '名单里没有这两个学生，按新生建档。还缺两项，补齐后就能出确认卡：\n\n1. 小a、小吧的缴费日期分别是哪天？（同日请说明）\n2. 小a已上的三次、小吧已上的两次，分别是哪几个周六？请按人列出日期（例如：小a 9/12、9/19、9/26；小吧 9/19、9/26）。历史课时间默认沿用下午2-4点，若不同请注明。\n\n已确定的部分：高二新生，每周六14:00-16:00小班；小a预交10节2600元、小吧预交15节3900元，每次260元；历史出勤每次扣1节，保存后余额预计小a 7节、小吧13节。',
];
describe('intake missing-field question projection', () => {
  it.each(firstReplies)('preserves the actual questions and removes the known summary', reply => {
    const expected = reply.split('\n\n')[1];
    const events = finalEvents(reply);
    const before = structuredClone(events);
    const result = summarizeDshTurn(events, false, true);
    expect(result).toMatchObject({ outcome: 'completed', reply: expected });
    expect(result.reply!.length).toBeLessThanOrEqual(180);
    expect(result.reply).not.toMatch(/其余已记|已确定的部分/);
    expect(events).toEqual(before);
    expect(summarizeDshTurn(events, false).reply).toBe(reply);
  });
  it('preserves multiline question details and separated numbered questions', () => {
    const reply = '还缺三个字段：\n1. 缴费日期是哪天？\n   两名学生可分别填写。\n\n2. 请给出历史日期。\n   只列实际参加的学生。\n\n3. 请说明两笔缴费是否同日。\n\n已确定：每周六。';
    expect(summarizeDshTurn(finalEvents(reply), false, true).reply).toBe('1. 缴费日期是哪天？\n   两名学生可分别填写。\n2. 请给出历史日期。\n   只列实际参加的学生。\n3. 请说明两笔缴费是否同日。');
  });
  it.each([
    '已保存。\n1. 小a剩7节。\n2. 小吧剩13节。',
    '还缺缴费日期，请补充。',
    '还缺两项：\n- 请给出缴费日期。\n- 请给出历史日期。',
    '还缺两项：\n1、请给出缴费日期。\n2、请给出历史日期。',
    '还缺两项：\n1. 请给出缴费日期。\n3. 请给出历史日期。',
    '还缺四项：\n1. 日期？\n2. 金额？\n3. 次数？\n4. 名单？',
    '还缺两项：\n1. 小a剩7节。\n2. 小吧剩13节。',
    '还缺两项：\n1. 日期？\n\n这部分另有安排。\n2. 金额？',
    '查询失败，还缺日期：\n1. 请给出日期。',
    '已有课程冲突，还缺日期：\n1. 请给出日期。',
    '还缺同名学生选择。查到两位高二小明：1号在甲校，2号在乙校。\n\n1. 请确认使用哪位小明？',
  ])('falls back without guessing for unrecognized, result or conflict text: %s', reply => {
    expect(summarizeDshTurn(finalEvents(reply), false, true).reply).toBe(reply);
  });
  it('preserves missing-field wording for failed or unknown turns and already-saved receipts', () => {
    const reply = firstReplies[0];
    expect(summarizeDshTurn(finalEvents(reply, 'max-tokens'), false, true).reply).toBe(reply);
    expect(summarizeDshTurn(finalEvents(reply), true, true)).toMatchObject({ outcome: 'failed', reply: null });
    const failure = { type: 'tool/result', data: { error: { code: 'VALIDATION_ERROR' } } };
    expect(summarizeDshTurn([failure, ...finalEvents(reply)], false, true).reply).toContain(reply);
    expect(summarizeDshTurn([...toolEvents('students_intake_prepare', { status: 'already_saved', saved: true }),
      ...finalEvents(reply)], false, true).reply).toBe(reply);
  });
  it('compares projected retry history, but never reprojects platform-seeded unrelated history', () => {
    const events: any[] = [{ type: 'user/message', seq: 1, data: { teachingExecutionId: 'current-intake',
      content: [{ type: 'text', text: '安排学生' }] } }, ...finalEvents(firstReplies[0])];
    const expected = [{ role: 'user' as const, content: '安排学生' },
      { role: 'assistant' as const, content: firstReplies[0].split('\n\n')[1] }];
    expect(compatibleHistory(expected, events, true)).toBe(true);
    events[0].data.teachingExecutionId = 'platform-history:1';
    expect(compatibleHistory([{ ...expected[0] }, { role: 'assistant', content: firstReplies[0] }], events, true)).toBe(true);
  });
});
