import { apiRequest } from '../../api/client';

export interface I2Registration {
  receiptId: string; examId: string; documentVersion: number;
  items: Array<{ itemId: string; questionId: string }>;
}
type LocalMapping = Pick<I2Registration, 'examId' | 'documentVersion' | 'items'>;
export interface I2Package {
  id: string; title: string; payloadDigest: string;
  assessmentRef?: { system: string; id: string; releaseVersion: number };
  registrationState: string; status?: string; accessState?: string;
  registration?: I2Registration | null;
  questions?: Array<{ itemId: string; displayNumber: number; maxScore: number; type: string; knowledgePoints?: string[] }>;
  diagnostic?: string;
  unavailable?: boolean;
  restoredIdentity?: boolean;
}
interface WirePackage {
  id: string; title: string; payloadDigest: string; assessmentRef: I2Package['assessmentRef'];
  state: string; controlState: string; accessState: string;
  unavailable?: boolean; error?: { message: string };
  restoredIdentity?: boolean;
  registrationReceipt?: I2Registration | null;
  localMapping?: LocalMapping | null;
  releaseSnapshot?: { items: Array<{ itemId: string; displayNumber: number; maxScore: number; classification: { type: string }; source: { payload: { question: { tags: { knowledge: string[] } } } } }> };
}
const packageView = (row: WirePackage): I2Package => ({ ...row, registrationState: row.state,
  status: row.controlState === 'disabled' ? 'inactive' : 'active', registration: row.registrationReceipt ? { ...row.registrationReceipt, ...row.localMapping } : null,
  questions: row.releaseSnapshot?.items.map(item => ({ itemId: item.itemId, displayNumber: item.displayNumber, maxScore: item.maxScore,
    type: item.classification.type, knowledgePoints: item.source.payload.question.tags.knowledge })), diagnostic: row.error?.message ?? accessLabel(row.accessState) });
function accessLabel(state: string) { return state === 'revoked' ? '来源访问权限已撤销。' : state === 'withdrawn' ? '来源已下架，不能新登记。' : state === 'quality-expired' ? '来源质量期限已到，不能新登记。' : state === 'unknown' ? '当前权限尚不能确认。' : ''; }
const base = '/teaching-content/i2/packages';
export const i2Api = {
  list: async () => { const result = await apiRequest<{ items: WirePackage[] }>(base, {}); return { items: result.items.map(packageView) }; },
  get: async (id: string) => packageView(await apiRequest<WirePackage>(`${base}/${encodeURIComponent(id)}`, {})),
  register: async (id: string, requestId: string, payloadDigest: string) => (await apiRequest<{ receipt: I2Registration }>(`${base}/${encodeURIComponent(id)}/register`, { method: 'POST', body: { requestId, payloadDigest } })).receipt,
  registration: async (id: string) => { const result = await apiRequest<{ found: boolean; receipt?: I2Registration; localMapping?: LocalMapping }>(`${base}/${encodeURIComponent(id)}/registration`, {}); return { registration: result.receipt ? { ...result.receipt, ...result.localMapping } : null, registrationState: result.found ? 'registered' : 'pending' }; },
  deactivate: (id: string, requestId: string) => apiRequest<unknown>(`${base}/${encodeURIComponent(id)}/deactivate`, { method: 'POST', body: { requestId } }),
};
