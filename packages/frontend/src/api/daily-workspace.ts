import { apiRequest } from './client';
import type { MemoData } from './types';

export interface DailyWorkspace {
  date: string;
  records: { id: string; studentId: string; category: string; summary: string; reviewStatus: string; occurredAt: string }[];
  memos: MemoData[];
  note: { id: string; updatedAt: string; reflection: string; nextAction: string; followUpAt: string | null } | null;
  savedDates: string[];
}
export const getDailyWorkspace = (teacherId: string, date: string) => apiRequest<DailyWorkspace>(`/workspace-web/daily-review?date=${encodeURIComponent(date)}`, { teacherId });
export const saveDailyNote = (teacherId: string, body: { clientRequestId: string; date: string; expectedUpdatedAt: string | null; reflection: string; nextAction: string; followUpAt: string | null }) => apiRequest<MemoData>('/workspace-web/review-save', { teacherId, method: 'POST', body });
export const saveLinkedMemo = (teacherId: string, body: { clientRequestId: string; id?: string; expectedUpdatedAt?: string; title: string; content: string; dueAt: string | null; studentId: string | null; scheduleId: string | null; done: boolean }) => apiRequest<MemoData>('/workspace-web/memo-save', { teacherId, method: 'POST', body });
