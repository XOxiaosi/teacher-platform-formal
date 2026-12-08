import type { PrismaClient } from '@prisma/client';
import { createFeedbackDraftTaskService } from '../../features/feedback/index.js';
import { createFeedbackV2Service } from '../../features/feedback/feedback-v2-service.js';
import { createGenerateFeedbackDraftUseCase } from '../use-cases/generate-feedback-draft/index.js';
import { createUnavailableTeachingRuntime, type TeachingRuntimeDriver } from '../teaching-runtime/runtime-driver.js';
import type { FieldCipher } from '../../shared/field-encryption/index.js';
import { createAssembleParentFeedbackContextUseCase } from '../use-cases/assemble-parent-feedback-context/assemble-parent-feedback-context-use-case.js';
import type { AssembleParentFeedbackContextInput } from '../use-cases/assemble-parent-feedback-context/types.js';

/** Both HTTP generation and queued drafts use exactly the same evidence policy. */
export function createFeedbackServices(prisma: PrismaClient, getClient: () => Promise<PrismaClient>, cipher: FieldCipher | undefined, driver?: TeachingRuntimeDriver) {
  const factContext = createAssembleParentFeedbackContextUseCase({ prisma, getClient, cipher });
  const feedbackV2 = createFeedbackV2Service({ getClient, cipher, context: factContext });
  const context = { execute: (input: AssembleParentFeedbackContextInput) =>
    feedbackV2.context(input.teacherId, input.studentId, input) };
  const generateFeedbackDraft = createGenerateFeedbackDraftUseCase({ prisma, getClient, context, runtimeDriver: driver ?? createUnavailableTeachingRuntime() });
  const feedbackDraftTasks = createFeedbackDraftTaskService({ prisma, getClient, cipher, context, generator: generateFeedbackDraft });
  return { feedbackV2, feedbackDraftTasks };
}
