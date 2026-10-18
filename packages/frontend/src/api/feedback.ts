import { apiRequest, ApiError } from './client';
import type { FeedbackHistory, SavedFeedback } from '../contracts/feedback-lifecycle';
export type { FeedbackHistory, FeedbackHistorySnapshot, SavedFeedback } from '../contracts/feedback-lifecycle';
export function getFeedbackHistory(teacherId: string, feedbackId: string, page = 1): Promise<FeedbackHistory> {
  return apiRequest(`/feedback/${encodeURIComponent(feedbackId)}/history?page=${page}`, { method: 'GET', teacherId });
}
export function changeFeedbackStatus(teacherId: string, feedbackId: string, body: { clientRequestId: string; expectedUpdatedAt: string; status: 'reviewed' | 'sent' | 'archived'; sentAt?: string }): Promise<unknown> {
  return apiRequest(`/feedback/${encodeURIComponent(feedbackId)}/status`, { method: 'POST', teacherId, body });
}
import type {
  EditReceipt,
  EditRequest,
  FeedbackContentChanges,
  ListResult,
  ParentFeedbackData,
} from './types';
import type {
  CreateFeedbackDraftTaskBody,
  FeedbackDraftTask,
  FeedbackDraftTaskReceipt,
  FeedbackEvidenceItem,
  RetryFeedbackDraftTaskBody,
  UpdateFeedbackDraftTaskBody,
} from '../contracts/feedback-draft';
export type {
  CreateFeedbackDraftTaskBody,
  FeedbackDraftTask,
  FeedbackDraftTaskGeneration,
  FeedbackDraftTaskReceipt,
  FeedbackDraftTaskRequest,
  FeedbackDraftTaskStatus,
  FeedbackEvidenceItem,
  RetryFeedbackDraftTaskBody,
  UpdateFeedbackDraftTaskBody,
} from '../contracts/feedback-draft';

export function createFeedbackDraftTask(
  teacherId: string,
  body: CreateFeedbackDraftTaskBody,
): Promise<FeedbackDraftTaskReceipt> {
  return apiRequest('/feedback/draft-tasks', { method: 'POST', teacherId, body });
}

export function listFeedbackDraftTasks(
  teacherId: string,
  studentId?: string,
): Promise<{ items: FeedbackDraftTask[] }> {
  const query = studentId ? `?studentId=${encodeURIComponent(studentId)}` : '';
  return apiRequest(`/feedback/draft-tasks${query}`, { method: 'GET', teacherId });
}

export function getFeedbackDraftTask(
  teacherId: string,
  taskId: string,
): Promise<FeedbackDraftTask> {
  return apiRequest(`/feedback/draft-tasks/${encodeURIComponent(taskId)}`, { method: 'GET', teacherId });
}

export function retryFeedbackDraftTask(
  teacherId: string,
  taskId: string,
  body: RetryFeedbackDraftTaskBody,
): Promise<FeedbackDraftTaskReceipt> {
  return apiRequest(`/feedback/draft-tasks/${encodeURIComponent(taskId)}/retry`, { method: 'POST', teacherId, body });
}

export function updateFeedbackDraftTask(
  teacherId: string,
  taskId: string,
  body: UpdateFeedbackDraftTaskBody,
): Promise<FeedbackDraftTask> {
  return apiRequest(`/feedback/draft-tasks/${encodeURIComponent(taskId)}/draft`, { method: 'PATCH', teacherId, body });
}

export function updateFeedbackContent(
  teacherId: string,
  feedbackId: string,
  body: EditRequest<FeedbackContentChanges>,
): Promise<EditReceipt<ParentFeedbackData>> {
  return apiRequest(`/feedback/${encodeURIComponent(feedbackId)}/content`, {
    method: 'PATCH',
    teacherId,
    body,
  });
}

export function deleteFeedbackDraft(teacherId: string, feedbackId: string, body: { clientRequestId: string; expectedUpdatedAt: string }): Promise<unknown> {
  return apiRequest(`/feedback/${encodeURIComponent(feedbackId)}/delete`, { method: 'POST', teacherId, body });
}
export function reviseFeedbackDraft(teacherId: string, feedbackId: string, body: { clientRequestId: string; expectedUpdatedAt: string; title: string; content: string; newVersion?: boolean }): Promise<{ saved: boolean; error?: { message: string } }> {
  return apiRequest(`/feedback/${encodeURIComponent(feedbackId)}/revise`, { method: 'POST', teacherId, body });
}

// ---- 保存与列表 ----

export interface FeedbackSnapshotData {
  feedbackId: string;
  windowStart: string | null;
  windowEnd: string | null;
  assembledAt: string;
  evidence: FeedbackEvidenceItem[];
}

export interface CreateFeedbackBody {
  studentId: string;
  title: string;
  content: string;
  /** 租户内幂等请求编号；显式保存时由正式入口生成。 */
  clientRequestId?: string;
  lessonId?: string;
  channel?: string;
  parentName?: string;
  evidence?: FeedbackEvidenceItem[];
  windowStart?: string;
  windowEnd?: string;
  /** 持久化生成任务存在时，服务端从任务的冻结依据生成快照。 */
  generationTaskId?: string;
}

export function createFeedback(
  teacherId: string,
  body: CreateFeedbackBody,
): Promise<SavedFeedback> {
  return apiRequest('/feedback', { method: 'POST', teacherId, body });
}

export interface ListFeedbacksParams {
  studentId?: string;
  status?: string;
  page?: number;
  pageSize?: number;
}

export function listFeedbacks(
  teacherId: string,
  params?: ListFeedbacksParams,
): Promise<ListResult<SavedFeedback>> {
  const search = new URLSearchParams();
  if (params?.studentId) search.set('studentId', params.studentId);
  if (params?.status) search.set('status', params.status);
  if (params?.page !== undefined) search.set('page', String(params.page));
  if (params?.pageSize !== undefined) search.set('pageSize', String(params.pageSize));
  const qs = search.toString();
  return apiRequest(`/feedback${qs ? `?${qs}` : ''}`, { method: 'GET', teacherId });
}

export async function getFeedbackSnapshot(
  teacherId: string,
  feedbackId: string,
): Promise<FeedbackSnapshotData> {
  try {
    return await apiRequest<FeedbackSnapshotData>(
      `/feedback/${encodeURIComponent(feedbackId)}/snapshot`,
      { method: 'GET', teacherId },
    );
  } catch (error) {
    if (error instanceof ApiError && error.error.code === 'NOT_FOUND') {
      throw new Error('此条没有依据快照');
    }
    throw error;
  }
}
