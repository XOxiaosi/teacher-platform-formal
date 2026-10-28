import type { AgentTurnDto } from '../../api/conversations';

/** Keep result links while showing a saved receipt only once in its execution. */
export function collapseSavedReceiptText(turns: AgentTurnDto[]): AgentTurnDto[] {
  const replies = turns.filter(turn => turn.kind === 'assistant' && turn.executionId);
  return turns.map(turn => turn.kind === 'tool' && turn.eventKind === 'agent_auto_save_result'
    && turn.executionId && turn.resultSummary?.trim()
    && replies.some(reply => reply.kind === 'assistant' && reply.executionId === turn.executionId
      && reply.content.includes(turn.resultSummary!.trim()))
    ? { ...turn, resultSummary: null } : turn);
}
