import { MAX_HISTORY_SESSIONS } from './teaching-batch-limits.js';
import { GROUP_BACKFILL_FORMAT_ERROR } from './operation-result-identity.js';
import type { Prisma, PrismaClient } from '@prisma/client';
import { err, notFound, ok, validationError, type CommonError, type Result } from '@teacher-platform/contracts';
import { createLessonLedgerService, type LessonLedgerBalance } from '../../features/payments/index.js';
import { decryptFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { hasSourceNumber, sourceNumber } from './source-numbers.js';
import { normalizedFollowUp, supersededStudentNames } from './backfill-follow-up.js';

export const invalidSharedHistory = (message: string) => err(validationError(message, 'parameters'));
export const GROUP_ATTENDANCE_QUESTION = '这批课是每堂都到齐吗？有缺勤的话，告诉我日期和学生就行。';
export type HistoryDb = PrismaClient | Prisma.TransactionClient;
export interface SharedAttendance { studentId: string; status: 'attended' | 'absent'; deductionUnits: number; }
export interface SharedSession { day: string; start: string; end: string; attendances: SharedAttendance[]; }
export interface SharedHistoryRequest { sessions: SharedSession[]; location: string; note: string; }
export interface SharedCourseSnapshot { id: string; status: string; updatedAt: string; participants: string[]; lessons: Array<{ id: string; studentId: string; status: string; updatedAt: string; billingExempt: boolean; entries: Array<{ id: string; delta: number; type: string }> }>; }
export interface SharedHistoryCandidate extends SharedHistoryRequest {
  students: Array<{ id: string; name: string; updatedAt: string; before: LessonLedgerBalance; after: LessonLedgerBalance }>;
  snapshots: Array<SharedCourseSnapshot | null>;
}
const plain = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).every(key => keys.includes(key));
export const sessionStart = (s: SharedSession) => new Date(`${s.day}T${s.start}:00+08:00`);
export const sessionEnd = (s: SharedSession) => new Date(`${s.day}T${s.end}:00+08:00`);

const FIRST_LESSONS = /(?:录入|补录|补|处理)\s*前\s*([0-9零〇一二两三四五六七八九十百]+)\s*(?:次|堂|节)\s*课?/u;
const THROUGH_DAY = /(?:补(?:录)?|录(?:入)?|处理)到\s*(?:([\d零〇一二三四五六七八九]{4})[年/.-])?([\d零〇一二两三四五六七八九十]{1,3})[月/.-]([\d零〇一二两三四五六七八九十]{1,3})(?:日|号)?/u;

export function isSharedHistoryReference(source: string): boolean {
  const text = normalizedFollowUp(source.trim());
  const range = FIRST_LESSONS.exec(text) ?? THROUGH_DAY.exec(text);
  if (range && /^(?:(?:请|帮我|麻烦|先|只|仅)\s*)*(?:[。！!\s]*)$/u.test(text.slice(0, range.index) + text.slice(range.index + range[0].length))) return true;
  return /^(?:请|帮我|麻烦)?\s*(?:补录|补记|录入|继续补|重试).{0,5}(?:这|那|上次|上一笔|先前|之前|刚才|前面).{0,12}(?:课|堂|批|次|安排|笔)[。！!\s]*$/u.test(text);
}

export function sharedHistoryScope(messages: readonly string[], year?: number) {
  const newestFirst = [...messages].reverse().map(message => normalizedFollowUp(message, year));
  const first = newestFirst.find(source => FIRST_LESSONS.test(source))?.match(FIRST_LESSONS);
  const through = newestFirst.find(source => THROUGH_DAY.test(source))?.match(THROUGH_DAY);
  return { first: first ? sourceNumber(first[1]!) : undefined, through };
}

