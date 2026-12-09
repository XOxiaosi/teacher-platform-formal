import { MAX_HISTORY_SESSIONS, MAX_INTAKE_STUDENTS } from './teaching-batch-limits.js';
import { createHash } from 'node:crypto';
import { err, ok, validationError, type CommonError, type Result } from '@teacher-platform/contracts';
import { parseCreateCandidate } from '../confirmation/teaching-create-actions.js';
import { validUnitPrice } from '../../features/students/unit-price.js';
import { parseSharedHistory, type SharedSession } from './shared-historical-completion-snapshot.js';

export const STUDENT_INTAKE_ACTION = 'students.intake' as const;
export const STUDENT_INTAKE_TOOL = 'students.intake.prepare';
export const invalidIntake = (message: string) => err(validationError(message, 'parameters'));
export const plainIntake = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const keys = (v: Record<string, unknown>, allowed: string[]) => Object.keys(v).every(k => allowed.includes(k));
const text = (v: unknown, max: number): v is string => typeof v === 'string' && Boolean(v.trim()) && v.length <= max;
export interface StudentIntakeAuthorization { students: Array<{ name: string; grade: string; studentId?: string; unitPriceCents?: number }>; writes: string[]; }
export interface IntakeStudent { key: string; name: string; grade: string; studentId?: string; unitPriceCents?: number; payment?: { paidAt: string; amount: number; units: number }; }
export interface IntakeWeekly { startDate: string; endDate?: string; weekdays: number[]; start: string; end: string; participants: string[]; format: '一对一' | '小班'; location: string; }
export interface IntakeOnce { day: string; start: string; end: string; participants: string[]; format: '一对一' | '小班'; location: string; }
export interface StudentIntakeRequest { students: IntakeStudent[]; weeklySchedule?: IntakeWeekly; weeklySchedules?: IntakeWeekly[]; onceSchedule?: IntakeOnce; historySessions: SharedSession[]; historyFormat?: '一对一' | '小班'; location: string; note: string; }

export function intakeWeeklySchedules(request: Pick<StudentIntakeRequest, 'weeklySchedule' | 'weeklySchedules'>): IntakeWeekly[] {
  return request.weeklySchedules ?? (request.weeklySchedule ? [request.weeklySchedule] : []);
}

