import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { createApp } from '../../../src/index.js';
import { acceptInvitation } from '../../helpers/invitations.js';
import { createLessonCompletionUseCase } from '../../../src/app/use-cases/lesson-completion/index.js';
import { createDeleteCompletedSchedule } from '../../../src/app/use-cases/delete-completed-schedule.js';
import { createChangelogService, withChangelog } from '../../../src/shared/changelog/index.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createLessonLedgerService } from '../../../src/features/payments/index.js';

const db = new PrismaClient();
const cipher = createFieldCipher(loadEncryptionKey().key);
const app = createApp(db, { rawPrisma: db });
let teacherId = ''; let cookie = ''; let otherCookie = '';
const command = (body: unknown, identity = cookie) => request(app).post('/api/v1/scheduling-web/commands').set('Cookie', identity).send(body);
async function cleanup() {
  if (!teacherId) return;
  for (const model of [db.changeLog, db.schedulingWebMutationReceipt, db.scheduleCompletionSnapshot, db.scheduleRevision, db.lessonLedgerEntry, db.lesson, db.payment, db.schedule, db.recurrenceRule, db.student]) {
    await (model.deleteMany as (args: { where: { teacherId: string } }) => Promise<unknown>)({ where: { teacherId } });
  }
}
beforeAll(async () => {
  const own = await acceptInvitation(app, db, { email: 'course-delete-owner@example.test' });
  const other = await acceptInvitation(app, db, { email: 'course-delete-other@example.test' });
  teacherId = own.response.body.data.teacher.id; cookie = own.response.headers['set-cookie'][0]; otherCookie = other.response.headers['set-cookie'][0];
});
beforeEach(cleanup);
afterAll(async () => { await cleanup(); await db.$disconnect(); });

async function fixture() {
  const students = await Promise.all([1, 2, 3].map(i => db.student.create({ data: { teacherId, name: `删除验收${i}`, grade: '高二' } })));
  const rule = await db.recurrenceRule.create({ data: { teacherId, startDate: new Date('2026-10-01'), weekdays: [6], startTime: '10:00', endTime: '12:00', locationCiphertext: '教室', classFormat: 'small_group', participants: { create: students.map(s => ({ teacherId, studentId: s.id })) } } });
  const schedule = await db.schedule.create({ data: { teacherId, type: 'lesson', title: '', classFormat: 'small_group', recurrenceRuleId: rule.id, recurrenceDay: new Date('2026-10-03'), scheduledStartTs: new Date('2026-10-03T02:00:00Z'), scheduledEndTs: new Date('2026-10-03T04:00:00Z'), participants: { create: students.map(s => ({ teacherId, studentId: s.id })) } } });
  const completed = await createLessonCompletionUseCase({ getClient: async () => db, cipher }).completeLesson({ teacherId, scheduleId: schedule.id, attendance: students.map((student, index) => ({ studentId: student.id, status: index === 2 ? 'absent' : 'attended', deductionUnits: index === 0 ? 3 : 0, expectedBalance: 0 })) });
  expect(completed.ok).toBe(true);
  const row = await db.schedule.findUniqueOrThrow({ where: { id: schedule.id } });
  const input = { scheduleId: row.id, expectedUpdatedAt: row.updatedAtTs.toISOString(), clientRequestId: 'course-delete-request-001' };
  return { students, rule, row, input, body: { kind: 'delete-completed', before: { id: row.id, version: input.expectedUpdatedAt }, clientRequestId: input.clientRequestId } };
}

