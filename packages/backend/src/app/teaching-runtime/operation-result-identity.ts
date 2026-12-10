const object = (value: unknown): value is Record<string, any> => value !== null && typeof value === 'object' && !Array.isArray(value);
export const GROUP_BACKFILL_FORMAT_ERROR = '小班补录的形式已固定，请移除 format 字段；业务参数只接受 sessions、location、note。';

/** Group-backfill retries address the same courses even when a rejected extra
 * field or the intent wording changes. This groups outcomes, never tool inputs. */
export function operationResultIdentity(name: string, args: unknown): unknown {
  if (name !== 'lessons.backfillGroupComplete.prepare' || !object(args)
    || !Array.isArray(args.sessions) || !args.sessions.length) return args;
  const targets = [];
  for (const row of args.sessions) {
    if (!object(row) || typeof row.day !== 'string' || typeof row.start !== 'string'
      || typeof row.end !== 'string' || !Array.isArray(row.attendances) || !row.attendances.length
      || row.attendances.some(member => !object(member) || typeof member.studentId !== 'string')) return args;
    targets.push({ day: row.day, start: row.start, end: row.end,
      attendances: row.attendances.map(member => ({ studentId: member.studentId as string,
        status: member.status, deductionUnits: member.deductionUnits }))
        .sort((a, b) => a.studentId.localeCompare(b.studentId)) });
  }
  return { targets: targets.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) };
}
