import { createTeachingCreateExecutors } from './teaching-create-actions.js';
import type { Prisma } from '@prisma/client';
import { createConfirmableActionRegistry } from './confirmable-action-registry.js';
import { createDatabaseActionExecutors } from './database-action-executors.js';
import { createDatabaseEditActionExecutors } from './edit-action-executors.js';
import { createFeedbackStatusActionExecutor } from './feedback-status-action-executor.js';
import { createPaymentsCreateActionExecutor } from './payments-create-action-executor.js';
import { createRecordsCaptureActionExecutor } from './records-capture-action-executor.js';
import type { ConfirmableActionRegistry } from './types.js';
import type { FieldCipher } from '../../shared/field-encryption/index.js';
import type { ModerationAdapter } from '../../shared/platform-services/index.js';
import type { Logger } from '../../shared/logger/index.js';
import { createHistoricalCompletionExecutor } from '../teaching-runtime/historical-completion-proposal.js';
import { createSharedHistoricalCompletionExecutor } from '../teaching-runtime/shared-historical-completion-proposal.js';
import { createStudentIntakeExecutor } from '../teaching-runtime/student-intake-executor.js';
import { createHistoricalMemberZeroExecutor } from '../teaching-runtime/historical-member-zero-proposal.js';
import { createMemoStatusActionExecutor } from './memo-status-action-executor.js';
import { createFeedbackDraftCreateActionExecutor } from './feedback-draft-create-action-executor.js';
import { createLessonCompletionActionExecutor } from './lesson-completion-action-executor.js';
import { createLessonStatusCorrectionActionExecutor } from './lesson-status-correction-action-executor.js';
import { createRecurringSchedulingActionExecutors } from './recurring-scheduling-action-executor.js';
import { createTeacherPreferencesUpdateActionExecutor } from '../teaching-runtime/teacher-preferences-assistant.js';
import { createMaterialCandidateConfirmableActionExecutor } from '../teaching-runtime/material-candidate-assistant.js';
import { createCommunicationCreateActionExecutor } from './communication-create-action-executor.js';
import { createMixedConfirmationExecutor } from './mixed-confirmation.js';
import { createFieldCipherFromEnv } from '../../shared/field-encryption/index.js';
import { createDeferredIntentExecutor } from '../teaching-runtime/deferred-intent-executor.js';
import type { TeachingSourceAccess } from '../../features/teaching-tasks/types.js';

export interface CreateDatabaseConfirmableActionRegistryOptions {
  sourceAccess?: TeachingSourceAccess;
  /** feedback.updateStatus / payments.create / students.records.capture executor 字段加密 cipher（缺省 env 构建）。 */
  cipher?: FieldCipher;
  /** feedback.updateStatus executor 出站审核（仅 provider=local 生效）。 */
  moderation?: ModerationAdapter;
  /** feedback.updateStatus executor 审核结构化日志。 */
  logger?: Logger;
}

export function createDatabaseConfirmableActionRegistry(
  tx: Prisma.TransactionClient,
  options?: CreateDatabaseConfirmableActionRegistryOptions,
): ConfirmableActionRegistry {
  const executors = createDatabaseActionExecutors(tx, options?.cipher);
  const editExecutors = createDatabaseEditActionExecutors(tx, options?.cipher);
  const feedbackStatus = createFeedbackStatusActionExecutor({
    tx,
    cipher: options?.cipher,
    moderation: options?.moderation,
    logger: options?.logger,
  });
  const paymentsCreate = createPaymentsCreateActionExecutor({
    tx,
    cipher: options?.cipher,
  });
  const recordsCapture = createRecordsCaptureActionExecutor({
    tx,
    cipher: options?.cipher,
  });
  const registry: ConfirmableActionRegistry = createConfirmableActionRegistry({
    'assistant.intent': createDeferredIntentExecutor(tx, options?.cipher ?? createFieldCipherFromEnv(), () => registry, options?.sourceAccess),
    'assistant.batch': createMixedConfirmationExecutor(tx, options?.cipher ?? createFieldCipherFromEnv(), () => registry),
    ...createTeachingCreateExecutors(tx, options?.cipher),
    'students.intake': createStudentIntakeExecutor(tx, options?.cipher),
    'lessons.backfillComplete': createHistoricalCompletionExecutor(tx, options?.cipher),
    'lessons.backfillGroupComplete': createSharedHistoricalCompletionExecutor(tx, options?.cipher),
    'lessons.backfillMemberZero': createHistoricalMemberZeroExecutor(tx, options?.cipher),
    'scheduling.complete': createLessonCompletionActionExecutor(tx, options?.cipher),
    'lessons.correctStatus': createLessonStatusCorrectionActionExecutor(tx, options?.cipher),
    ...createRecurringSchedulingActionExecutors(tx, options?.cipher),
    'teacher.preferences.update': createTeacherPreferencesUpdateActionExecutor({ tx, cipher: options?.cipher }),
    'materials.candidate.update': createMaterialCandidateConfirmableActionExecutor(tx, options?.cipher),
    'communications.create': createCommunicationCreateActionExecutor({ tx, cipher: options?.cipher }),
    'scheduling.cancel': executors.scheduleCancel,
    'lessons.updateStatus': executors.lessonUpdateStatus,
    'students.updateStatus': executors.studentUpdateStatus,
    'students.updateProfile': editExecutors.studentUpdateProfile,
    'scheduling.reschedule': editExecutors.scheduleReschedule,
    'lessons.updateRecord': editExecutors.lessonUpdateRecord,
    'payments.update': editExecutors.paymentUpdate,
    'memos.update': editExecutors.memoUpdate,
    'memos.updateStatus': createMemoStatusActionExecutor(tx),
    'feedback.updateContent': editExecutors.feedbackUpdateContent,
    'feedback.updateStatus': feedbackStatus,
    'payments.create': paymentsCreate,
    'students.records.capture': recordsCapture,
    'feedback.draft.create': createFeedbackDraftCreateActionExecutor(tx, options?.cipher),
  });
  return registry;
}
