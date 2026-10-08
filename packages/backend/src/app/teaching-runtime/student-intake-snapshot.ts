import type { Prisma, PrismaClient } from '@prisma/client';
import { err, notFound, ok, type CommonError, type Result } from '@teacher-platform/contracts';
import { createLessonLedgerService, type LessonLedgerBalance } from '../../features/payments/index.js';
import { decryptFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { hasLessonOccurrenceConflict } from '../../shared/lesson-occurrence-conflict/index.js';
import { sessionStart, sessionEnd, type SharedCourseSnapshot, type SharedSession } from './shared-historical-completion-snapshot.js';
import { intakeHistoryFormat, readIntakeCourse } from './student-intake-history.js';
import { intakeWeeklySchedules, invalidIntake, type StudentIntakeRequest, type IntakeWeekly } from './student-intake-parser.js';

type Db = PrismaClient | Prisma.TransactionClient;
export interface IntakeStudentSnapshot { key: string; id: string | null; updatedAt: string | null; paymentId: string | null; before: LessonLedgerBalance; after: LessonLedgerBalance; unitPrice?: { beforeCents: number | null; afterCents: number }; }
export interface StudentIntakeSnapshot { students: IntakeStudentSnapshot[]; rule: { id: string; updatedAt: string } | null; rules?: Array<{ id: string; updatedAt: string } | null>; once: { id: string; updatedAt: string } | null; sessions: Array<SharedCourseSnapshot | null>; }
const zero = (): LessonLedgerBalance => ({ purchased: 0, attended: 0, adjustments: 0, remaining: 0 });
const day = (v: Date) => v.toISOString().slice(0, 10);
const localDay = (v: Date) => new Date(v.getTime() + 28_800_000).toISOString().slice(0, 10);
const localTime = (v: Date) => new Date(v.getTime() + 28_800_000).toISOString().slice(11, 16);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const overlaps = (a: string, b: string, c: string, d: string) => a < d && b > c;
const occurs = (w: IntakeWeekly, date: string) => date >= w.startDate && (!w.endDate || date <= w.endDate) && w.weekdays.includes(new Date(`${date}T00:00:00Z`).getUTCDay() || 7);
function recurringOverlap(w: IntakeWeekly, r: { startDate: Date; endDate: Date | null; weekdays: number[]; startTime: string; endTime: string }) {
  if (!overlaps(w.start, w.end, r.startTime, r.endTime)) return false;
  const start = w.startDate > day(r.startDate) ? w.startDate : day(r.startDate);
  const end = [w.endDate, r.endDate ? day(r.endDate) : undefined].filter((s): s is string => Boolean(s)).sort()[0];
  for (let offset = 0; offset < 7; offset++) {
    const date = new Date(`${start}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + offset);
    const candidate = day(date); if (end && candidate > end) return false;
    const weekday = date.getUTCDay() || 7;
    if (w.weekdays.includes(weekday) && r.weekdays.includes(weekday)) return true;
  }
  return false;
}

export const intakeActualSessions = (request: StudentIntakeRequest, ids: Map<string, string>): SharedSession[] => request.historySessions.map(s => ({ ...s,
  attendances: s.attendances.map(a => ({ ...a, studentId: ids.get(a.studentId)! })).sort((a, b) => a.studentId.localeCompare(b.studentId)) }));

/** Read-only preview, using draft keys for students that do not exist yet. */
export async function buildStudentIntakeSnapshot(db: Db, teacherId: string, request: StudentIntakeRequest, cipher: FieldCipher | undefined, now: Date): Promise<Result<StudentIntakeSnapshot, CommonError>> {
  const ledger = createLessonLedgerService({ getClient: async () => db, cipher });
  const students: IntakeStudentSnapshot[] = [];
  const ids = new Map<string, string>();
  for (const s of request.students) {
    const existing = s.studentId ? await db.student.findFirst({ where: { teacherId, id: s.studentId } }) : null;
    if (s.studentId && (!existing || existing.name !== s.name || existing.grade !== s.grade)) return err(notFound('所选学生与老师或姓名年级不符'));
    if (!s.studentId && await db.student.count({ where: { teacherId, name: s.name, grade: s.grade } })) return invalidIntake(`${s.name}已有同名同年级档案，请明确选择，不能自动猜测或重复建档`);
    ids.set(s.key, existing?.id ?? `intake-new:${s.key}`);
    const before = existing ? await ledger.calculateBalance({ teacherId, studentId: existing.id }) : ok(zero()); if (!before.ok) return before;
    let paymentId: string | null = null;
    if (existing && s.payment) {
      const matching = await db.payment.findMany({ where: { teacherId, studentId: existing.id, paidAtTs: new Date(s.payment.paidAt), amount: s.payment.amount, lessonCount: s.payment.units } });
      if (matching.length > 1) return invalidIntake(`${s.name}存在多笔相同付款，请先明确对应记录`);
      if (matching[0]) {
        const purchase = await db.lessonLedgerEntry.findUnique({ where: { paymentId: matching[0].id } });
        if (!purchase || purchase.teacherId !== teacherId || purchase.studentId !== existing.id || purchase.entryType !== 'purchase'
          || purchase.lessonDelta !== s.payment.units || purchase.amount !== s.payment.amount) return invalidIntake('原付款与购课流水不一致');
        paymentId = matching[0].id;
      }
    }
    const purchased = s.payment && !paymentId ? s.payment.units : 0;
    students.push({ key: s.key, id: existing?.id ?? null, updatedAt: existing?.updatedAtTs.toISOString() ?? null, paymentId,
      before: before.value, after: { ...before.value, purchased: before.value.purchased + purchased, remaining: before.value.remaining + purchased },
      ...(s.unitPriceCents !== undefined ? { unitPrice: { beforeCents: existing?.unitPriceCents ?? null, afterCents: s.unitPriceCents } } : {}) });
  }
  const sessions: Array<SharedCourseSnapshot | null> = [];
  for (const session of intakeActualSessions(request, ids)) {
    const existing = await readIntakeCourse(db, teacherId, session, request, cipher); if (!existing.ok) return existing;
    if (!existing.value && await hasLessonOccurrenceConflict(db, teacherId, { start: sessionStart(session), end: sessionEnd(session) })) return invalidIntake('历史时段已有排期，请先核对原课程');
    sessions.push(existing.value);
  }
  for (const student of students) {
    const units = request.historySessions.reduce((sum, s, index) => sum + (sessions[index]?.status === 'completed' ? 0 : s.attendances.find(a => a.studentId === student.key)?.deductionUnits ?? 0), 0);
    if (!Number.isSafeInteger(student.after.remaining - units)) return invalidIntake('历史出勤后的课时余额超出可记录范围');
    student.after.attended += units; student.after.remaining -= units;
  }
  const weeklySchedules = intakeWeeklySchedules(request);
  const rules: Array<{ id: string; updatedAt: string } | null> = [];
  const ruleRows = weeklySchedules.length ? await db.recurrenceRule.findMany({ where: { teacherId, enabled: true }, include: { participants: true } }) : [];
  if (ruleRows.some(r => !Array.isArray(r.weekdays) || !r.weekdays.every(d => typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= 7))) return invalidIntake('已有每周规则数据无效，请先核对');
  const typedRules = ruleRows.map(r => ({ ...r, weekdays: r.weekdays as number[] }));
  for (const [index, w] of weeklySchedules.entries()) {
    const participants = w.participants.map(k => ids.get(k)!).sort();
    const matching = typedRules.filter(r => r.startTime === w.start && r.endTime === w.end && day(r.startDate) === w.startDate && (r.endDate ? day(r.endDate) : undefined) === w.endDate
      && r.classFormat === (w.format === '小班' ? 'small_group' : 'one_to_one') && same([...r.weekdays].sort(), [...w.weekdays].sort()) && same(r.participants.map(p => p.studentId).sort(), participants));
    if (matching.length > 1) return invalidIntake('存在多条相同周课规则，请先核对');
    if (matching[0]) {
      if (decryptFieldValue(cipher, matching[0].locationCiphertext) !== w.location || (matching[0].operationalNoteCiphertext ? decryptFieldValue(cipher, matching[0].operationalNoteCiphertext) : '') !== request.note) return invalidIntake('原周课地点或备注不同，请先核对原规则');
      rules.push({ id: matching[0].id, updatedAt: matching[0].updatedAtTs.toISOString() });
      continue;
    }
    if (new Date(`${w.startDate}T${w.start}:00+08:00`) <= now) return invalidIntake('新建每周安排必须从尚未开始的课程起生效');
    if (typedRules.some(r => recurringOverlap(w, r))) return invalidIntake('新周课与已有重复安排冲突');
    if (weeklySchedules.slice(0, index).some(other => recurringOverlap(w, { startDate: new Date(`${other.startDate}T00:00:00+08:00`),
      endDate: other.endDate ? new Date(`${other.endDate}T00:00:00+08:00`) : null, weekdays: other.weekdays, startTime: other.start, endTime: other.end }))) return invalidIntake('本次多组周课存在时间冲突');
    const direct = await db.schedule.findMany({ where: { teacherId, type: 'lesson', status: { in: ['planned', 'extra'] } } });
    if (direct.some(s => occurs(w, localDay(s.scheduledStartTs)) && overlaps(w.start, w.end, localTime(s.scheduledStartTs), localTime(s.scheduledEndTs)))) return invalidIntake('新周课与已有具体课程冲突');
    rules.push(null);
  }
  let once: StudentIntakeSnapshot['once'] = null;
  const o = request.onceSchedule;
  if (o) {
    const start = new Date(`${o.day}T${o.start}:00+08:00`); const end = new Date(`${o.day}T${o.end}:00+08:00`);
    if (start <= now) return invalidIntake('新排一次课程必须尚未开始，历史完课请放在历史课程中');
    const rows = await db.schedule.findMany({ where: { teacherId, status: { not: 'cancelled' }, scheduledStartTs: { lt: end }, scheduledEndTs: { gt: start } }, include: { participants: true } });
    if (rows.length) {
      const r = rows[0]!; const participants = o.participants.map(k => ids.get(k)!).sort();
      if (rows.length !== 1 || r.type !== 'lesson' || !['planned', 'extra'].includes(r.status) || r.recurrenceRuleId || r.scheduledStartTs.getTime() !== start.getTime() || r.scheduledEndTs.getTime() !== end.getTime()
        || r.classFormat !== (o.format === '小班' ? 'small_group' : 'one_to_one') || !same((r.participants.length ? r.participants.map(p => p.studentId) : r.studentId ? [r.studentId] : []).sort(), participants)
        || (r.locationCiphertext ? decryptFieldValue(cipher, r.locationCiphertext) : '待补充') !== o.location || (r.operationalNoteCiphertext ? decryptFieldValue(cipher, r.operationalNoteCiphertext) : '') !== request.note) return invalidIntake('一次课程与原排期的时间、成员、形式或地点备注冲突');
      once = { id: r.id, updatedAt: r.updatedAtTs.toISOString() };
    } else if (await hasLessonOccurrenceConflict(db, teacherId, { start, end })) return invalidIntake('一次课程与原排期冲突');
  }
  return ok({ students, rule: request.weeklySchedules === undefined ? rules[0] ?? null : null,
    ...(request.weeklySchedules !== undefined ? { rules } : {}), once, sessions });
}

export function studentIntakeSummary(request: StudentIntakeRequest, snapshot: StudentIntakeSnapshot): string {
  const name = (key: string) => request.students.find(s => s.key === key)!.name;
  const lines: string[] = [];
  for (const s of request.students) {
    const state = snapshot.students.find(x => x.key === s.key)!;
    const details: string[] = [];
    if (state.id) details.push('已有档案');
    if (s.payment) details.push(`${state.paymentId ? '已入账' : '缴费'} ${s.payment.amount} 元 / ${s.payment.units} 次，${localDay(new Date(s.payment.paidAt))}`);
    if (s.unitPriceCents !== undefined) details.push(`单价 ¥${(s.unitPriceCents / 100).toFixed(2).replace(/\.00$/u, '')}/节`);
    if (state.before.remaining !== state.after.remaining) details.push(`剩余 ${state.before.remaining} → ${state.after.remaining} 次`);
    lines.push(`${s.name}（${s.grade}）${details.length ? ` · ${details.join('；')}` : ''}`);
  }
  const location = (value: string) => value && value !== '待补充' ? ` · ${value}` : '';
  const weeklySchedules = intakeWeeklySchedules(request);
  weeklySchedules.forEach((w, index) => lines.push(`${(request.weeklySchedules !== undefined ? snapshot.rules?.[index] : snapshot.rule) ? '已有周课' : '周课'} · 每周${w.weekdays.map(d => '一二三四五六日'[d - 1]).join('、')} ${w.start}–${w.end} · ${w.startDate}起${w.endDate ? `至${w.endDate}` : ''} · ${w.participants.map(name).join('、')} · ${w.format}${location(w.location)}`));
  const o = request.onceSchedule;
  if (o) lines.push(`${snapshot.once ? '已有一次课' : '一次课'} · ${o.day} ${o.start}–${o.end} · ${o.participants.map(name).join('、')} · ${o.format}${location(o.location)}`);
  request.historySessions.forEach((s, index) => lines.push(`${snapshot.sessions[index]?.status === 'completed' ? '已完成' : '补录'} · ${s.day} ${s.start}–${s.end} · ${intakeHistoryFormat(request)}${location(request.location)} · ${s.attendances.map(a => `${name(a.studentId)}${a.status === 'attended' ? '出勤' : '缺勤'}扣${a.deductionUnits}次`).join('、')}`));
  if (request.note) lines.push(`备注：${request.note}`);
  return lines.join('\n\n');
}
