import type { PrismaClient } from '@prisma/client';
import type { CommonError, Result } from '@teacher-platform/contracts';
import type { LessonLedgerEntryData } from '../../../features/payments/types.js';
import type { LessonData, LessonStatus } from '../../../features/lessons/index.js';

export type CorrectableLessonStatus = Extract<LessonStatus, 'attended' | 'absent'>;

export interface PrepareLessonStatusCorrectionInput {
  teacherId: string;
  lessonId: string;
  targetStatus: CorrectableLessonStatus;
  /** Required when an absent lesson has no trustworthy historical deduction to restore. */
  deductionUnits?: number;
  reason: string;
  clientRequestId: string;
}

export interface PreviewLessonStatusCorrectionInput {
  teacherId: string;
  lessonId: string;
  targetStatus: CorrectableLessonStatus;
  /** Required when an absent lesson has no trustworthy historical deduction to restore. */
  deductionUnits?: number;
}

export interface LessonStatusCorrectionPreviewData {
  lesson: LessonData;
  fromStatus: CorrectableLessonStatus;
  toStatus: CorrectableLessonStatus;
  expectedLessonUpdatedAt: Date;
  billingExempt: boolean;
  deductionUnits?: number;
  balanceBefore: LessonBalance;
  balanceAfter: LessonBalance;
  plannedLedgerEntry: PlannedLessonLedgerEntry | null;
}

export interface ExecuteConfirmedLessonStatusCorrectionInput extends PreviewLessonStatusCorrectionInput {
  expectedFromStatus: CorrectableLessonStatus;
  expectedLessonUpdatedAt: Date;
  expectedBalanceBefore: number;
  expectedPlannedLedgerEntry: PlannedLessonLedgerEntry | null;
  reason: string;
  /** Stable idempotency identity supplied by the enclosing confirmation action. */
  clientRequestId: string;
}

export interface ConfirmLessonStatusCorrectionInput {
  teacherId: string;
  confirmationId: string;
}

export interface LessonBalance {
  purchased: number;
  attended: number;
  adjustments: number;
  remaining: number;
}

export interface LessonStatusCorrectionConfirmationData {
  id: string;
  teacherId: string;
  lessonId: string;
  studentId: string;
  fromStatus: CorrectableLessonStatus;
  toStatus: CorrectableLessonStatus;
  deductionUnits?: number;
  reason: string;
  clientRequestId: string;
  status: 'pending' | 'confirmed' | 'expired';
  expectedLessonUpdatedAt: Date;
  expectedBalanceBefore: number | null;
  confirmedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  entry: LessonLedgerEntryData | null;
}

export interface PlannedLessonLedgerEntry {
  entryType: Extract<LessonLedgerEntryData['entryType'], 'attendance_deduction' | 'attendance_reversal'>;
  lessonDelta: number;
}

export interface PreparedLessonStatusCorrectionData {
  confirmation: LessonStatusCorrectionConfirmationData;
  balanceBefore: LessonBalance;
  balanceAfter: LessonBalance;
  plannedLedgerEntry: PlannedLessonLedgerEntry | null;
}

export interface ConfirmedLessonStatusCorrectionData {
  confirmation: LessonStatusCorrectionConfirmationData;
  lesson: LessonData;
  balance: LessonBalance;
}

export interface LessonStatusFixUseCase {
  previewLessonStatusCorrection(input: PreviewLessonStatusCorrectionInput): Promise<Result<LessonStatusCorrectionPreviewData, CommonError>>;
  /** Executes inside the caller's transaction. Assistant confirmations use the generic pending-action transaction. */
  executeConfirmedLessonStatusCorrection(input: ExecuteConfirmedLessonStatusCorrectionInput): Promise<Result<ConfirmedLessonStatusCorrectionData, CommonError>>;
  prepareLessonStatusCorrection(input: PrepareLessonStatusCorrectionInput): Promise<Result<PreparedLessonStatusCorrectionData, CommonError>>;
  confirmLessonStatusCorrection(input: ConfirmLessonStatusCorrectionInput): Promise<Result<ConfirmedLessonStatusCorrectionData, CommonError>>;
}

export type LessonStatusFixFactory = (prisma: PrismaClient) => LessonStatusFixUseCase;
