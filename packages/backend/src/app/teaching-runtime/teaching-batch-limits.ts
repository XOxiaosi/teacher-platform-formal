export const MAX_HISTORY_SESSIONS = 30;
export const MAX_INTAKE_STUDENTS = 200;

function batchLimitError(kind: 'history' | 'students', count: number) {
  const history = kind === 'history';
  const operation = history ? '历史补录' : '批量建档';
  const unit = history ? '堂' : '人';
  const limit = history ? MAX_HISTORY_SESSIONS : MAX_INTAKE_STUDENTS;
  return { code: 'VALIDATION_ERROR' as const, field: `teachingBatchLimit.${kind}.${count}`,
    message: `${operation}本次提交了 ${count} ${unit}，单批最多 ${limit} ${unit}。本批未保存，请分批提交。` };
}

/** Rebuild this user-facing message from a typed limit error, never forward arbitrary error text. */
export function publicTeachingBatchLimitNotice(error: { code: string; field?: string }): string | undefined {
  if (error.code !== 'VALIDATION_ERROR') return;
  const match = /^teachingBatchLimit\.(history|students)\.([1-9]\d{0,4})$/u.exec(error.field ?? '');
  if (!match) return;
  const kind = match[1] === 'history' ? 'history' : 'students';
  const count = Number(match[2]);
  if (count > (kind === 'history' ? MAX_HISTORY_SESSIONS : MAX_INTAKE_STUDENTS)) return batchLimitError(kind, count).message;
}

/** Reject oversized batches before offering a confirmation that cannot execute. */
export function teachingBatchLimitError(tool: string, args: Record<string, unknown>) {
  if (tool === 'students.intake.prepare' && Array.isArray(args.students) && args.students.length > MAX_INTAKE_STUDENTS) {
    return batchLimitError('students', args.students.length);
  }
  const sessions = tool === 'students.intake.prepare' ? args.historySessions
    : /^lessons\.backfill(?:Complete|GroupComplete|MemberZero)\.prepare$/u.test(tool) ? args.sessions : undefined;
  if (Array.isArray(sessions) && sessions.length > MAX_HISTORY_SESSIONS) {
    return batchLimitError('history', sessions.length);
  }
}
