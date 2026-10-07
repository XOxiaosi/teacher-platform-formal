import type { AgentTurnDto } from '../../api/conversations';
import { formatDateTime } from '../../shared/date-format';

const GROUP_GAP_MS = 10 * 60_000;
const dayInShanghai = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });

/** Time belongs to a conversation group, outside individual message bubbles. */
export function conversationTimeLabels(turns: readonly AgentTurnDto[]): Map<string, string> {
  const labels = new Map<string, string>();
  let previous: number | undefined;
  let groupDay: string | undefined;
  for (const turn of turns) {
    const at = Date.parse(turn.createdAt);
    if (!Number.isFinite(at)) continue;
    if (previous === undefined || (turn.kind === 'user' && (at - previous >= GROUP_GAP_MS
      || dayInShanghai.format(at) !== groupDay))) {
      labels.set(turn.id, formatDateTime(turn.createdAt).replace(/^\d+年/, ''));
      groupDay = dayInShanghai.format(at);
    }
    previous = at;
  }
  return labels;
}