describe('course detail deletion', () => {
  it('deletes directly with actual per-student refunds, keeps the recurrence exception, and replays the original receipt', async () => {
    const { students, row, body } = await fixture();
    const result = await command(body);
    expect(result.status).toBe(200);
    expect(result.body.data.summary).toContain('删除验收1已退回 3 次，剩余 0 次');
    expect(result.body.data.summary).toContain('删除验收2已退回 0 次');
    expect(result.body.data.summary).toContain('删除验收3已退回 0 次');
    expect(await db.lesson.findMany({ where: { scheduleId: row.id } })).toEqual(expect.arrayContaining(students.map(s => expect.objectContaining({ studentId: s.id, status: 'voided' }))));
    const state = await request(app).get('/api/v1/scheduling-web/state').set('Cookie', cookie);
    expect(state.body.data.schedules.find((s: { id: string }) => s.id === row.id)).toMatchObject({ voided: true, recurrenceRuleId: row.recurrenceRuleId, recurrenceDay: '2026-10-03' });
    expect(state.body.data.completionRecords).toEqual([]);
    await db.payment.create({ data: { teacherId, studentId: students[0].id, amount: 100, amountCents: 10000, lessonCount: 1, paidAtTs: new Date() } });
    const replay = await command(body);
    expect(replay.status).toBe(200); expect(replay.body.data).toEqual(result.body.data);
    expect(await db.lessonLedgerEntry.count({ where: { teacherId, entryType: 'attendance_reversal' } })).toBe(1);
    const ledger = createLessonLedgerService({ getClient: async () => db, cipher });
    expect(await ledger.calculateBalance({ teacherId, studentId: students[0].id })).toMatchObject({ ok: true, value: { remaining: 1 } });
    expect((await command({ ...body, clientRequestId: 'second-delete-request' })).status).toBe(400);
  });

  it('rejects stale versions, missing versions, request reuse for different content and cross-account commands', async () => {
    const { body, row } = await fixture();
    expect((await command(body, otherCookie)).status).toBe(404);
    expect((await command({ ...body, before: { id: row.id } })).status).toBe(400);
    expect((await command({ ...body, before: { id: row.id, version: '2000-01-01T00:00:00.000Z' } })).status).toBe(409);
    expect((await db.schedule.findUniqueOrThrow({ where: { id: row.id } })).status).toBe('completed');
    expect((await command(body)).status).toBe(200);
    expect((await command({ ...body, before: { ...body.before, id: 'another-course' } })).status).toBe(409);
  });

  it('does not refund twice under concurrent retries', async () => {
    const { input } = await fixture();
    const remove = createDeleteCompletedSchedule({ getClient: async () => db, cipher });
    const results = await Promise.all([remove(teacherId, input), remove(teacherId, input)]);
    expect(results[0]).toEqual(results[1]); expect(results[0].ok).toBe(true);
    expect(await db.lessonLedgerEntry.count({ where: { teacherId, entryType: 'attendance_reversal' } })).toBe(1);
  });

  it('rolls back attendance, refunds and explicit audits when the receipt fails, without outer automatic audit leakage', async () => {
    const { input, row } = await fixture();
    const count = await db.changeLog.count({ where: { teacherId } });
    const outside = createChangelogService(db, cipher); const automatic = vi.spyOn(outside, 'recordChange');
    const failing = withChangelog(db, outside).$extends({ query: { schedulingWebMutationReceipt: { async create() { throw new Error('receipt storage unavailable'); } } } }) as unknown as PrismaClient;
    const result = await createDeleteCompletedSchedule({ getClient: async () => failing, cipher })(teacherId, input);
    expect(result.ok).toBe(false); expect(automatic).not.toHaveBeenCalled();
    expect((await db.schedule.findUniqueOrThrow({ where: { id: row.id } })).status).toBe('completed');
    expect(await db.lesson.count({ where: { teacherId, status: 'voided' } })).toBe(0);
    expect(await db.lessonLedgerEntry.count({ where: { teacherId, entryType: 'attendance_reversal' } })).toBe(0);
    expect(await db.changeLog.count({ where: { teacherId } })).toBe(count);
    automatic.mockRestore();
  });

  it('ends virtual and materialized future slots by their recurrence day, preserving completed history', async () => {
    const { rule, row } = await fixture();
    const materialize = (recurrenceDay: string, actualDay: string) => db.schedule.create({ data: { teacherId, type: 'lesson', title: '', classFormat: 'small_group', status: 'planned', recurrenceRuleId: rule.id, recurrenceDay: new Date(recurrenceDay), scheduledStartTs: new Date(`${actualDay}T02:00:00Z`), scheduledEndTs: new Date(`${actualDay}T04:00:00Z`) } });
    const after = await materialize('2026-10-17', '2026-10-01');
    const before = await materialize('2026-10-10', '2026-10-25');
    const stale = await command({ kind: 'end-rule', ruleId: rule.id, from: '2026-10-17', expectedUpdatedAt: '2000-01-01T00:00:00.000Z', clientRequestId: 'end-future-stale-001' });
    expect(stale.status).toBe(409);
    expect((await db.schedule.findUniqueOrThrow({ where: { id: after.id } })).status).toBe('planned');
    const result = await command({ kind: 'end-rule', ruleId: rule.id, from: '2026-10-17', expectedUpdatedAt: rule.updatedAtTs.toISOString(), clientRequestId: 'end-future-course-001' });
    expect(result.status).toBe(200);
    expect((await db.schedule.findUniqueOrThrow({ where: { id: after.id } })).status).toBe('cancelled');
    expect((await db.schedule.findUniqueOrThrow({ where: { id: before.id } })).status).toBe('planned');
    expect((await db.schedule.findUniqueOrThrow({ where: { id: row.id } })).status).toBe('completed');
    expect(await db.lessonLedgerEntry.count({ where: { teacherId, entryType: 'attendance_reversal' } })).toBe(0);
    expect((await db.recurrenceRule.findUniqueOrThrow({ where: { id: rule.id } })).endDate?.toISOString().slice(0, 10)).toBe('2026-10-16');
  });
});
