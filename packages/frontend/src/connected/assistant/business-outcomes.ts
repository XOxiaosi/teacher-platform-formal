import type { AgentTurnDto, ConfirmationTurnDto } from '../../api/conversations';

export function isGroupBackfillCard(turn: ConfirmationTurnDto): boolean {
  return turn.actionName === 'lessons.backfillGroupComplete'
    || turn.actionName === 'assistant.intent' && turn.parameterSummary.toolName === 'lessons.backfillGroupComplete.prepare';
}

/** A tool retry may project the same action in several conversation turns. */
export function collapseConfirmationCards(turns: AgentTurnDto[]): AgentTurnDto[] {
  const current = new Map<string, ConfirmationTurnDto>();
  for (const turn of turns) if (turn.kind === 'confirmation') current.set(turn.actionId, turn);
  const resultIds = new Set(turns.flatMap(turn => turn.kind === 'tool' && turn.eventKind === 'pending_action_confirmation_result'
    && turn.status === 'success' && (turn.resultSummary?.trim() || turn.references.length)
    && typeof turn.inputSummary.pendingActionId === 'string' ? [turn.inputSummary.pendingActionId] : []));
  const groupExecutionsWithResults = new Set([...current.values()].filter(turn => isGroupBackfillCard(turn)
    && turn.executionId && ['pending', 'running', 'consumed'].includes(turn.status)).map(turn => turn.executionId));
  return turns.filter(turn => turn.kind !== 'confirmation' || (current.get(turn.actionId) === turn
    && !(turn.status === 'consumed' && resultIds.has(turn.actionId))
    && !(turn.status === 'cancelled' && isGroupBackfillCard(turn) && groupExecutionsWithResults.has(turn.executionId))));
}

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