export function validateSharedHistoryScope(scope: ReturnType<typeof sharedHistoryScope>, sessions: SharedSession[]) {
  if (scope.first !== undefined && scope.first !== sessions.length) {
    return invalidSharedHistory('这批堂数和老师指定的范围不一致，尚未补录');
  }
  const through = scope.through;
  if (through) {
    const years = new Set(sessions.map(session => session.day.slice(0, 4)));
    const year = through[1] ? sourceNumber(through[1]) : years.size === 1 ? sessions[0]!.day.slice(0, 4) : undefined;
    const month = sourceNumber(through[2]!);
    const dateOfMonth = sourceNumber(through[3]!);
    const day = `${year}-${String(month).padStart(2, '0')}-${String(dateOfMonth).padStart(2, '0')}`;
    const date = new Date(`${day}T00:00:00Z`);
    if (!year || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day
      || sessions.some(session => session.day > day)) {
      return invalidSharedHistory('这批日期超出老师指定的截止范围，尚未补录');
    }
  }
  return ok(undefined);
}

/** Contextual requests use teacher statements for attendance, never a proposed card. */
export async function groupBackfillFactQuestion(db: HistoryDb, teacherId: string, cipher: FieldCipher,
  messages: readonly string[], history: SharedHistoryRequest, attendanceConfirmed: boolean): Promise<string | undefined> {
  const evidence = messages.map(message => message.replace(/“[^”]*”|「[^」]*」|`[^`]*`|"[^"\n]*"/gu, ' ').replace(/\s/g, ''));
  const attendance = history.sessions.flatMap(session => session.attendances);
  const ids = [...new Set(attendance.map(item => item.studentId))];
  const students = await db.student.findMany({ where: { teacherId, id: { in: ids } }, select: { id: true, name: true } });
  const names = new Map(students.map(student => [student.id, decryptFieldValue(cipher, student.name)]));
  const superseded = supersededStudentNames(messages);
  const mentions = (message: string, name: string) => message.includes(name) || name.length >= 3 && message.includes(name.slice(1));
  if (ids.some(id => !names.get(id) || superseded.has(names.get(id)!) || !evidence.some(message => mentions(message, names.get(id)!))))
    return '请告诉我这批课要补录哪几位学生。';
  const allAttended = /(?:默认出勤|全勤|没有缺勤|一次没落|每(?:次|堂|节)都(?:出勤|到|来|上了)|(?:都|均)(?:出勤|到|来|上了)|实际出勤)/u;
  const absence = /(?:缺勤|请假|未到|未出勤|没到|没来|没上)/u;
  const attendanceLines = evidence.filter(message => !/(?:不确定|不清楚|待核对|没确认|是否|吗[？?]?$)/u.test(message)
    && (allAttended.test(message) || absence.test(message) || /(?:出勤[：:]|[\p{Script=Han}]{2,}出勤)/u.test(message)));
  const absent = attendance.filter(item => item.status === 'absent');
  if (attendanceConfirmed ? absent.length > 0 : !attendanceLines.length || absent.some(({ studentId }) =>
    !attendanceLines.some(message => mentions(message, names.get(studentId)!) && absence.test(message)))) return GROUP_ATTENDANCE_QUESTION;
  if (attendance.some(({ status, deductionUnits }) => status === 'attended' && deductionUnits !== 1
    && !evidence.some(message => /扣/u.test(message) && hasSourceNumber(message, deductionUnits))))
    return '有课程的扣课次数和默认值不同，请告诉我哪堂课、哪位学生、扣几次。';
}

export function parseSharedHistory(raw: unknown, now: Date): Result<SharedHistoryRequest, CommonError> {
  if (plain(raw) && Object.hasOwn(raw, 'format'))
    return invalidSharedHistory(GROUP_BACKFILL_FORMAT_ERROR);
  if (!plain(raw) || !exactKeys(raw, ['sessions', 'location', 'note'])) return invalidSharedHistory('尚未整理出有效的小班补录清单');
  if (!Array.isArray(raw.sessions) || !raw.sessions.length) return invalidSharedHistory('请先列出实际要补录的小班课次');
  if (raw.sessions.length > MAX_HISTORY_SESSIONS) return invalidSharedHistory(`请提供 1 至 ${MAX_HISTORY_SESSIONS} 堂实际历史课程`);
  if (raw.location !== undefined && (typeof raw.location !== 'string' || raw.location.length > 200)) return invalidSharedHistory('地点格式无效');
  if (raw.note !== undefined && (typeof raw.note !== 'string' || raw.note.length > 1000)) return invalidSharedHistory('备注格式无效');
  const sessions: SharedSession[] = [];
  for (const row of raw.sessions) {
    if (!plain(row) || !exactKeys(row, ['day', 'start', 'end', 'attendances']) || typeof row.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.day)
      || typeof row.start !== 'string' || typeof row.end !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(row.start) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(row.end) || row.start >= row.end
      || !Array.isArray(row.attendances) || row.attendances.length < 1 || row.attendances.length > 100) return invalidSharedHistory('每堂必须给出有效北京时间和实际成员的出勤情况');
    const day = new Date(`${row.day}T00:00:00Z`);
    if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== row.day) return invalidSharedHistory('历史日期无效');
    const attendances: SharedAttendance[] = [];
    for (const item of row.attendances) {
      if (!plain(item) || !exactKeys(item, ['studentId', 'status', 'deductionUnits']) || typeof item.studentId !== 'string' || !item.studentId.trim() || item.studentId.length > 128
        || (item.status !== 'attended' && item.status !== 'absent')) return invalidSharedHistory('请明确每名实际成员及出勤状态');
      // Host business default: one unit for attendance, zero for absence; the preview always exposes the resolved value.
      const deductionUnits = item.deductionUnits === undefined ? (item.status === 'attended' ? 1 : 0) : item.deductionUnits;
      const studentId = item.studentId.trim();
      if (!Number.isSafeInteger(deductionUnits) || (deductionUnits as number) < 0 || (deductionUnits as number) > 2_147_483_647 || (item.status === 'absent' && deductionUnits !== 0)
        || attendances.some(a => a.studentId === studentId)) return invalidSharedHistory('扣课次数无效、缺勤不能扣课，且成员不能重复');
      attendances.push({ studentId, status: item.status, deductionUnits: deductionUnits as number });
    }
    const session = { day: row.day, start: row.start, end: row.end, attendances: attendances.sort((a, b) => a.studentId.localeCompare(b.studentId)) };
    if (sessionEnd(session) > now) return invalidSharedHistory('只能补录已经结束的课程');
    if (sessions.some(s => sessionStart(s) < sessionEnd(session) && sessionEnd(s) > sessionStart(session))) return invalidSharedHistory('历史课程不能重复或互相重叠');
    sessions.push(session);
  }
  return ok({ sessions: sessions.sort((a, b) => sessionStart(a).getTime() - sessionStart(b).getTime()), location: typeof raw.location === 'string' && raw.location.trim() ? raw.location.trim() : '待补充', note: typeof raw.note === 'string' ? raw.note.trim() : '' });
}

export async function readSharedCourse(db: HistoryDb, teacherId: string, session: SharedSession): Promise<Result<SharedCourseSnapshot | null, CommonError>> {
  const rows = await db.schedule.findMany({ where: { teacherId, status: { not: 'cancelled' }, scheduledStartTs: { lt: sessionEnd(session) }, scheduledEndTs: { gt: sessionStart(session) } },
    include: { participants: true, lessons: { include: { lessonLedgerEntries: { orderBy: { id: 'asc' } } }, orderBy: { studentId: 'asc' } } } });
  if (!rows.length) return ok(null);
  if (rows.length !== 1) return invalidSharedHistory('该时段存在重叠课程，请先核对');
  const row = rows[0]!;
  const participants = (row.participants.length ? row.participants.map(p => p.studentId) : row.studentId ? [row.studentId] : []).sort();
  if (row.type !== 'lesson' || row.classFormat !== 'small_group' || row.scheduledStartTs.getTime() !== sessionStart(session).getTime() || row.scheduledEndTs.getTime() !== sessionEnd(session).getTime()
    || JSON.stringify(participants) !== JSON.stringify(session.attendances.map(a => a.studentId).sort()) || !['planned', 'extra', 'completed'].includes(row.status)) return invalidSharedHistory('已有课程时间、形式或成员与补录不一致，请核对原课');
  if (row.status !== 'completed' && row.lessons.length) return invalidSharedHistory('待完课课程已有出勤记录，请先核对');
  if (row.status === 'completed') {
    if (row.lessons.length !== participants.length) return invalidSharedHistory('已有完课记录不完整，请先核对');
    for (const a of session.attendances) {
      const lesson = row.lessons.find(l => l.studentId === a.studentId);
      const entries = lesson?.lessonLedgerEntries.filter(e => ['attendance_deduction', 'attendance_reversal'].includes(e.entryType)) ?? [];
      if (!lesson || lesson.teacherId !== teacherId || lesson.status !== a.status || lesson.billingExempt !== (a.status === 'attended' && a.deductionUnits === 0)
        || entries.reduce((sum, e) => sum + e.lessonDelta, 0) !== -a.deductionUnits) return invalidSharedHistory('已有完课的出勤或扣课不同，请先核对原记录');
    }
  }
  return ok({ id: row.id, status: row.status, updatedAt: row.updatedAtTs.toISOString(), participants,
    lessons: row.lessons.map(l => ({ id: l.id, studentId: l.studentId, status: l.status, updatedAt: l.updatedAtTs.toISOString(), billingExempt: l.billingExempt,
      entries: l.lessonLedgerEntries.map(e => ({ id: e.id, delta: e.lessonDelta, type: e.entryType })) })) });
}

export async function buildSharedHistoryCandidate(db: HistoryDb, teacherId: string, request: SharedHistoryRequest, cipher?: FieldCipher): Promise<Result<SharedHistoryCandidate, CommonError>> {
  const ids = [...new Set(request.sessions.flatMap(s => s.attendances.map(a => a.studentId)))].sort();
  const rows = await db.student.findMany({ where: { teacherId, id: { in: ids } }, select: { id: true, name: true, updatedAtTs: true }, orderBy: { id: 'asc' } });
  if (rows.length !== ids.length) return err(notFound('学生不存在'));
  const snapshots: Array<SharedCourseSnapshot | null> = [];
  for (const session of request.sessions) { const value = await readSharedCourse(db, teacherId, session); if (!value.ok) return value; snapshots.push(value.value); }
  const ledger = createLessonLedgerService({ getClient: async () => db, cipher });
  const students: SharedHistoryCandidate['students'] = [];
  for (const student of rows) {
    const balance = await ledger.calculateBalance({ teacherId, studentId: student.id }); if (!balance.ok) return balance;
    const units = request.sessions.reduce((sum, s, i) => sum + (snapshots[i]?.status === 'completed' ? 0 : s.attendances.find(a => a.studentId === student.id)?.deductionUnits ?? 0), 0);
    students.push({ id: student.id, name: student.name, updatedAt: student.updatedAtTs.toISOString(), before: balance.value,
      after: { ...balance.value, attended: balance.value.attended + units, remaining: balance.value.remaining - units } });
  }
  return ok({ ...request, students, snapshots });
}

export function storedSharedHistory(raw: unknown, now: Date): Result<SharedHistoryCandidate, CommonError> {
  if (!plain(raw) || !exactKeys(raw, ['candidate']) || !plain(raw.candidate) || !exactKeys(raw.candidate, ['sessions', 'location', 'note', 'students', 'snapshots'])) return invalidSharedHistory('多人历史确认快照无效');
  const c = raw.candidate;
  const parsed = parseSharedHistory({ sessions: c.sessions, location: c.location, note: c.note }, now);
  if (!parsed.ok || !Array.isArray(c.students) || !c.students.length || !Array.isArray(c.snapshots) || c.snapshots.length !== parsed.value.sessions.length) return invalidSharedHistory('多人历史确认快照无效');
  if (JSON.stringify(parsed.value) !== JSON.stringify({ sessions: c.sessions, location: c.location, note: c.note })
    || c.students.some(s => !plain(s) || typeof s.id !== 'string' || typeof s.name !== 'string' || typeof s.updatedAt !== 'string' || !plain(s.before) || !plain(s.after))) return invalidSharedHistory('多人历史确认快照无效');
  // Every server-owned field is compared with a fresh canonical snapshot before any write.
  return ok(c as unknown as SharedHistoryCandidate);
}
