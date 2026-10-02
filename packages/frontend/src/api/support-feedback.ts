import { apiRequest } from './client';

export interface SupportFeedbackItem {
  id: string; title: string; description: string; attachmentExcerpt: string | null;
  category: string; status: string; createdAtTs: string; updatedAtTs: string;
  replies: Array<{ id: string; body: string; createdAtTs: string }>;
}
export interface SupportFeedbackSubmission {
  submissionKey: string; title: string; description: string; category: string;
  shareExcerpt: boolean; attachmentExcerpt?: string;
}
export const submitSupportFeedback = (body: SupportFeedbackSubmission) => apiRequest<SupportFeedbackItem>('/support-feedback', { method: 'POST', body });
export const listSupportFeedback = (page = 1) => apiRequest<{ items: SupportFeedbackItem[]; total: number }>(`/support-feedback?page=${page}&pageSize=10`, { method: 'GET' });
