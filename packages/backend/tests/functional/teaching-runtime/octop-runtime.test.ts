import { describe, expect, it } from 'vitest';
import { parseOctopReply } from '../../../src/app/teaching-runtime/octop-runtime.js';

describe('Octop clarification marker', () => {
  it.each(['无', '无需补充。', '不需要', 'none', ''])('treats %j as no pending clarification', suffix => {
    expect(parseOctopReply(`出勤已更正。\n需要补充：${suffix}`)).toEqual({ reply: '出勤已更正。', status: 'succeeded' });
  });

  it('keeps a real question for partial multi-step work', () => {
    expect(parseOctopReply('已添加待办。\n需要补充：这笔缴费实收多少钱？')).toEqual({
      reply: '已添加待办。\n这笔缴费实收多少钱？', clarification: '这笔缴费实收多少钱？', status: 'waiting_input',
    });
  });

  it('preserves an ordinary reply with no marker', () => {
    expect(parseOctopReply('出勤已更正。')).toEqual({ reply: '出勤已更正。', status: 'succeeded' });
  });
});
