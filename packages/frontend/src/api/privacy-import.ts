import { apiRequest, apiUploadBinary } from './client';
export interface ImportSummary { exportedAt: string; students: number; schedules: number; payments: number; lessons: number; records: number; feedback: number; media: number; totalRows: number }
export interface ImportPreview { token: string; state: 'empty' | 'not_empty' | 'imported'; summary: ImportSummary }
export const previewImport = (file: File) => apiUploadBinary<ImportPreview>('/privacy/import/preview', file, {});
export const confirmImport = (token: string) => apiRequest<ImportSummary & { alreadyImported: boolean }>('/privacy/import/confirm', { method: 'POST', body: { token, confirm: 'IMPORT' } });
