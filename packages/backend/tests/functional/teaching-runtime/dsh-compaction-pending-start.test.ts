import { describe, expect, it } from 'vitest';
import { compactionSourceDigest, compatibleHistory, deriveCompactionSources, hasVerifiedCompactionSources } from '../../../../../scripts/dsh-teaching-compaction.js';

describe('compaction provenance during an active summarize call', () => {
  it('accepts one unpersisted reply only when the caller proves it belongs to the same execution', () => {
    const events = [
      { seq: 0, type: 'user/message', data: { teachingExecutionId: 'old-execution', content: [{ type: 'text', text: '旧任务' }] } },
      { seq: 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '旧回复' }] } } },
      { seq: 2, type: 'turn/end', data: { reason: { kind: 'completed' } } },
    ];
    const summarize = () => ({ reply: '旧回复' });
    const expected = [{ role: 'user' as const, content: '旧任务' }];

    expect(compatibleHistory(expected, events, false, summarize)).toBe(false);
    expect(compatibleHistory(expected, events, false, summarize, 'new-execution')).toBe(false);
    expect(compatibleHistory(expected, events, false, summarize, 'old-execution')).toBe(true);
  });

  it('re-expands an older verified checkpoint while the current compaction/start is still open', () => {
    const user = (text: string) => ({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } });
    const assistant = (text: string) => ({ type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text }] } } });
    const events: any[] = [
      { seq: 0, ...user('原任务：第二人缴费2600元，单价260元，历史五次出勤。') },
      { seq: 1, ...assistant('姓名映射未确认。') },
    ];
    const firstDigest = compactionSourceDigest(events, [0, 1])!;
    const firstSummary = [{ type: 'text', text: `[source-sha256=${firstDigest}] 保留缴费、单价、五次历史出勤和未确认映射。` }];
    events.push(
      { seq: 2, type: 'compaction/start', data: { compactionId: 'compact:first', turn: null } },
      { seq: 3, type: 'compaction/summary', data: { compactionId: 'compact:first', summary: firstSummary,
        shadowedRange: { start: 0, end: 1 }, shadowedSeqs: [0, 1], shadowedTokenCount: 400 } },
      { seq: 4, type: 'user/message', surfaceOp: { op: 'replace', startSeq: 0, endSeq: 1 }, sourceEventSeqs: [2, 3, 0, 1],
        data: { source: { kind: 'plugin', plugin: 'compact', compactionId: 'compact:first' }, content: [
          { type: 'text', text: '<compacted-summary>' }, ...firstSummary, { type: 'text', text: '</compacted-summary>' },
        ] } },
      { seq: 5, type: 'compaction/end', data: { compactionId: 'compact:first', turn: null } },
      { seq: 6, ...user('补充：两组周课分别为周六和周日。') },
      { seq: 7, ...assistant('我会合并两组周课。') },
      { seq: 8, type: 'compaction/start', data: { compactionId: 'compact:second', turn: null } },
    );

    const bySeq = new Map(events.map(event => [event.seq, event]));
    const derive = (event: any) => event.type === 'assistant/message' ? event.data.message : event.data?.message ?? event.data;
    const session = { surface: { nodes: [4, 6, 7] }, snapshotEvents: () => events,
      eventAt: (seq: number) => bySeq.get(seq), deriveEventMessage: derive };
    const selected = [4, 6, 7].map(seq => derive(bySeq.get(seq)));

    expect(hasVerifiedCompactionSources(events)).toBe(false);
    const sources = deriveCompactionSources(session, { start: 4, end: 7 }, { messages: selected });
    expect(sources.map(source => source.seq)).toEqual([0, 1, 6, 7]);
    expect(sources[0]!.text).toContain('缴费2600元');
    expect(sources[0]!.text).toContain('历史五次出勤');
    expect(sources[1]!.text).toContain('姓名映射未确认');

    const secondDigest = compactionSourceDigest(events, [4, 6, 7])!;
    const secondSummary = [{ type: 'text', text: `[source-sha256=${secondDigest}] 保留原始业务事实和两组周课。` }];
    events.push(
      { seq: 9, type: 'compaction/summary', data: { compactionId: 'compact:second', summary: secondSummary,
        shadowedRange: { start: 4, end: 7 }, shadowedSeqs: [4, 6, 7], shadowedTokenCount: 500 } },
      { seq: 10, type: 'user/message', surfaceOp: { op: 'replace', startSeq: 4, endSeq: 7 }, sourceEventSeqs: [8, 9, 4, 6, 7],
        data: { source: { kind: 'plugin', plugin: 'compact', compactionId: 'compact:second' }, content: [
          { type: 'text', text: '<compacted-summary>' }, ...secondSummary, { type: 'text', text: '</compacted-summary>' },
        ] } },
      { seq: 11, type: 'compaction/end', data: { compactionId: 'compact:second', turn: null } },
    );
    expect(hasVerifiedCompactionSources(events)).toBe(true);
  });
});
