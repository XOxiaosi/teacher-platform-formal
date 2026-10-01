import type { AssembleParentFeedbackContextResult } from '../use-cases/assemble-parent-feedback-context/types.js';

/** Convert model proposal fields plus server-owned evidence contexts to the
 * strict confirmation gateway payload. Evidence selected through multiple
 * selectors is the union of those server-assembled contexts. */
export function buildFeedbackDraftConfirmationArgs(
  proposalArgs: Record<string, unknown>,
  contexts: readonly AssembleParentFeedbackContextResult[],
): Record<string, unknown> {
  if (contexts.length === 0) throw new Error('家长反馈提案缺少服务端依据上下文');

  const evidence = [...new Map(contexts.flatMap(context => context.evidence)
    .map(item => [item.id, item] as const)).values()]
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || a.id.localeCompare(b.id));
  const trustedContext = {
    studentId: contexts[0]!.studentId,
    windowStart: contexts.map(context => context.windowStart).sort()[0]!,
    windowEnd: contexts.map(context => context.windowEnd).sort().at(-1)!,
    lessonIds: [...new Set(contexts.flatMap(context => context.lessonIds ?? []))].sort(),
    evidence,
  };

  // Evidence selectors are consumed before the confirmation boundary. Keep
  // the gateway payload limited to its declared fields.
  return { studentId: proposalArgs.studentId, title: proposalArgs.title,
    content: proposalArgs.content, trustedContext };
}
