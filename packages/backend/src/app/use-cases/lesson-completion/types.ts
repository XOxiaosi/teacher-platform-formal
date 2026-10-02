import type { Prisma, PrismaClient } from '@prisma/client';
import type { CommonError, Result } from '@teacher-platform/contracts';
import type { ScheduleData } from '../../../features/scheduling/index.js';
import type { LessonData } from '../../../features/lessons/index.js';

export type LessonCompletionPrismaClient = PrismaClient | Prisma.TransactionClient;

export interface LessonCompletionAttendanceInput {
  studentId: string;
  status: 'attended' | 'absent';
  /** Per-student amount explicitly selected for this course; never duration-derived. */
  deductionUnits: number;
  /** CAS token captured by the teacher when the balance preview was loaded. */
  expectedBalance: number;
}

export interface LessonCompletionInput {
  teacherId: string;
  scheduleId: string;
  attendance: LessonCompletionAttendanceInput[];
}

export interface LessonCompletionParticipantResult {
  lesson: LessonData;
  deductionUnits: number;
  balanceBefore: number;
  balanceAfter: number;
}

export interface LessonCompletionOutput {
  schedule: ScheduleData;
  participants: LessonCompletionParticipantResult[];
}

export interface LessonCompletionUseCase {
  completeLesson(input: LessonCompletionInput): Promise<Result<LessonCompletionOutput, CommonError>>;
}

export interface LessonCompletionUseCaseOptions {
  getClient: () => Promise<LessonCompletionPrismaClient>;
}