export function parseStudentIntake(raw: unknown, now: Date): Result<StudentIntakeRequest, CommonError> {
  if (!plainIntake(raw) || !keys(raw, ['students', 'weeklySchedule', 'weeklySchedules', 'onceSchedule', 'historySessions', 'historyFormat', 'location', 'note'])
    || !Array.isArray(raw.students) || !raw.students.length || raw.students.length > MAX_INTAKE_STUDENTS) return invalidIntake(`请提供 1 至 ${MAX_INTAKE_STUDENTS} 名学生及完整安排`);
  const students: IntakeStudent[] = [];
  for (const s of raw.students) {
    if (!plainIntake(s) || !keys(s, ['key', 'name', 'grade', 'studentId', 'unitPriceCents', 'payment']) || !text(s.key, 64)
      || !/^[\p{L}\p{N}_-]+$/u.test(s.key) || !text(s.name, 80) || s.grade !== undefined && (typeof s.grade !== 'string' || s.grade.length > 40)
      || s.studentId !== undefined && !text(s.studentId, 128)
      || s.unitPriceCents !== undefined && (typeof s.unitPriceCents !== 'number' || !validUnitPrice(s.unitPriceCents))) return invalidIntake('学生引用、姓名、年级或单价无效');
    const name = s.name.trim(); const grade = typeof s.grade === 'string' ? s.grade.trim() : '';
    if (students.some(p => p.key === s.key
      || s.studentId !== undefined && p.studentId === s.studentId)) return invalidIntake('学生引用或姓名年级重复，请先明确名单');
    const value: IntakeStudent = { key: s.key, name, grade, ...(s.studentId ? { studentId: String(s.studentId) } : {}),
      ...(s.unitPriceCents !== undefined ? { unitPriceCents: s.unitPriceCents as number } : {}) };
    if (s.payment !== undefined) {
      const p = s.payment;
      if (!plainIntake(p) || !keys(p, ['paidAt', 'amount', 'units']) || typeof p.amount !== 'number' || !Number.isFinite(p.amount) || Math.abs(p.amount * 100 - Math.round(p.amount * 100)) > 1e-7
        || p.amount <= 0 || p.amount > 99_999_999 || !Number.isSafeInteger(p.units) || (p.units as number) <= 0 || (p.units as number) > 2_147_483_647
        || typeof p.paidAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(p.paidAt)
        || !Number.isFinite(Date.parse(p.paidAt)) || new Date(`${p.paidAt.slice(0, 10)}T00:00:00Z`).toISOString().slice(0, 10) !== p.paidAt.slice(0, 10)) return invalidIntake('请补全有效的缴费金额、购买次数和带时区付款日期');
      value.payment = { paidAt: new Date(p.paidAt).toISOString(), amount: p.amount, units: p.units as number };
    }
    students.push(value);
  }
  const studentKeys = new Set(students.map(s => s.key));
  if (raw.weeklySchedule !== undefined && raw.weeklySchedules !== undefined) return invalidIntake('每周安排请使用 weeklySchedules，不能同时提交新旧字段');
  const hasWeekly = raw.weeklySchedule !== undefined || raw.weeklySchedules !== undefined;
  if (hasWeekly && raw.onceSchedule !== undefined) return invalidIntake('请明确本次是一次课还是每周课，不能在同一草稿中混合');
  const parseWeekly = (w: unknown): Result<IntakeWeekly, CommonError> => {
    if (!plainIntake(w) || !keys(w, ['weekdays', 'start', 'end', 'startDate', 'endDate', 'participants', 'format', 'location'])) return invalidIntake('每周安排字段无效');
    const parsed = parseCreateCandidate('scheduling.create', { day: w.startDate, start: w.start, end: w.end, location: w.location,
      participants: w.participants, format: w.format, recurrence: 'weekly', weekdays: w.weekdays, endDate: w.endDate }, now);
    if (!parsed.ok) return parsed;
    if (parsed.value.kind !== 'schedule' || parsed.value.recurrence !== 'weekly' || parsed.value.participants.some(k => !studentKeys.has(k))) return invalidIntake('每周名单只能引用本草稿中的学生');
    const wv = parsed.value;
    return ok({ startDate: wv.day, ...(wv.endDate ? { endDate: wv.endDate } : {}), weekdays: wv.weekdays, start: wv.start, end: wv.end,
      participants: wv.participants, format: wv.format, location: wv.location });
  };
  let weeklySchedule: IntakeWeekly | undefined;
  let weeklySchedules: IntakeWeekly[] | undefined;
  if (raw.weeklySchedule !== undefined) {
    const parsed = parseWeekly(raw.weeklySchedule); if (!parsed.ok) return parsed;
    weeklySchedule = parsed.value;
  }
  if (raw.weeklySchedules !== undefined) {
    if (!Array.isArray(raw.weeklySchedules) || !raw.weeklySchedules.length || raw.weeklySchedules.length > 10) return invalidIntake('每周安排须提供 1 至 10 组');
    const parsed: IntakeWeekly[] = [];
    for (const value of raw.weeklySchedules) { const item = parseWeekly(value); if (!item.ok) return item; parsed.push(item.value); }
    if (new Set(parsed.map(value => JSON.stringify(value))).size !== parsed.length) return invalidIntake('每周安排不可重复');
    weeklySchedules = parsed;
  }
  let onceSchedule: IntakeOnce | undefined;
  if (raw.onceSchedule !== undefined) {
    const w = raw.onceSchedule;
    if (!plainIntake(w) || !keys(w, ['day', 'start', 'end', 'participants', 'format', 'location'])) return invalidIntake('一次课程字段无效');
    const parsed = parseCreateCandidate('scheduling.create', { ...w, recurrence: 'once' }, now);
    if (!parsed.ok) return parsed;
    if (parsed.value.kind !== 'schedule' || parsed.value.participants.some(k => !studentKeys.has(k))) return invalidIntake('一次课程只能引用本草稿中的学生');
    const v = parsed.value;
    onceSchedule = { day: v.day, start: v.start, end: v.end, participants: v.participants, format: v.format, location: v.location };
  }
  let historySessions: SharedSession[] = [];
  if (raw.historySessions !== undefined) {
    if (!Array.isArray(raw.historySessions)) return invalidIntake('历史课程格式无效');
    if (raw.historySessions.length > MAX_HISTORY_SESSIONS) return invalidIntake(`同一批最多补录 ${MAX_HISTORY_SESSIONS} 堂历史课程`);
    const transformed = [];
    for (const s of raw.historySessions) {
      if (!plainIntake(s) || !keys(s, ['day', 'start', 'end', 'attendances']) || !Array.isArray(s.attendances)) return invalidIntake('历史课程格式无效');
      const attendances = [];
      for (const a of s.attendances) {
        if (!plainIntake(a) || !keys(a, ['studentKey', 'status', 'deductionUnits']) || typeof a.studentKey !== 'string' || !studentKeys.has(a.studentKey)) return invalidIntake('历史出勤只能引用本草稿中的实际学生');
        attendances.push({ studentId: a.studentKey, status: a.status, ...(a.deductionUnits !== undefined ? { deductionUnits: a.deductionUnits } : {}) });
      }
      transformed.push({ day: s.day, start: s.start, end: s.end, attendances });
    }
    if (transformed.length) {
      const parsed = parseSharedHistory({ sessions: transformed, location: raw.location, note: raw.note }, now); if (!parsed.ok) return parsed;
      historySessions = parsed.value.sessions;
    }
  }
  if (raw.historyFormat !== undefined && (raw.historyFormat !== '一对一' && raw.historyFormat !== '小班' || !historySessions.length)) return invalidIntake('历史课程形式必须为一对一或小班，并提供对应历史课程');
  if (raw.historyFormat === '一对一' && historySessions.some(s => s.attendances.length !== 1)) return invalidIntake('一对一历史课程每堂只能有一名实际成员');
  if (raw.location !== undefined && (typeof raw.location !== 'string' || raw.location.length > 200)
    || raw.note !== undefined && (typeof raw.note !== 'string' || raw.note.length > 1000)) return invalidIntake('地点或备注格式无效');
  return ok({ students: students.sort((a, b) => a.key.localeCompare(b.key)), ...(weeklySchedule ? { weeklySchedule } : {}), ...(weeklySchedules ? { weeklySchedules } : {}), ...(onceSchedule ? { onceSchedule } : {}), historySessions,
    ...(raw.historyFormat !== undefined ? { historyFormat: raw.historyFormat } : {}),
    location: typeof raw.location === 'string' && raw.location.trim() ? raw.location.trim() : '待补充', note: typeof raw.note === 'string' ? raw.note.trim() : '' });
}

