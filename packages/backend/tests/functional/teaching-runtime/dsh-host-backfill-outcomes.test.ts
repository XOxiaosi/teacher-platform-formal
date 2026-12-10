import { describe, expect, it } from 'vitest';
import { summarizeDshTurn } from '../../../../../scripts/dsh-teaching-host.js';

const session = { day: '2026-09-05', start: '19:00', end: '21:00', attendances: [{ studentId: 'a', status: 'attended', deductionUnits: 1 }] };
const saved = { status: 'saved', saved: true, executionSource: 'agent-autosave', writeId: 'real-platform-receipt', summary: '已保存1堂' };
function pair(seq: number, args: unknown, value: unknown, failed = false): any[] {
  const callId = `call-${seq}`;
  return [
    { type: 'tool/call', seq, data: { turn: 2, step: seq, callId, name: 'lessons_backfillGroupComplete_prepare', arguments: JSON.stringify(args) } },
    { type: 'tool/result', seq: seq + 1, sourceEventSeqs: [seq], data: { turn: 2, step: seq, message: {
      source: { kind: 'tool', callId }, content: [{ type: 'tool-result', toolCallId: callId, isError: failed,
        content: [{ type: 'text', text: failed ? value : JSON.stringify(value) }] }],
    } } },
  ];
}
function events(value: unknown = saved, secondSession = session) {
  return [...pair(4, { format: '小班', sessions: [session], intent: '初次提交' }, 'Error: VALIDATION_ERROR: 小班补录的形式已固定，请移除 format 字段', true),
    ...pair(8, { sessions: [secondSession], intent: '修正多余字段' }, value),
    { type: 'assistant/message', seq: 12, data: { turn: 2, usage: { inputTokens: 12, outputTokens: 3, totalTokens: 15 }, message: { content: [{ type: 'text', text: '工具结果已返回' }] } } },
    { type: 'turn/end', seq: 13, data: { turn: 2, reason: { kind: 'completed' } } }];
}
describe('小班补录参数修正后的真实工具事件结算', () => {
  it.each([saved, { status: 'needs_clarification', saved: false, question: '哪堂缺勤？' },
    { status: 'pending_confirmation', saved: false, pendingActionId: 'platform-pending' }])('只消除已由同事项正式结果解决的格式错误', value => {
    const source = events(value), before = structuredClone(source);
    expect(summarizeDshTurn(source, false)).toMatchObject({ outcome: 'completed', reply: '工具结果已返回', modelCalls: 1, inputTokens: 12, outputTokens: 3 });
    expect(source).toEqual(before);
  });
  it.each([
    { ...session, day: '2026-09-12' },
    { ...session, attendances: [{ studentId: 'b', status: 'attended', deductionUnits: 1 }] },
    { ...session, attendances: [{ studentId: 'a', status: 'attended', deductionUnits: 2 }] },
  ])('其他课程、学生或扣次的成功不能抹掉失败', changed => {
    expect(summarizeDshTurn(events(saved, changed), false).outcome).toBe('waiting_input');
  });
  it.each(['source', 'step', 'unknown', 'no-receipt', 'other-error'])('保留不相关或未核实的结果：%s', mutation => {
    const source = events();
    if (mutation === 'source') source[3].sourceEventSeqs = [99];
    if (mutation === 'step') source[3].data.step = 99;
    if (mutation === 'unknown') source[1].data.error = { code: 'TOOL_OUTCOME_UNKNOWN' };
    if (mutation === 'no-receipt') source[3].data.message.content[0].content[0].text = JSON.stringify({ saved: true });
    if (mutation === 'other-error') source[1].data.message.content[0].content[0].text = 'Error: INTERNAL_ERROR: 保存结果未知';
    expect(summarizeDshTurn(source, false).outcome).toBe('waiting_input');
  });
});
