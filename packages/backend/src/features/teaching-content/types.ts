import type { Prisma, PrismaClient } from '@prisma/client';
import type { FieldCipher } from '../../shared/field-encryption/index.js';

export const CONTENT_KINDS = ['folder', 'resource', 'learning_report', 'exercise', 'exam', 'answers', 'annotation'] as const;
export type ContentKind = typeof CONTENT_KINDS[number];
export type ContentPayload = { title: string; [key: string]: unknown };
export interface ContentDocument {
  id: string; teacherId: string; kind: ContentKind; studentId: string | null; parentId: string | null;
  visibility: 'private' | 'shared'; version: number; payload: ContentPayload;
  deletedAt: string | null; createdAt: string; updatedAt: string;
  /** Historical reads retain their own version while binding source checks to the current head. */
  headVersion?: number; headUpdatedAt?: string;
}
export interface ContentServiceOptions {
  getClient(): Promise<PrismaClient>; cipher?: FieldCipher; requestScope?: string;
  registryClient?: PrismaClient;
  getOwnerClient?: (ownerTeacherId: string) => Promise<PrismaClient | { client: PrismaClient; release: () => void | Promise<void> }>;
  /** Task lease fencing is supplied by the DSH assembler, inside our write transaction. */
  writeGuard?: (tx: Prisma.TransactionClient) => Promise<void>;
}
export interface CreateContentInput {
  teacherId: string; requestId: string; kind: ContentKind; payload: ContentPayload;
  studentId?: string; parentId?: string | null; visibility?: 'private' | 'shared';
}
export interface UpdateContentInput {
  teacherId: string; id: string; requestId: string; expectedVersion: number;
  payload: ContentPayload; parentId?: string | null; visibility?: 'private' | 'shared';
}
export interface ContentMutationInput { teacherId: string; id: string; requestId: string; expectedVersion: number }
export interface ListContentInput {
  teacherId: string; ownerTeacherId?: string; kind?: ContentKind; studentId?: string;
  parentId?: string | null; query?: string; deleted?: boolean; page?: number; pageSize?: number;
}
export const GRANT_SCOPES = ['resources', 'artifacts', 'assessments', 'annotations'] as const;
export type GrantScope = typeof GRANT_SCOPES[number];
export interface GrantPermissions { scopes: GrantScope[]; studentIds: string[] }
export interface ExamQuestion { id: string; label?: string; fullScore: number; type: string; knowledgePoints: string[] }
export interface AnswerEntry { questionId: string; score: number; wrongReason?: string }