export function validateStudentIntakeAuthorization(request: StudentIntakeRequest, grant: StudentIntakeAuthorization | undefined): Result<void, CommonError> {
  if (!grant || !Array.isArray(grant.students) || !grant.students.every(s => plainIntake(s) && typeof s.name === 'string' && typeof s.grade === 'string'
      && (s.studentId === undefined || typeof s.studentId === 'string') && (s.unitPriceCents === undefined || typeof s.unitPriceCents === 'number' && validUnitPrice(s.unitPriceCents)))
    || !Array.isArray(grant.writes) || !grant.writes.every(w => typeof w === 'string') || !grant.writes.includes('students.create.prepare')) return invalidIntake('当前教师消息未授权复合建档');
  const identities = (students: Array<{ name: string; grade: string }>) => students.map(s => JSON.stringify([s.name.trim(), s.grade.trim()])).sort();
  if (JSON.stringify(identities(request.students)) !== JSON.stringify(identities(grant.students))) return invalidIntake('草稿学生名单或年级超出教师明确授权');
  if (grant.students.some(s => s.studentId !== undefined && request.students.find(r => r.name === s.name && r.grade === s.grade)?.studentId !== s.studentId)
    || request.students.some(s => s.studentId !== undefined && grant.students.find(r => r.name === s.name && r.grade === s.grade)?.studentId !== s.studentId)) return invalidIntake('草稿学生与教师明确选择的档案不符');
  if (grant.students.some(s => request.students.find(r => r.name === s.name && r.grade === s.grade)?.unitPriceCents !== s.unitPriceCents)
    || request.students.some(s => s.unitPriceCents !== undefined && !grant.writes.includes('students.unitPrice.prepare'))
    || grant.writes.includes('students.unitPrice.prepare') !== request.students.some(s => s.unitPriceCents !== undefined)) return invalidIntake('草稿单价未由教师明确授权或与授权金额不符');
  if (request.students.some(s => s.payment) && !grant.writes.includes('payments.create.prepare')
    || (intakeWeeklySchedules(request).length > 0 || request.onceSchedule) && !grant.writes.includes('scheduling.prepare')
    || request.historySessions.length && !grant.writes.includes('lessons.backfillGroupComplete.prepare')) return invalidIntake('草稿包含教师未授权的业务安排');
  if (grant.writes.includes('payments.create.prepare') && !request.students.some(s => s.payment)
    || grant.writes.includes('scheduling.prepare') && !intakeWeeklySchedules(request).length && !request.onceSchedule
    || grant.writes.includes('lessons.backfillGroupComplete.prepare') && !request.historySessions.length) return invalidIntake('本次完整安排仍缺缴费、排课或历史课程关键信息，请补齐后再生成最终确认卡');
  return ok(undefined);
}

