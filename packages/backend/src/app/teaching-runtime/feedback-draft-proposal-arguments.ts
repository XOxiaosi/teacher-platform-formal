import type { AssembleParentFeedbackContextResult } from '../use-cases/assemble-parent-feedback-context/types.js';
import { err, ok, validationError } from '@teacher-platform/contracts';
import type { CommonError, Result } from '@teacher-platform/contracts';
import { MAX_FEEDBACK_EVIDENCE_ITEMS } from '../../features/feedback/feedback-evidence-validation.js';

export interface FeedbackDraftProposalArgs {
  studentId: string;
  title: string;
  content: string;
  lessonIds?: string[];
  recordIds?: string[];
}

function requiredText(args: Record<string, unknown>, field: 'studentId' | 'title' | 'content'): Result<string, CommonError> {
  const value = args[field];
  return typeof value === 'string' && value.trim() !== ''
    ? ok(value)
    : err(validationError(`${field} 必须是非空字符串`, field));
}

function optionalIds(args: Record<string, unknown>, field: 'lessonIds' | 'recordIds'): Result<string[] | undefined, CommonError> {
  if (!Object.hasOwn(args, field)) return ok(undefined);
  const value = args[field];
  if (!Array.isArray(value) || value.length === 0) {
    return err(validationError(`${field} 必须是非空且不重复的字符串列表`, field));
  }
  const ids: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const id: unknown = value[index];
    if (typeof id !== 'string' || id.trim() === '' || id.trim() !== id) {
      return err(validationError(`${field} 必须是非空且不重复的字符串列表`, field));
    }
    ids.push(id);
  }
  if (new Set(ids).size !== ids.length) {
    return err(validationError(`${field} 必须是非空且不重复的字符串列表`, field));
  }
  return ok(ids);
}

/** Validate raw DSH arguments before any query uses model-supplied selectors.
 * Both selectors are optional; when supplied, each must be a nonempty unique
 * list. They may be supplied together to combine their server-owned evidence. */
export function parseFeedbackDraftProposalArgs(value: unknown): Result<FeedbackDraftProposalArgs, CommonError> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return err(validationError('家长反馈草稿参数必须是对象', 'args'));
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return err(validationError('家长反馈草稿参数必须是普通对象', 'args'));
  }
  const args = value as Record<string, unknown>;
  const allowed = new Set(['studentId', 'title', 'content', 'lessonIds', 'recordIds']);
  if (Reflect.ownKeys(args).some(key => typeof key !== 'string' || !allowed.has(key))) {
    return err(validationError('家长反馈草稿参数不合法', 'args'));
  }

  const studentId = requiredText(args, 'studentId'); if (!studentId.ok) return studentId;
  const title = requiredText(args, 'title'); if (!title.ok) return title;
  const content = requiredText(args, 'content'); if (!content.ok) return content;
  const lessonIds = optionalIds(args, 'lessonIds'); if (!lessonIds.ok) return lessonIds;
  const recordIds = optionalIds(args, 'recordIds'); if (!recordIds.ok) return recordIds;
  return ok({ studentId: studentId.value, title: title.value, content: content.value,
    ...(lessonIds.value !== undefined && { lessonIds: lessonIds.value }),
    ...(recordIds.value !== undefined && { recordIds: recordIds.value }),
  });
}

/** Convert model proposal fields plus server-owned evidence contexts to the
 * strict confirmation gateway payload. Evidence selected through multiple
 * selectors is the union of those server-assembled contexts. */
export function buildFeedbackDraftConfirmationArgs(
  proposalArgs: FeedbackDraftProposalArgs,
  contexts: readonly AssembleParentFeedbackContextResult[],
): Result<Record<string, unknown>, CommonError> {
  if (contexts.length === 0) return err(validationError('家长反馈提案缺少服务端依据上下文', 'evidence'));

  const evidence = [...new Map(contexts.flatMap(context => context.evidence)
    .map(item => [item.id, item] as const)).values()]
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || a.id.localeCompare(b.id));
  if (evidence.length > MAX_FEEDBACK_EVIDENCE_ITEMS) {
    return err(validationError(`家长反馈最多使用 ${MAX_FEEDBACK_EVIDENCE_ITEMS} 条依据，请缩小课程或记录范围`, 'evidence'));
  }
  const trustedContext = {
    studentId: contexts[0]!.studentId,
    windowStart: contexts.map(context => context.windowStart).sort()[0]!,
    windowEnd: contexts.map(context => context.windowEnd).sort().at(-1)!,
    lessonIds: [...new Set(contexts.flatMap(context => context.lessonIds ?? []))].sort(),
    evidence,
  };

  // Evidence selectors are consumed before the confirmation boundary. Keep
  // the gateway payload limited to its declared fields.
  return ok({ studentId: proposalArgs.studentId, title: proposalArgs.title,
    content: proposalArgs.content, trustedContext });
}
