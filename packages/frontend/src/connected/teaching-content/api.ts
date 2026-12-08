import { apiRequest, apiUploadBinary, apiDownloadBlob } from '../../api/client';

export type ContentKind = 'folder' | 'resource' | 'learning_report' | 'exercise' | 'exam' | 'answers' | 'annotation';
export interface ContentDocument {
  id: string; teacherId: string; kind: ContentKind; studentId: string | null; parentId: string | null;
  visibility: 'private' | 'shared'; version: number; deletedAt: string | null;
  createdAt: string; updatedAt: string; headVersion?: number; payload: Record<string, unknown> & { title: string; markdown?: string };
}
const base = '/teaching-content';
export const contentApi = {
  list: (query: URLSearchParams) => apiRequest<{ items: ContentDocument[]; total: number }>(`${base}/documents?${query}`, {}),
  get: (id: string, version?: number) => apiRequest<ContentDocument>(`${base}/documents/${encodeURIComponent(id)}${version ? `?version=${version}` : ''}`, {}),
  create: (body: unknown) => apiRequest<ContentDocument>(`${base}/documents`, { method: 'POST', body }),
  update: (id: string, body: unknown) => apiRequest<ContentDocument>(`${base}/documents/${encodeURIComponent(id)}`, { method: 'PUT', body }),
  remove: (row: ContentDocument, requestId: string = crypto.randomUUID()) => apiRequest(`${base}/documents/${row.id}/remove`, { method: 'POST', body: { requestId, expectedVersion: row.version } }),
  restore: (row: ContentDocument, requestId: string = crypto.randomUUID()) => apiRequest(`${base}/documents/${row.id}/restore`, { method: 'POST', body: { requestId, expectedVersion: row.version } }),
  versions: (id: string) => apiRequest<unknown>(`${base}/documents/${id}/versions`, {}),
  analytics: (studentId: string) => apiRequest<Record<string, unknown>>(`${base}/analytics?studentId=${encodeURIComponent(studentId)}`, {}),
  upload: (file: File, requestId: string, studentId?: string, parentId?: string) => apiUploadBinary<ContentDocument>(`${base}/upload`, file,
    { 'x-client-request-id': requestId, 'x-file-name': encodeURIComponent(file.name), ...(studentId ? { 'x-content-student': studentId } : {}), ...(parentId ? { 'x-content-folder': parentId } : {}) }),
  recognize: (id: string) => apiRequest<{ status: string; warnings: string[] }>(`${base}/documents/${id}/recognition`, { method: 'POST', body: {} }),
  recognition: (id: string) => apiRequest<{ status: string; warnings: string[]; expectedVersion: number; canApply: boolean }>(`${base}/documents/${id}/recognition`, {}),
  applyRecognition: (row: ContentDocument, requestId: string) => apiRequest<ContentDocument>(`${base}/documents/${row.id}/recognition/apply`, { method: 'POST', body: { expectedVersion: row.version, requestId } }),
  grant: (body: unknown) => apiRequest(`${base}/collaboration/grants`, { method: 'POST', body }),
  annotations: (id: string) => apiRequest<{ items: ContentDocument[] }>(`${base}/documents/${id}/annotations`, {}),
  annotate: (id: string, markdown: string, requestId: string) => apiRequest(`${base}/documents/${id}/annotations`, { method: 'POST', body: { markdown, requestId } }),
  grants: () => apiRequest<unknown>(`${base}/collaboration/grants`, {}),
  revoke: (id: string, requestId: string = crypto.randomUUID()) => apiRequest(`${base}/collaboration/grants/${id}/revoke`, { method: 'POST', body: { requestId } }),
  importCsv: (body: unknown) => apiRequest<ContentDocument>(`${base}/assessments/import`, { method: 'POST', body }),
};
export async function downloadContent(row: ContentDocument, format: 'original' | 'md' | 'docx' | 'pdf' | 'pptx') {
  const response = await apiDownloadBlob(`${base}/documents/${encodeURIComponent(row.id)}/download?format=${format}&version=${row.version}`);
  const url = URL.createObjectURL(response.blob);
  const anchor = document.createElement('a'); anchor.href = url;
  const presentation = row.payload.presentation as { title?: unknown } | undefined;
  const title = format === 'pptx' && typeof presentation?.title === 'string' ? presentation.title : row.payload.title;
  anchor.download = format === 'original' ? String(row.payload.fileName || row.payload.title) : `${title}.${format}`;
  anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
