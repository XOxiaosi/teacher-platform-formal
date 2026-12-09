export const MAX_HISTORY_SESSIONS = 30;
export const MAX_INTAKE_STUDENTS = 200;

function batchLimitError(kind: 'history' | 'students', count: number) {
  const history = kind === 'history';
  const unit = history ? '堂' : '人';
  const limit = history ? MAX_HISTORY_SESSIONS : MAX_INTAKE_STUDENTS;
  const remaining = count - limit;
  const reason = history
    ? `这次要补 ${count} 堂课，一次最多能补 ${limit} 堂。这次没有补录，也没扣课时。`
    : `这次名单上有 ${count} 人，一次最多能新增 ${limit} 人。这次没有新增学生档案。`;
  const first = history ? `先发前 ${limit} 堂课的补录要求` : `先发前 ${limit} 人的名单`;
  const rest = remaining <= limit ? `再发剩下的 ${remaining} ${unit}`
    : `剩下的 ${remaining} ${unit}再分几次发，每次最多 ${limit} ${unit}`;
  return { code: 'VALIDATION_ERROR' as const, field: `teachingBatchLimit.${kind}.${count}`,
    message: `${reason}${first}，看到已保存后，${rest}。` };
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
