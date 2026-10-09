/** A pending intent is scoped to the signed-in teacher and survives a page refresh. */
export interface StudentRecordRequest {
  teacherId: string;
  studentId: string;
  originalText: string;
  clientRequestId: string;
  conversationId?: string;
  taskId?: string;
  executionId?: string;
  recordId?: string;
  pendingActionId?: string;
}

const prefix = 'teaching-student-record:';
const key = (teacherId: string, studentId: string) => `${prefix}${encodeURIComponent(teacherId)}:${encodeURIComponent(studentId)}`;

export function readStudentRecordRequest(teacherId: string, studentId: string): StudentRecordRequest | null {
  const serialized = sessionStorage.getItem(key(teacherId, studentId));
  if (!serialized) return null;
  try {
    const value = JSON.parse(serialized) as StudentRecordRequest;
    if (value.teacherId === teacherId && value.studentId === studentId
      && typeof value.originalText === 'string' && typeof value.clientRequestId === 'string'
      && value.clientRequestId && ['conversationId', 'taskId', 'executionId', 'recordId', 'pendingActionId']
        .every(field => !(field in value) || typeof value[field as keyof StudentRecordRequest] === 'string')) return value;
  } catch { /* Corrupt pending state must not silently create another write. */ }
  throw new Error('记录恢复信息无法读取，请到 AI 助手核对保存结果。');
}

export function writeStudentRecordRequest(request: StudentRecordRequest): void {
  try { sessionStorage.setItem(key(request.teacherId, request.studentId), JSON.stringify(request)); }
  catch { throw new Error('无法保留记录的恢复信息，请保持页面打开并稍后重试。'); }
}

/** Clear only after both a persisted record receipt and its readback succeeded. */
export function acknowledgeStudentRecordRequest(teacherId: string, studentId: string, recordId: string): void {
  const current = readStudentRecordRequest(teacherId, studentId);
  if (current?.recordId === recordId) sessionStorage.removeItem(key(teacherId, studentId));
}

/** Only call after the matching proposal is authoritatively cancelled/expired. */
export function releaseStudentRecordProposal(teacherId: string, studentId: string, actionId: string): void {
  const current = readStudentRecordRequest(teacherId, studentId);
  if (current?.pendingActionId === actionId && !current.recordId) sessionStorage.removeItem(key(teacherId, studentId));
}

export function clearStudentRecordRequests(teacherId: string): void {
  const accountPrefix = `${prefix}${encodeURIComponent(teacherId)}:`;
  for (const id of Object.keys(sessionStorage)) if (id.startsWith(accountPrefix)) sessionStorage.removeItem(id);
}
