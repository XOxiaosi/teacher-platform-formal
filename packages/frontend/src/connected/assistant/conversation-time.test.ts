import { describe, expect, it } from 'vitest';
import type { AgentTurnDto } from '../../api/conversations';
import { conversationTimeLabels } from './conversation-time';

const turn = (id: string, createdAt: string, kind: 'user' | 'assistant' = 'user'): AgentTurnDto => kind === 'user'
  ? { id, conversationId: 'c', kind, createdAt, content: '合成消息', inputSource: 'text' }
  : { id, conversationId: 'c', kind, createdAt, content: '合成回复', references: [] };

describe('conversation time groups', () => {
  it('groups nearby messages and puts the next label before a later user round', () => {
    const labels = conversationTimeLabels([
      turn('1', '2026-10-07T12:00:00Z'), turn('2', '2026-10-07T12:01:00Z', 'assistant'),
      turn('3', '2026-10-07T12:02:00Z'), turn('4', '2026-10-07T12:03:00Z', 'assistant'),
      turn('5', '2026-10-07T12:13:00Z'),
    ]);
    expect([...labels]).toEqual([['1', '10月7日 20:00'], ['5', '10月7日 20:13']]);
  });
  it('uses Shanghai midnight and does not split a delayed assistant response', () => {
    const labels = conversationTimeLabels([
      turn('1', '2026-10-07T15:59:00Z'), turn('2', '2026-10-07T16:30:00Z', 'assistant'),
      turn('3', '2026-10-08T15:59:00Z'), turn('4', '2026-10-08T16:00:00Z'),
    ]);
    expect([...labels.keys()]).toEqual(['1', '3', '4']);
    expect(labels.get('4')).toBe('10月9日 00:00');
  });
  it('ignores invalid timestamps and labels the first valid loaded message', () => {
    expect([...conversationTimeLabels([turn('bad', 'invalid'), turn('a', '2026-10-08T01:00:00Z', 'assistant')])])
      .toEqual([['a', '10月8日 09:00']]);
  });
  it('starts a new day on the next user round even when the reply crossed midnight', () => {
    expect([...conversationTimeLabels([
      turn('u1', '2026-10-07T15:59:00Z'), turn('a1', '2026-10-07T16:00:00Z', 'assistant'),
      turn('u2', '2026-10-07T16:01:00Z'),
    ])]).toEqual([['u1', '10月7日 23:59'], ['u2', '10月8日 00:01']]);
  });
});
