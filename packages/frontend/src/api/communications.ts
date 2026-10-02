import { apiRequest } from './client';
import type { CommunicationDetailData, StudentRecordItem } from './types';

export interface CommunicationRecord { record: StudentRecordItem; detail: CommunicationDetailData }
export interface CreateCommunication {
  clientRequestId: string; summary: string; occurredAt: string;
  direction: 'inbound' | 'outbound' | 'two_way'; channel: 'wechat' | 'phone' | 'offline' | 'other';
  visibility: 'internal_only' | 'parent_shareable' | 'needs_review'; relatedRecordId?: string;
  parentConcerns: string[]; teacherResponses: string[]; agreements: string[]; followUps: string[]; nextContactAt?: string;
}
const base = (studentId: string) => `/students/${encodeURIComponent(studentId)}/communications`;
export async function listCommunications(teacherId: string, studentId: string): Promise<CommunicationRecord[]> {
  const records = new Map<string, CommunicationRecord>(); let total: number | undefined;
  for (let page = 1; page <= 10000; page += 1) {
    const result = await apiRequest<{ items: CommunicationRecord[]; total: number }>(`${base(studentId)}?page=${page}`, { teacherId });
    if (!Array.isArray(result.items) || !Number.isSafeInteger(result.total) || result.total < 0 || (total !== undefined && total !== result.total)) throw new Error('沟通记录读取期间发生变化，请刷新。');
    total = result.total;
    for (const item of result.items) {
      if (records.has(item.record.id) || item.record.teacherId !== teacherId || item.record.studentId !== studentId || item.detail.teacherId !== teacherId || item.detail.studentRecordId !== item.record.id) throw new Error('沟通记录归属或顺序发生变化，请刷新。');
      records.set(item.record.id, item);
    }
    if (records.size === total) return [...records.values()];
    if (!result.items.length || records.size > total) break;
  }
  throw new Error('尚未读取完整沟通记录，请刷新。');
}
export function createCommunication(teacherId: string, studentId: string, body: CreateCommunication): Promise<CommunicationRecord> {
  return apiRequest(base(studentId), { teacherId, method: 'POST', body });
}
export function updateCommunicationFollowUp(teacherId: string, studentId: string, recordId: string, body: { expectedUpdatedAt: string; followUps: string[]; nextContactAt: string | null }): Promise<CommunicationDetailData> {
  return apiRequest(`${base(studentId)}/${encodeURIComponent(recordId)}/follow-up`, { teacherId, method: 'PATCH', body });
}
