import type { AgentTurnDto } from '../../api/conversations';

export function hasMatchingIntentCard(content: string, executionId: string | null | undefined, turns: AgentTurnDto[]): boolean {
  return content.trim() === '已整理好，请核对意图后确认。尚未保存。' && Boolean(executionId)
    && turns.some(turn => turn.kind === 'confirmation' && turn.actionName === 'assistant.intent' && turn.executionId === executionId);
}

/** Keep result links while showing a saved receipt only once in its execution. */
export function collapseSavedReceiptText(turns: AgentTurnDto[]): AgentTurnDto[] {
  const replies = turns.filter(turn => turn.kind === 'assistant' && turn.executionId);
  return turns.map(turn => turn.kind === 'tool' && turn.eventKind === 'agent_auto_save_result'
    && turn.executionId && turn.resultSummary?.trim()
    && replies.some(reply => reply.kind === 'assistant' && reply.executionId === turn.executionId
      && reply.content.includes(turn.resultSummary!.trim()))
    ? { ...turn, resultSummary: null } : turn);
}
