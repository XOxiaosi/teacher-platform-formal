import type { PrismaClient } from '@prisma/client';
import type { CommonError, Result } from '@teacher-platform/contracts';
import type { FieldCipher } from '../../../shared/field-encryption/index.js';
import type { TeachingRuntimeDriver } from '../../teaching-runtime/runtime-driver.js';
import type { FeedbackSelection } from '../../../features/feedback/feedback-scope.js';
import type {
  AssembleParentFeedbackContextUseCase,
  FeedbackEvidenceItem,
} from '../assemble-parent-feedback-context/types.js';

export type FeedbackDraftTone = 'formal' | 'warm' | 'concise';

export type FeedbackClassSize = '1v1' | 'small' | 'large';
export type FeedbackParentType = 'normal' | 'scores' | 'sensitive';
export type FeedbackFocus = 'highlight' | 'problem' | 'cooperation' | 'summary';

export interface GenerateFeedbackDraftInput extends FeedbackSelection {
  teacherId: string;
  studentId: string;
  tone?: FeedbackDraftTone;
  classSize?: FeedbackClassSize;
  parentType?: FeedbackParentType;
  focus?: FeedbackFocus;
  observationNotes?: string;
  /** 平台持久任务提供的 DSH 执行身份；HTTP 请求不能直接指定。 */
  runtime?: {
    taskId: string;
    executionId: string;
    contextEpoch: number;
    resume?: boolean;
  };
}

export interface GenerateFeedbackDraftResult {
  studentId: string;
  lessonIds: string[];
  title: string;
  content: string;
  rationale: string;
  source: 'ai';
  evidence: FeedbackEvidenceItem[];
  windowStart: string;
  windowEnd: string;
  classSize?: FeedbackClassSize;
  parentType?: FeedbackParentType;
  focus?: FeedbackFocus;
}

export interface CreateGenerateFeedbackDraftUseCaseOptions {
  prisma: PrismaClient;
  runtimeDriver: TeachingRuntimeDriver;
  context: AssembleParentFeedbackContextUseCase;
  /** S3 平移：请求期解析 client（数据库路由）；未提供时回退装配期 prisma */
  getClient?: () => Promise<PrismaClient>;
  cipher?: FieldCipher;
}

export interface GenerateFeedbackDraftUseCase {
  execute(input: GenerateFeedbackDraftInput): Promise<Result<GenerateFeedbackDraftResult, CommonError>>;
}
