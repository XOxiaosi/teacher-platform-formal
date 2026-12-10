import { operationResultIdentity, GROUP_BACKFILL_FORMAT_ERROR } from '../packages/backend/src/app/teaching-runtime/operation-result-identity.js';

const TOOL = 'lessons_backfillGroupComplete_prepare';
const ERROR = `Error: VALIDATION_ERROR: ${GROUP_BACKFILL_FORMAT_ERROR}`;
const object = (value: unknown): value is Record<string, any> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** A later correlated platform result can resolve a rejected extra format field
 * for the same courses and deductions. Unknown outcomes and other failures stay. */
export function recoveredBackfillFormatErrors(events: any[]): Set<number> {
  const recovered = new Set<number>();
  const ending = events.findLast(event => event.type === 'turn/end');
  if (!Number.isSafeInteger(ending?.seq) || !Number.isSafeInteger(ending.data?.turn) || ending.data?.reason?.kind !== 'completed') return recovered;
  const pending = new Map<string, number[]>();
  for (const call of events) {
    if (call.type !== 'tool/call' || call.data?.name !== TOOL || call.data.turn !== ending.data.turn
      || !Number.isSafeInteger(call.seq) || !Number.isSafeInteger(call.data.step) || call.seq >= ending.seq
      || typeof call.data.callId !== 'string' || !call.data.callId.trim()) continue;
    let args = call.data.arguments;
    try { if (typeof args === 'string') args = JSON.parse(args); } catch { continue; }
    if (!object(args) || !Array.isArray(args.sessions) || !args.sessions.length) continue;
    const key = JSON.stringify(operationResultIdentity('lessons.backfillGroupComplete.prepare', args));
    for (const result of events) {
      const message = result.data?.message;
      if (result.type !== 'tool/result' || result.data?.error || result.data?.turn !== call.data.turn
        || result.data?.step !== call.data.step || !Number.isSafeInteger(result.seq) || result.seq <= call.seq
        || result.seq >= ending.seq || !Array.isArray(result.sourceEventSeqs) || !result.sourceEventSeqs.includes(call.seq)
        || message?.source?.kind !== 'tool' || message.source.callId !== call.data.callId || !Array.isArray(message.content)) continue;
      for (const block of message.content) {
        if (block?.type !== 'tool-result' || block.toolCallId !== call.data.callId || !Array.isArray(block.content)) continue;
        if (block.isError === true && Object.hasOwn(args, 'format')
          && block.content.some((part: any) => part?.type === 'text' && typeof part.text === 'string' && part.text.startsWith(ERROR))) {
          pending.set(key, [...pending.get(key) ?? [], result.seq]);
        } else if (block.isError === false) {
          const resolved = block.content.some((part: any) => {
            if (part?.type !== 'text' || typeof part.text !== 'string') return false;
            try {
              const value = JSON.parse(part.text);
              return object(value) && (value.saved === true && value.executionSource === 'agent-autosave' && typeof value.writeId === 'string' && value.writeId.trim()
                || value.status === 'needs_clarification' && value.saved === false && typeof value.question === 'string' && value.question.trim()
                || value.status === 'pending_confirmation' && value.saved === false && typeof value.pendingActionId === 'string' && value.pendingActionId.trim());
            } catch { return false; }
          });
          if (resolved) {
            for (const seq of pending.get(key) ?? []) if (seq < result.seq) recovered.add(seq);
            pending.delete(key);
          }
        }
      }
    }
  }
  return recovered;
}
