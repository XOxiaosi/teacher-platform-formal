import { err, ok, validationError } from '@teacher-platform/contracts';
import type { CommonError, Result } from '@teacher-platform/contracts';
import type { CaptureCandidateView, CaptureView } from '../../features/capture/types.js';

export type CandidateOperation = 'edit' | 'defer' | 'reject' | 'archive';

export function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function onlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every(key => allowed.includes(key));
}

export function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function positiveVersion(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0;
}

export function projectCandidate(capture: CaptureView, candidate: CaptureCandidateView) {
  return {
    captureId: capture.id,
    candidateId: candidate.id,
    candidateText: candidate.payload.text,
    originalCandidateText: candidate.originalPayload.text,
    version: candidate.version,
    reviewStatus: candidate.reviewStatus,
    sourceType: capture.sourceType,
    sourceChannel: capture.sourceChannel,
    sourceText: capture.rawText,
    sourceAvailability: capture.mediaAssetIds?.length ? capture.materialStatus ?? 'unavailable' : 'available',
    occurredAt: capture.occurredAt,
    createdAt: capture.createdAt,
    taskStatus: capture.task.status,
    confirmedRecord: candidate.confirmedRecord,
  };
}

export function pendingResult(row: { id: string; status: string; afterSummary: string }, candidateId: string): Result<unknown, CommonError> {
  const status = row.status === 'consumed' ? 'already_saved'
    : row.status === 'pending' ? 'pending_confirmation' : row.status;
  return ok({
    pendingActionId: row.id,
    candidateId,
    status,
    saved: row.status === 'consumed',
    summary: row.afterSummary,
  });
}

export function readBaseArgs(args: unknown, operation: CandidateOperation, allowed: readonly string[]) {
  if (!isRecord(args) || !onlyKeys(args, allowed)) return err(validationError('材料候选参数不合法', 'arguments'));
  if (!nonempty(args.eventId) || !nonempty(args.candidateId)) return err(validationError('需要材料编号和候选编号', 'arguments'));
  if (!positiveVersion(args.version)) return err(validationError('候选版本无效，请先重新读取候选', 'version'));
  return ok({ eventId: args.eventId.trim(), candidateId: args.candidateId.trim(), version: args.version, operation });
}
