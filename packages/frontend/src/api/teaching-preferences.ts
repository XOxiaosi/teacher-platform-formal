import { apiRequest } from './client';
export interface TeachingPreferences { background: string; expression: string; revision: number }
export function getTeachingPreferences(): Promise<TeachingPreferences> { return apiRequest('/teaching-preferences', { method: 'GET' }); }
export function saveTeachingPreferences(input: { background: string; expression: string; expectedRevision: number }): Promise<TeachingPreferences> {
  return apiRequest('/teaching-preferences', { method: 'PUT', body: input });
}
