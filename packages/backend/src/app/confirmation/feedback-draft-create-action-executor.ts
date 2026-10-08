import { err, ok, validationError } from '@teacher-platform/contracts';
import { Prisma } from '@prisma/client';
import { createFeedbackService } from '../../features/feedback/index.js';
import type { FieldCipher } from '../../shared/field-encryption/index.js';
import type { ConfirmableActionExecutor } from './types.js';

/** Persist a feedback draft only after an authenticated confirmation. The
 * feedback writer re-resolves and locks each evidence version in this same
 * transaction, so stale or withdrawn evidence cannot silently be saved. */
export function createFeedbackDraftCreateActionExecutor(
  tx: Prisma.TransactionClient,
  cipher?: FieldCipher,
): ConfirmableActionExecutor {
  return { async execute(input) {
    if (input.target.type !== 'ParentFeedback' || !input.target.id.startsWith('proposal:')) {
      return err(validationError('家长反馈创建引用不匹配', 'target'));
    }
    const value = input.parameters && typeof input.parameters === 'object' && !Array.isArray(input.parameters)
      ? input.parameters as Record<string, unknown> : null;
    if (!value || Object.keys(value).some(key => !['studentId', 'title', 'content', 'trustedContext'].includes(key))
      || typeof value.studentId !== 'string' || typeof value.title !== 'string' || typeof value.content !== 'string'
      || !value.title.trim() || !value.content.trim() || !value.trustedContext || typeof value.trustedContext !== 'object'
      || Array.isArray(value.trustedContext)) {
      return err(validationError('家长反馈确认快照无效', 'parameters'));
    }
    const context = value.trustedContext as Record<string, unknown>;
    if (context.studentId !== value.studentId || !Array.isArray(context.evidence) || context.evidence.length === 0
      || !Array.isArray(context.lessonIds) || !context.lessonIds.every(id => typeof id === 'string')
      || typeof context.windowStart !== 'string' || typeof context.windowEnd !== 'string') {
      return err(validationError('家长反馈依据快照无效', 'trustedContext'));
    }
    const saved = await createFeedbackService({ prisma: tx, cipher }).createFeedback({
      teacherId: input.teacherId,
      studentId: value.studentId,
      ...(context.lessonIds.length === 1 ? { lessonId: context.lessonIds[0] as string } : {}),
      title: value.title.trim(), content: value.content.trim(),
      evidence: context.evidence as Parameters<ReturnType<typeof createFeedbackService>['createFeedback']>[0]['evidence'],
      windowStart: context.windowStart, windowEnd: context.windowEnd,
      clientRequestId: `${input.executionSource ?? 'agent-confirmed'}:${input.pendingActionId}`,
    });
    if (!saved.ok) return saved;
    return ok({ summary: '家长反馈草稿已保存', references: [{ type: 'ParentFeedback', id: saved.value.id }] });
  } };
}
