import type { ContentServiceOptions } from '../types.js';

export const TRANSPORT = 'I2-platform/1';
export const RECEIVER = 'teacher-platform-c3-isolated';
export const MAX_BYTES = 256 * 1024 * 1024;
export type AssessmentRef = { system: string; id: string; releaseVersion: number };
export type TeacherIdentity = { ownerId: string; system: string; teacherId: string; mappingRevision: number };
export type Envelope = { contractVersion: string; transferId: string; attemptId: string; producer: string; receiverSystem: string; teacherIdentityRef: TeacherIdentity; assessmentRef: AssessmentRef; payloadDigest: string };
export type AccessState = 'available' | 'withdrawn' | 'quality-expired' | 'revoked' | 'unknown';
export type I2Config = {
  mode: 'isolated'; receiverSystem: typeof RECEIVER; serviceToken: string;
  python: string; authorizeUrl: string; authorizeToken: string;
  bindings: Array<{ producer: 'question-bank-c2'; ownerId: string; externalTeacherId: string; mappingRevision: number; platformTeacherId: string; active: boolean }>;
};
export type AuthorityResult = { contractVersion: 'I2-platform-authority/1'; use: 'new' | 'history'; authorized: boolean; envelope: Envelope; checkedAt: string; notAfter: string; state: AccessState; revokedPublicationRefs: unknown[] };
export type ReceiptBase = { contractVersion: typeof TRANSPORT; receiptId: string; receiverSystem: typeof RECEIVER; producer: 'question-bank-c2'; teacherIdentityRef: TeacherIdentity; platformTeacherId: string; assessmentRef: AssessmentRef; payloadDigest: string; transport: { transferId: string; attemptId: string } };
export type ReceiveReceipt = ReceiptBase & ({ phase: 'receive'; status: 'received'; receivedAt: string; packageId: string } | { phase: 'receive'; status: 'rejected'; rejectedAt: string; error: { code: string; field: string; message: string } });
export type RegistrationReceipt = ReceiptBase & { phase: 'registration'; status: 'registered'; registeredAt: string; packageId: string; receiveReceiptId: string; operationId: string; examId: string; documentVersion: 1; items: Array<{ itemId: string; questionId: string }> };
export type ReceiptQuery = { found: false } | { found: true; receiveReceipt: ReceiveReceipt; registrationState: 'pending' | 'registered' | 'rejected'; registrationReceipt: RegistrationReceipt | null };
export type I2Options = ContentServiceOptions & { config: I2Config;
  /** Test injection replaces the HTTP transport only; response validation remains mandatory. */
  authorize?: (envelope: Envelope, use: 'new' | 'history') => Promise<unknown>;
};
export class I2Fault extends Error {
  constructor(readonly code: string, readonly field: string, message: string, readonly status = 409) { super(message); }
}
export function fault(code: string, field: string, message: string, status = 409): never { throw new I2Fault(code, field, message, status); }
export function exact(v: unknown, fields: string[]): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === fields.length && fields.every(k => Object.hasOwn(v, k));
}
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const aa = a as Record<string, unknown>, bb = b as Record<string, unknown>;
  return Object.keys(aa).length === Object.keys(bb).length && Object.keys(aa).every(k => Object.hasOwn(bb, k) && same(aa[k], bb[k]));
}
export const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
export const digest = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export function validateEnvelope(v: unknown): asserts v is Envelope {
  if (!exact(v, ['contractVersion','transferId','attemptId','producer','receiverSystem','teacherIdentityRef','assessmentRef','payloadDigest']) || v.contractVersion !== TRANSPORT || !uuid(v.transferId) || !uuid(v.attemptId) || v.producer !== 'question-bank-c2' || v.receiverSystem !== RECEIVER || !digest(v.payloadDigest)) fault('i2_invalid','envelope','交接身份无效');
  const t = v.teacherIdentityRef, a = v.assessmentRef;
  const text = (x: unknown) => typeof x === 'string' && x.length > 0 && x.length <= 160 && !/[\x00-\x1f]/.test(x);
  if (!exact(t, ['ownerId','system','teacherId','mappingRevision']) || !text(t.ownerId) || t.system !== RECEIVER || !text(t.teacherId) || !Number.isSafeInteger(t.mappingRevision) || Number(t.mappingRevision) < 1) fault('i2_invalid','teacherIdentityRef','教师绑定无效');
  if (!exact(a, ['system','id','releaseVersion']) || a.system !== v.producer || !uuid(a.id) || !Number.isSafeInteger(a.releaseVersion) || Number(a.releaseVersion) < 1) fault('i2_invalid','assessmentRef','固定版本引用无效');
}
