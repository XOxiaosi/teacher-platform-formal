import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { createApp } from '../../../src/index.js';
import { acceptInvitation } from '../../helpers/invitations.js';

const prisma = new PrismaClient();
const app = createApp(prisma, { rawPrisma: prisma });
let cookie = ''; let teacherId = ''; let otherCookie = '';
const fields = (participants: string[], day = '2000-01-03') => ({ day, start: '09:00', end: '10:30', location: '合成教室', participants, format: '小班', note: '' });
const command = (body: Record<string, unknown>, identity = cookie) => request(app).post('/api/v1/scheduling-web/commands').set('Cookie', identity).send(body);
async function student(name: string, balance = 10) {
  const row = await prisma.student.create({ data: { teacherId, name, grade: '高一' } });
  await prisma.payment.create({ data: { teacherId, studentId: row.id, amount: 100, amountCents: 10000, lessonCount: balance, paidAtTs: new Date('1999-01-01T00:00:00Z') } });
  return row;
}
async function clean() {
  for (const model of ['schedulingWebMutationReceipt', 'scheduleCompletionSnapshot', 'scheduleRevision', 'lessonLedgerEntry', 'lesson', 'payment', 'scheduleParticipant', 'schedule', 'recurrenceRuleParticipant', 'recurrenceRule', 'student'] as const) {
    // Every fixture belongs only to this synthetic teacher.
    await (prisma[model].deleteMany as (args: { where: { teacherId: string } }) => Promise<unknown>)({ where: { teacherId } });
  }
}
beforeAll(async () => {
  const owner = await acceptInvitation(app, prisma, { email: 'a05-scheduling-owner@example.test' });
  const other = await acceptInvitation(app, prisma, { email: 'a05-scheduling-other@example.test' });
  expect(owner.response.status).toBe(201); expect(other.response.status).toBe(201);
  teacherId = owner.response.body.data.teacher.id; cookie = owner.response.headers['set-cookie'][0]; otherCookie = other.response.headers['set-cookie'][0];
});
afterEach(clean);
afterAll(() => prisma.$disconnect());

