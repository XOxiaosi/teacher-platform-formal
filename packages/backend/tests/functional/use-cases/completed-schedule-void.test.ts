import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { createLessonCompletionUseCase } from '../../../src/app/use-cases/lesson-completion/index.js';
import { previewCompletedScheduleVoid, executeCompletedScheduleVoid } from '../../../src/app/confirmation/completed-schedule-void.js';
import { createLessonLedgerService } from '../../../src/features/payments/index.js';
import { createLessonService } from '../../../src/features/lessons/index.js';
import { createScheduleService } from '../../../src/features/scheduling/index.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';

const db = new PrismaClient();
const cipher = createFieldCipher(loadEncryptionKey().key);
const teacherId = 'test-completed-schedule-void';
async function cleanup() {
  await db.changeLog.deleteMany({ where: { teacherId } });
  await db.scheduleCompletionSnapshot.deleteMany({ where: { teacherId } });
  await db.lessonLedgerEntry.deleteMany({ where: { teacherId } });
  await db.lesson.deleteMany({ where: { teacherId } });
  await db.payment.deleteMany({ where: { teacherId } });
  await db.schedule.deleteMany({ where: { teacherId } });
  await db.student.deleteMany({ where: { teacherId } });
}
beforeEach(cleanup);
afterEach(cleanup);
afterAll(async () => { await cleanup(); await db.$disconnect(); });

async function fixture() {
  const students = await Promise.all([1, 2, 3].map(i => db.student.create({ data: { teacherId, name: `测试学生${i}`, grade: '高二' } })));
  const schedule = await db.schedule.create({ data: { teacherId, studentId: students[0].id, type: 'lesson', title: '测试课', classFormat: 'small_group', scheduledStartTs: new Date('2032-02-03T04:00:00Z'), scheduledEndTs: new Date('2032-02-03T06:00:00Z'), status: 'planned', participants: { create: students.map(student => ({ teacherId, studentId: student.id })) } } });
  const complete = await createLessonCompletionUseCase({ getClient: async () => db, cipher }).completeLesson({ teacherId, scheduleId: schedule.id, attendance: [
    { studentId: students[0].id, status: 'attended', deductionUnits: 3, expectedBalance: 0 },
    { studentId: students[1].id, status: 'attended', deductionUnits: 0, expectedBalance: 0 },
    { studentId: students[2].id, status: 'absent', deductionUnits: 0, expectedBalance: 0 },
  ] });
  expect(complete.ok).toBe(true);
  return { students, schedule };
}

describe('completed course deletion and credit reversal', () => {
  it('previews and reverses the actual deduction once, without recording absence', async () => {
    const { students, schedule } = await fixture();
    const preview = await previewCompletedScheduleVoid(db, teacherId, schedule.id, cipher);
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(preview.value.rows.map(row => [row.studentId, row.refund]).sort()).toEqual([[students[0].id, 3], [students[1].id, 0], [students[2].id, 0]].sort());
    expect((await db.schedule.findUniqueOrThrow({ where: { id: schedule.id } })).status).toBe('completed');
    const result = await db.$transaction(async tx => {
      const outcome = await executeCompletedScheduleVoid(tx, teacherId, preview.value, cipher);
      if (!outcome.ok) throw new Error(outcome.error.message);
      return outcome;
    }, { isolationLevel: 'Serializable' });
    expect(result.ok).toBe(true);
    expect((await db.schedule.findUniqueOrThrow({ where: { id: schedule.id } })).status).toBe('cancelled');
    expect((await db.lesson.findMany({ where: { scheduleId: schedule.id } })).every(row => row.status === 'voided')).toBe(true);
    const lesson = await db.lesson.findFirstOrThrow({ where: { scheduleId: schedule.id, studentId: students[0].id } });
    expect((await createLessonService({ getClient: async () => db, cipher }).updateLessonStatus({ lessonId: lesson.id, targetStatus: 'attended' })).ok).toBe(false);
    const schedules = createScheduleService({ getClient: async () => db, cipher });
    const listed = await schedules.listSchedules({ teacherId });
    expect(listed.ok && listed.value.items.some(item => item.id === schedule.id)).toBe(false);
    expect(await db.lessonLedgerEntry.findMany({ where: { teacherId, entryType: 'attendance_reversal' } })).toEqual([expect.objectContaining({ studentId: students[0].id, lessonDelta: 3 })]);
    const balance = await createLessonLedgerService({ getClient: async () => db, cipher }).calculateBalance({ teacherId, studentId: students[0].id });
    expect(balance).toMatchObject({ ok: true, value: { remaining: 0 } });
    expect((await previewCompletedScheduleVoid(db, teacherId, schedule.id, cipher)).ok).toBe(false);
    expect((await previewCompletedScheduleVoid(db, 'another-teacher', schedule.id, cipher)).ok).toBe(false);
  });

  it('rejects a stale balance and leaves the course and credits unchanged', async () => {
    const { students, schedule } = await fixture();
    const preview = await previewCompletedScheduleVoid(db, teacherId, schedule.id, cipher);
    if (!preview.ok) throw new Error('preview failed');
    await db.payment.create({ data: { teacherId, studentId: students[0].id, amount: 100, amountCents: 10000, lessonCount: 1, paidAtTs: new Date() } });
    await expect(db.$transaction(async tx => {
      const outcome = await executeCompletedScheduleVoid(tx, teacherId, preview.value, cipher);
      if (!outcome.ok) throw new Error('stale');
    })).rejects.toThrow('stale');
    expect((await db.schedule.findUniqueOrThrow({ where: { id: schedule.id } })).status).toBe('completed');
    expect(await db.lessonLedgerEntry.count({ where: { teacherId, entryType: 'attendance_reversal' } })).toBe(0);
  });

  it('reverses the historical implicit one-credit attendance without fabricating a ledger entry', async () => {
    const { students, schedule } = await fixture();
    await db.scheduleCompletionSnapshot.deleteMany({ where: { teacherId, studentId: students[0].id } });
    await db.lessonLedgerEntry.deleteMany({ where: { teacherId, studentId: students[0].id } });
    const ledger = createLessonLedgerService({ getClient: async () => db, cipher });
    expect(await ledger.calculateBalance({ teacherId, studentId: students[0].id })).toMatchObject({ ok: true, value: { remaining: -1 } });
    const preview = await previewCompletedScheduleVoid(db, teacherId, schedule.id, cipher);
    if (!preview.ok) throw new Error('preview failed');
    expect(preview.value.rows.find(row => row.studentId === students[0].id)?.refund).toBe(1);
    await db.$transaction(async tx => {
      const outcome = await executeCompletedScheduleVoid(tx, teacherId, preview.value, cipher);
      if (!outcome.ok) throw new Error(outcome.error.message);
    });
    expect(await ledger.calculateBalance({ teacherId, studentId: students[0].id })).toMatchObject({ ok: true, value: { remaining: 0 } });
    expect(await db.lessonLedgerEntry.count({ where: { teacherId, studentId: students[0].id } })).toBe(0);
  });

  it('refuses to infer refunds when the schedule roster differs from the historical attendance', async () => {
    const { students, schedule } = await fixture();
    await db.scheduleParticipant.deleteMany({ where: { scheduleId: schedule.id, studentId: students[1].id } });
    expect((await previewCompletedScheduleVoid(db, teacherId, schedule.id, cipher)).ok).toBe(false);
    expect((await db.schedule.findUniqueOrThrow({ where: { id: schedule.id } })).status).toBe('completed');
  });
});
