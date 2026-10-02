import { apiRequest, apiUploadBinary } from './client';
import type { CreateCaptureResult } from './captures';

export interface MaterialAsset { id: string; mediaType: 'image' | 'audio'; mimeType: string; sizeBytes: number }
export function uploadMaterial(file: Blob, mediaType: 'image' | 'audio', clientRequestId: string, signal?: AbortSignal): Promise<MaterialAsset> {
  return apiUploadBinary('/materials', file, { 'x-material-type': mediaType, 'x-client-request-id': clientRequestId }, signal);
}
export function createMaterialCapture(input: { clientRequestId: string; assetIds: string[]; text: string; conversationId?: string }): Promise<CreateCaptureResult> {
  return apiRequest('/material-captures', { method: 'POST', body: input });
}
export type MaterialOcrStatus = 'none' | 'pending' | 'completed' | 'failed';
export type MaterialOriginalRetentionStatus = 'staging' | 'available' | 'deleting' | 'deleted';
export interface MaterialRecognitionState {
  assetId: string;
  mediaType: 'image' | 'screenshot';
  originalRetentionStatus: MaterialOriginalRetentionStatus;
  ocrStatus: MaterialOcrStatus;
  ocrText: string | null;
  ocrConfidence: number | null;
}
export interface MaterialRecognitionReceipt { jobId: string; assetId: string; ocrStatus: 'pending' }
export function getMaterialRecognition(assetId: string): Promise<MaterialRecognitionState> {
  return apiRequest('/materials/' + encodeURIComponent(assetId) + '/recognition', { method: 'GET' });
}
export function startMaterialRecognition(assetId: string): Promise<MaterialRecognitionReceipt> {
  return apiRequest('/materials/' + encodeURIComponent(assetId) + '/recognition', { method: 'POST' });
}export function materialDownloadUrl(id: string): string { return `/api/v1/materials/${encodeURIComponent(id)}/file`; }