/** Semantic facts locate retries; identity binding remains a separate, mandatory check. */
export function studentIntakeFacts(teacherId: string, conversationId: string, request: StudentIntakeRequest): string {
  const identity = (key: string) => { const s = request.students.find(s => s.key === key)!; return JSON.stringify([s.name, s.grade]); };
  const students = request.students.map(s => ({ identity: identity(s.key), payment: s.payment ?? null,
    ...(s.unitPriceCents !== undefined ? { unitPriceCents: s.unitPriceCents } : {}) })).sort((a, b) => a.identity.localeCompare(b.identity));
  const weeklyList = intakeWeeklySchedules(request).map(w => ({ ...w, participants: w.participants.map(identity).sort() }));
  const weekly = request.weeklySchedules !== undefined ? weeklyList : weeklyList[0] ?? null;
  const once = request.onceSchedule ? { ...request.onceSchedule, participants: request.onceSchedule.participants.map(identity).sort() } : null;
  const history = request.historySessions.map(s => ({ day: s.day, start: s.start, end: s.end,
    attendances: s.attendances.map(a => ({ identity: identity(a.studentId), status: a.status, deductionUnits: a.deductionUnits })).sort((a, b) => a.identity.localeCompare(b.identity)) }));
  const historyFormat = request.historyFormat ?? (request.students.length === 1 ? '一对一' : '小班');
  return `intake:${createHash('sha256').update(JSON.stringify([teacherId, conversationId, students, weekly, once, history, historyFormat, request.location, request.note])).digest('hex')}`;
}

export function studentIntakeIntent(teacherId: string, conversationId: string, request: StudentIntakeRequest): string {
  const identities = request.students.map(s => [s.name, s.grade, s.studentId ?? null]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return `${studentIntakeFacts(teacherId, conversationId, request)}:${createHash('sha256').update(JSON.stringify(identities)).digest('hex').slice(0, 24)}`;
}