describe('historical completion and recurring membership', () => {
  it('saves historical course, per-person attendance and exact deductions atomically; replay never charges twice', async () => {
    const a = await student('合成甲'); const b = await student('合成乙'); const c = await student('合成丙');
    const body = { kind: 'save-completed-schedule', clientRequestId: 'history-complete-1', schedule: fields([a.id, b.id, c.id]), attendance: [
      { studentId: a.id, status: 'attended', deductionUnits: 1, expectedBalance: 10 },
      { studentId: b.id, status: 'attended', deductionUnits: 2, expectedBalance: 10 },
      { studentId: c.id, status: 'absent', deductionUnits: 0, expectedBalance: 10 },
    ] };
    const saved = await command(body); expect(saved.status).toBe(200);
    expect(saved.body.data.schedules).toHaveLength(1); expect(saved.body.data.schedules[0].status).toBe('已完成');
    expect(saved.body.data.completionRecords).toEqual(expect.arrayContaining([
      expect.objectContaining({ studentId: a.id, before: 10, after: 9 }),
      expect.objectContaining({ studentId: b.id, before: 10, after: 8 }),
    ]));
    expect(saved.body.data.completionRecords).toHaveLength(2);
    expect(saved.body.data.schedules[0].attendance).toEqual(expect.arrayContaining([expect.objectContaining({ studentId: c.id, status: 'absent' })]));
    expect((await request(app).get(`/api/v1/students/${c.id}/balance`).set('Cookie', cookie)).body.data.remaining).toBe(10);
    expect((await command(body)).status).toBe(200);
    expect(await prisma.schedule.count({ where: { teacherId } })).toBe(1);
    expect(await prisma.lesson.count({ where: { teacherId } })).toBe(3);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId } })).toBe(2);
    const balance = await request(app).get(`/api/v1/students/${a.id}/balance`).set('Cookie', cookie);
    expect(balance.body.data.remaining).toBe(9);
    expect((await command({ ...body, clientRequestId: 'history-duplicate-slot' })).status).toBe(400);
    expect((await command({ ...body, attendance: body.attendance.map((item) => ({ ...item, deductionUnits: 0 })) })).status).toBe(409);
    expect((await command(body, otherCookie)).status).toBe(404);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId } })).toBe(2);
  });

  it('rejects changed balances and future courses without partial rows or receipts', async () => {
    const a = await student('校验甲', 3); const b = await student('校验乙', 1);
    const body = { kind: 'save-completed-schedule', schedule: fields([a.id, b.id]), attendance: [
      { studentId: a.id, status: 'attended', deductionUnits: 1, expectedBalance: 3 },
      { studentId: b.id, status: 'attended', deductionUnits: 1, expectedBalance: 2 },
    ] };
    expect((await command({ ...body, clientRequestId: 'history-stale-balance' })).status).toBe(409);
    expect((await command({ ...body, clientRequestId: 'history-future', schedule: fields([a.id, b.id], '2099-01-01'), attendance: [body.attendance[0], { ...body.attendance[1], expectedBalance: 1 }] })).status).toBe(400);
    expect(await prisma.schedule.count({ where: { teacherId } })).toBe(0);
    expect(await prisma.lesson.count({ where: { teacherId } })).toBe(0);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId } })).toBe(0);
    expect(await prisma.scheduleCompletionSnapshot.count({ where: { teacherId } })).toBe(0);
    expect(await prisma.schedulingWebMutationReceipt.count({ where: { teacherId } })).toBe(0);
  });

  it('records the full historical deduction below zero and preserves its exact ledger and snapshot on replay', async () => {
    const a = await student('欠课校验甲', 3); const b = await student('欠课校验乙', 1);
    const body = { kind: 'save-completed-schedule', clientRequestId: 'history-negative-balance', schedule: fields([a.id, b.id]), attendance: [
      { studentId: a.id, status: 'attended', deductionUnits: 1, expectedBalance: 3 },
      { studentId: b.id, status: 'attended', deductionUnits: 2, expectedBalance: 1 },
    ] };
    const saved = await command(body); expect(saved.status).toBe(200);
    expect(saved.body.data.completionRecords).toEqual(expect.arrayContaining([
      expect.objectContaining({ studentId: a.id, before: 3, after: 2 }),
      expect.objectContaining({ studentId: b.id, before: 1, after: -1 }),
    ]));
    expect(saved.body.data.completionRecords).toHaveLength(2);
    const entries = await prisma.lessonLedgerEntry.findMany({ where: { teacherId } });
    expect(entries).toHaveLength(2);
    expect(entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ studentId: a.id, entryType: 'attendance_deduction', lessonDelta: -1 }),
      expect.objectContaining({ studentId: b.id, entryType: 'attendance_deduction', lessonDelta: -2 }),
    ]));
    const snapshots = await prisma.scheduleCompletionSnapshot.findMany({ where: { teacherId } });
    expect(snapshots).toHaveLength(2);
    expect(snapshots).toEqual(expect.arrayContaining([
      expect.objectContaining({ studentId: a.id, balanceBefore: 3, balanceAfter: 2 }),
      expect.objectContaining({ studentId: b.id, balanceBefore: 1, balanceAfter: -1 }),
    ]));
    expect((await command(body)).status).toBe(200);
    expect(await prisma.lessonLedgerEntry.findMany({ where: { teacherId } })).toEqual(entries);
    expect(await prisma.scheduleCompletionSnapshot.findMany({ where: { teacherId } })).toEqual(snapshots);
    expect(await prisma.schedule.count({ where: { teacherId } })).toBe(1);
    expect(await prisma.lesson.count({ where: { teacherId } })).toBe(2);
    expect(await prisma.schedulingWebMutationReceipt.count({ where: { teacherId } })).toBe(1);
    expect(await prisma.payment.count({ where: { teacherId } })).toBe(2);
    expect((await request(app).get(`/api/v1/students/${a.id}/balance`).set('Cookie', cookie)).body.data.remaining).toBe(2);
    expect((await request(app).get(`/api/v1/students/${b.id}/balance`).set('Cookie', cookie)).body.data.remaining).toBe(-1);
  });

  it('concurrent saves and a follow-up replay produce exactly one course, receipt and deduction below zero', async () => {
    const a = await student('并发补录甲', 0);
    const body = { kind: 'save-completed-schedule', clientRequestId: 'history-concurrent', schedule: fields([a.id]), attendance: [{ studentId: a.id, status: 'attended', deductionUnits: 1, expectedBalance: 0 }] };
    const attempts = await Promise.all([command(body), command(body)]);
    expect(attempts.map((item) => item.status)).toContain(200);
    for (const attempt of attempts) expect([200, 409]).toContain(attempt.status);
    expect((await command(body)).status).toBe(200);
    expect(await prisma.schedule.count({ where: { teacherId } })).toBe(1);
    expect(await prisma.lesson.count({ where: { teacherId } })).toBe(1);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId } })).toBe(1);
    expect(await prisma.lessonLedgerEntry.findFirstOrThrow({ where: { teacherId } })).toMatchObject({ studentId: a.id, entryType: 'attendance_deduction', lessonDelta: -1 });
    expect(await prisma.scheduleCompletionSnapshot.count({ where: { teacherId } })).toBe(1);
    expect(await prisma.scheduleCompletionSnapshot.findFirstOrThrow({ where: { teacherId } })).toMatchObject({ studentId: a.id, balanceBefore: 0, balanceAfter: -1 });
    expect(await prisma.schedulingWebMutationReceipt.count({ where: { teacherId } })).toBe(1);
    expect((await request(app).get(`/api/v1/students/${a.id}/balance`).set('Cookie', cookie)).body.data.remaining).toBe(-1);
  });

  it('rolls back completion and deduction when final state cannot be read safely', async () => {
    const a = await student('回滚甲');
    await prisma.schedule.create({ data: { teacherId, type: 'lesson', title: '', classFormat: 'invalid-format', scheduledStartTs: new Date('1998-01-01T01:00:00Z'), scheduledEndTs: new Date('1998-01-01T02:00:00Z') } });
    const saved = await command({ kind: 'save-completed-schedule', clientRequestId: 'history-readback-failure', schedule: fields([a.id]), attendance: [{ studentId: a.id, status: 'attended', deductionUnits: 1, expectedBalance: 10 }] });
    expect(saved.status).toBe(500);
    expect(await prisma.schedule.count({ where: { teacherId } })).toBe(1);
    expect(await prisma.lesson.count({ where: { teacherId } })).toBe(0);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId } })).toBe(0);
    expect(await prisma.scheduleCompletionSnapshot.count({ where: { teacherId } })).toBe(0);
    expect(await prisma.schedulingWebMutationReceipt.count({ where: { teacherId } })).toBe(0);
  });

  it('adds new members only to unstarted future occurrences, preserves historical participants and ledger, and replays safely', async () => {
    const a = await student('周期甲'); const b = await student('周期乙');
    const inputRule = { ...fields([a.id]), startDate: '2000-01-01', weekdays: [1, 2, 3, 4, 5, 6, 7] };
    const created = await command({ kind: 'save-rule', clientRequestId: 'member-create-rule', rule: inputRule });
    expect(created.status).toBe(200); const rule = created.body.data.recurrenceRules[0];
    const materialize = async (day: string, key: string) => {
      const before = { ...fields([a.id], day), format: '一对一', id: `${rule.id}@${day}`, version: rule.version };
      const response = await command({ kind: 'save-schedule', clientRequestId: key, before, schedule: before });
      expect(response.status).toBe(200); return response.body.data.schedules.find((item: { day: string }) => item.day === day);
    };
    const historical = await materialize('2000-01-03', 'member-history');
    const done = await command({ kind: 'complete', clientRequestId: 'member-history-complete', before: historical, attendance: [{ studentId: a.id, status: 'attended', deductionUnits: 1, expectedBalance: 10 }] });
    expect(done.status).toBe(200);
    const upcoming = await materialize('2099-01-02', 'member-upcoming');
    const cancelled = await materialize('2099-01-03', 'member-cancelled-create');
    expect((await command({ kind: 'cancel', clientRequestId: 'member-cancelled', before: cancelled })).status).toBe(200);
    const historicalBefore = await prisma.schedule.findUnique({ where: { id: historical.id }, include: { participants: true, lessons: true } });
    const ledgerBefore = await prisma.lessonLedgerEntry.findMany({ where: { teacherId } });
    const body = { kind: 'replace-rule', clientRequestId: 'member-add', ruleId: rule.id, from: '2099-01-01', expectedUpdatedAt: rule.version, rule: { ...inputRule, startDate: '2099-01-01', participants: [a.id, b.id] } };
    const added = await command(body); expect(added.status).toBe(200);
    expect((await command(body)).status).toBe(200);
    expect(await prisma.schedule.findUnique({ where: { id: historical.id }, include: { participants: true, lessons: true } })).toEqual(historicalBefore);
    expect(await prisma.lessonLedgerEntry.findMany({ where: { teacherId } })).toEqual(ledgerBefore);
    expect((await prisma.scheduleParticipant.findMany({ where: { scheduleId: upcoming.id } })).map((row) => row.studentId).sort()).toEqual([a.id, b.id].sort());
    expect((await prisma.schedule.findUniqueOrThrow({ where: { id: upcoming.id } })).classFormat).toBe('small_group');
    expect((await prisma.scheduleParticipant.findMany({ where: { scheduleId: cancelled.id } })).map((row) => row.studentId)).toEqual([a.id]);
    expect(await prisma.lesson.count({ where: { teacherId, studentId: b.id } })).toBe(0);
    expect((await command({ ...body, clientRequestId: 'member-stale' })).status).toBe(409);
    expect((await command({ ...body, clientRequestId: 'member-cross-teacher' }, otherCookie)).status).toBe(404);
  });

  it.each([true, false])('uses the concrete recurring lesson time when its nominal slot differs; unstarted=%s', async (unstarted) => {
    const a = await student('实际时间甲'); const b = await student('实际时间乙');
    const state = await request(app).get('/api/v1/scheduling-web/state').set('Cookie', cookie);
    const serverNow = new Date(state.body.data.refreshedAt);
    const local = (value: Date) => new Date(value.getTime() + 8 * 3600_000).toISOString();
    // Noon on an adjacent day never overlaps the rule's midnight/23:00 slots,
    // including when the test runs near midnight. Keep nominal and actual time on opposite sides of now.
    const nominalDay = local(new Date(serverNow.getTime() + (unstarted ? 0 : 1) * 86400_000)).slice(0, 10);
    const actualDay = local(new Date(serverNow.getTime() + (unstarted ? 1 : -1) * 86400_000)).slice(0, 10);
    const nominal = unstarted ? { start: '00:00', end: '00:30' } : { start: '23:00', end: '23:30' };
    const inputRule = { ...fields([a.id]), ...nominal, startDate: nominalDay, weekdays: [1, 2, 3, 4, 5, 6, 7] };
    const created = await command({ kind: 'save-rule', clientRequestId: 'member-actual-rule', rule: inputRule });
    expect(created.status).toBe(200); const rule = created.body.data.recurrenceRules[0];
    const actualStart = new Date(`${actualDay}T12:00:00+08:00`);
    const actualEnd = new Date(actualStart.getTime() + 15 * 60_000);
    expect(new Date(`${nominalDay}T${nominal.start}:00+08:00`) <= serverNow).toBe(unstarted);
    expect(actualStart > serverNow).toBe(unstarted);
    const before = { ...fields([a.id], nominalDay), ...nominal, id: `${rule.id}@${nominalDay}`, version: rule.version };
    const edited = await command({ kind: 'save-schedule', clientRequestId: 'member-actual-exception', before, schedule: { ...before, day: local(actualStart).slice(0, 10), start: local(actualStart).slice(11, 16), end: local(actualEnd).slice(11, 16), location: '独立改期地点', note: '保留例外', format: '一对一' } });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200); const exception = edited.body.data.schedules[0];
    const storedBefore = await prisma.schedule.findUniqueOrThrow({ where: { id: exception.id } });
    const changed = await command({ kind: 'replace-rule', clientRequestId: 'member-actual-add', ruleId: rule.id, from: nominalDay, expectedUpdatedAt: rule.version, rule: { ...inputRule, participants: [a.id, b.id] } });
    expect(changed.status).toBe(unstarted ? 200 : 400);
    const storedAfter = await prisma.schedule.findUniqueOrThrow({ where: { id: exception.id }, include: { participants: true } });
    expect(storedAfter.scheduledStartTs).toEqual(storedBefore.scheduledStartTs);
    expect(storedAfter.scheduledEndTs).toEqual(storedBefore.scheduledEndTs);
    expect(storedAfter.locationCiphertext).toBe(storedBefore.locationCiphertext);
    expect(storedAfter.operationalNoteCiphertext).toBe(storedBefore.operationalNoteCiphertext);
    expect(storedAfter.participants.map((item) => item.studentId).sort()).toEqual((unstarted ? [a.id, b.id] : [a.id]).sort());
    expect(storedAfter.classFormat).toBe(unstarted ? 'small_group' : 'one_to_one');
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId } })).toBe(0);
    expect(await prisma.lesson.count({ where: { teacherId } })).toBe(0);
  });

  it('adds members to an already materialized unchanged boundary slot without treating itself as a time conflict', async () => {
    const a = await student('原时段甲'); const b = await student('原时段乙');
    const inputRule = { ...fields([a.id]), startDate: '2099-01-01', weekdays: [1, 2, 3, 4, 5, 6, 7] };
    const created = await command({ kind: 'save-rule', clientRequestId: 'member-same-slot-rule', rule: inputRule });
    expect(created.status).toBe(200); const rule = created.body.data.recurrenceRules[0];
    const before = { ...fields([a.id], '2099-01-01'), id: `${rule.id}@2099-01-01`, version: rule.version };
    const saved = await command({ kind: 'save-schedule', clientRequestId: 'member-same-slot-materialize', before, schedule: before });
    expect(saved.status).toBe(200);
    const changed = await command({ kind: 'replace-rule', clientRequestId: 'member-same-slot-add', ruleId: rule.id, from: '2099-01-01', expectedUpdatedAt: rule.version, rule: { ...inputRule, participants: [a.id, b.id] } });
    expect(changed.status).toBe(200);
    expect(changed.body.data.schedules).toHaveLength(1);
    expect(changed.body.data.schedules[0]).toMatchObject({ start: '09:00', end: '10:30', participants: [a.id, b.id] });
  });

  it('rejects new members in past and elapsed same-day rule slots without changing the rule', async () => {
    const a = await student('边界甲'); const b = await student('边界乙');
    const inputRule = { ...fields([a.id]), start: '00:00', end: '00:30', startDate: '2000-01-01', weekdays: [1, 2, 3, 4, 5, 6, 7] };
    const saved = await command({ kind: 'save-rule', clientRequestId: 'member-boundary-create', rule: inputRule });
    expect(saved.status).toBe(200); const rule = saved.body.data.recurrenceRules[0];
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(saved.body.data.refreshedAt));
    for (const day of ['2000-01-03', today]) {
      const response = await command({ kind: 'replace-rule', clientRequestId: `member-boundary-${day}`, ruleId: rule.id, from: day, expectedUpdatedAt: rule.version, rule: { ...inputRule, startDate: day, participants: [a.id, b.id] } });
      expect(response.status).toBe(400); expect(response.body.error.message).toContain('尚未开始');
    }
    expect(await prisma.recurrenceRule.count({ where: { teacherId } })).toBe(1);
    expect(await prisma.recurrenceRuleParticipant.count({ where: { teacherId, studentId: b.id } })).toBe(0);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId } })).toBe(0);
  });
});
