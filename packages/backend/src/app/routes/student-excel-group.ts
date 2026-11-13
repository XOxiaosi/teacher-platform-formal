import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import { buildSharedHistoryCandidate, parseSharedHistory } from '../teaching-runtime/shared-historical-completion-snapshot.js';
import { createSharedHistoricalCompletionExecutor } from '../teaching-runtime/shared-historical-completion-proposal.js';

export type GroupMember = { studentId: string; lesson: Record<string, unknown> };

/** Only combine explicitly marked small-group rows with identical actual times. */
export async function importExcelGroup(tx: Prisma.TransactionClient, teacherId: string, requestId: string, members: GroupMember[]): Promise<'created' | 'invalid'> {
  if (members.length < 2 || members.length > 10) return 'invalid';
  const first = members[0].lesson;
  if (members.some(({ lesson }) => lesson.format !== '小班' || lesson.day !== first.day || lesson.start !== first.start || lesson.end !== first.end)) return 'invalid';
  const attendances = members.map(({ studentId, lesson }) => ({ studentId,
    status: ['已出勤', '出勤', '已上课'].includes(String(lesson.status)) ? 'attended' : ['缺勤', '未出勤'].includes(String(lesson.status)) ? 'absent' : 'invalid',
    deductionUnits: lesson.deduction }));
  if (attendances.some(a => a.status === 'invalid' || !Number.isSafeInteger(a.deductionUnits) || (a.deductionUnits as number) < 0)) return 'invalid';
  const now = await createDatabaseTrustedClock(tx).now(); if (!now.ok) throw new Error('IMPORT_CLOCK_FAILED');
  const parsed = parseSharedHistory({ sessions: [{ day: first.day, start: first.start, end: first.end, attendances }], location: '待补充', note: 'Excel 导入的小班上课记录' }, now.value);
  if (!parsed.ok) return 'invalid';
  const candidate = await buildSharedHistoryCandidate(tx, teacherId, parsed.value);
  if (!candidate.ok || candidate.value.snapshots.some(snapshot => snapshot !== null)) return 'invalid';
  const key = createHash('sha256').update(requestId).digest('hex');
  const result = await createSharedHistoricalCompletionExecutor(tx).execute({ teacherId, target: { type: 'Student', id: candidate.value.students[0].id }, pendingActionId: `excel-${key}`, importSource: 'excel', parameters: { candidate: candidate.value } });
  if (!result.ok) throw new Error('IMPORT_GROUP_FAILED');
  return 'created';
}
