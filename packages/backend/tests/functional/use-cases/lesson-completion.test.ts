import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { err, internalError } from '@teacher-platform/contracts';
import { createLessonCompletionUseCase } from '../../../src/app/use-cases/lesson-completion/index.js';
import { createSchedulingCommandService } from '../../../src/features/scheduling-commands/index.js';
import { createLessonLedgerService } from '../../../src/features/payments/index.js';
import type { ChangelogFactory } from '../../../src/shared/changelog/index.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';

const prisma = new PrismaClient();
const cipher = createFieldCipher(loadEncryptionKey().key);
const TEACHER_ID = 'test-teacher-lesson-completion';
const AUDIT_SECRET = 'completion audit failure detail';

async function cleanup() {
  await prisma.changeLog.deleteMany({ where: { teacherId: TEACHER_ID } });
  await prisma.scheduleCompletionSnapshot.deleteMany({ where: { teacherId: TEACHER_ID } });
  await prisma.lessonLedgerEntry.deleteMany({ where: { teacherId: TEACHER_ID } });
  await prisma.lesson.deleteMany({ where: { teacherId: TEACHER_ID } });
  await prisma.payment.deleteMany({ where: { teacherId: TEACHER_ID } });
  await prisma.schedule.deleteMany({ where: { teacherId: TEACHER_ID } });
  await prisma.student.deleteMany({ where: { teacherId: TEACHER_ID } });
}

async function createFixture(studentCount: number) {
  const students = await Promise.all(Array.from({ length: studentCount }, (_, index) => prisma.student.create({
    data: { teacherId: TEACHER_ID, name: `完课学生${index + 1}`, grade: '高二' },
  })));
  const schedule = await prisma.schedule.create({
    data: {
      teacherId: TEACHER_ID,
      studentId: students[0].id,
      type: 'lesson',
      title: '数学课',
      classFormat: studentCount > 1 ? 'small_group' : 'one_to_one',
      scheduledStartTs: new Date('2032-02-03T04:00:00Z'),
      scheduledEndTs: new Date('2032-02-03T05:00:00Z'),
      status: 'planned',
      participants: { create: students.map((student) => ({ teacherId: TEACHER_ID, studentId: student.id })) },
    },
    include: { participants: true },
  });
  return { students, schedule };
}

function failingScheduleAudit(): ChangelogFactory {
  return () => ({ recordChange: async () => err(internalError(AUDIT_SECRET)) });
}

beforeEach(cleanup);
afterEach(cleanup);
afterAll(async () => { await cleanup(); await prisma.$disconnect(); });

describe('lesson completion atomicity and explicit attendance', () => {
  it('records debt with no prepaid lessons, replays once, and later purchases offset that debt', async () => {
    const { students, schedule } = await createFixture(1);
    const service = createLessonCompletionUseCase({ getClient: async () => prisma, cipher });
    const request = { teacherId: TEACHER_ID, scheduleId: schedule.id,
      attendance: [{ studentId: students[0].id, status: 'attended' as const, deductionUnits: 3, expectedBalance: 0 }] };
    const result = await service.completeLesson(request);
    expect(result).toMatchObject({ ok: true, value: { participants: [{ balanceBefore: 0, balanceAfter: -3, deductionUnits: 3 }] } });
    const ledger = createLessonLedgerService({ getClient: async () => prisma, cipher });
    expect(await ledger.calculateBalance({ teacherId: TEACHER_ID, studentId: students[0].id })).toMatchObject({ ok: true, value: { remaining: -3 } });
    await service.completeLesson(request);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: TEACHER_ID, entryType: 'attendance_deduction' } })).toBe(1);
    await prisma.payment.create({ data: { teacherId: TEACHER_ID, studentId: students[0].id, amount: 4000, amountCents: 400000, lessonCount: 4, paidAtTs: new Date('2032-02-01T00:00:00Z') } });
    expect(await ledger.calculateBalance({ teacherId: TEACHER_ID, studentId: students[0].id })).toMatchObject({ ok: true, value: { remaining: 1 } });
  });
  it('records explicit deductions, zero-deduction attended lessons and absences without duration conversion', async () => {
    const { students, schedule } = await createFixture(3);
    await prisma.payment.create({ data: { teacherId: TEACHER_ID, studentId: students[0].id, amount: 5000, amountCents: 500000, lessonCount: 5, paidAtTs: new Date('2032-02-01T00:00:00Z') } });
    await prisma.payment.create({ data: { teacherId: TEACHER_ID, studentId: students[1].id, amount: 2000, amountCents: 200000, lessonCount: 2, paidAtTs: new Date('2032-02-01T00:00:00Z') } });

    const result = await createLessonCompletionUseCase({ getClient: async () => prisma, cipher }).completeLesson({
      teacherId: TEACHER_ID,
      scheduleId: schedule.id,
      attendance: [
        { studentId: students[0].id, status: 'attended', deductionUnits: 3, expectedBalance: 5 },
        { studentId: students[1].id, status: 'attended', deductionUnits: 0, expectedBalance: 2 },
        { studentId: students[2].id, status: 'absent', deductionUnits: 0, expectedBalance: 0 },
      ],
    });

    expect(result.ok).toBe(true);
    expect(await prisma.schedule.findUniqueOrThrow({ where: { id: schedule.id } })).toMatchObject({ status: 'completed' });
    const lessons = await prisma.lesson.findMany({ where: { scheduleId: schedule.id } });
    expect(lessons).toHaveLength(3);
    expect(lessons.find((lesson) => lesson.studentId === students[0].id)).toMatchObject({ status: 'attended', billingExempt: false });
    expect(lessons.find((lesson) => lesson.studentId === students[1].id)).toMatchObject({ status: 'attended', billingExempt: true });
    expect(lessons.find((lesson) => lesson.studentId === students[2].id)).toMatchObject({ status: 'absent', billingExempt: false });
    expect(await prisma.lessonLedgerEntry.findMany({ where: { teacherId: TEACHER_ID, entryType: 'attendance_deduction' } })).toEqual([
      expect.objectContaining({ studentId: students[0].id, lessonDelta: -3 }),
    ]);
    expect(await prisma.scheduleCompletionSnapshot.findMany({ where: { teacherId: TEACHER_ID } })).toEqual([
      expect.objectContaining({ studentId: students[0].id, balanceBefore: 5, balanceAfter: 2 }),
    ]);
  });

  it('rolls back schedule, lessons, deduction, snapshot and audit if the final schedule audit fails', async () => {
    const { students, schedule } = await createFixture(1);
    await prisma.payment.create({ data: { teacherId: TEACHER_ID, studentId: students[0].id, amount: 4000, amountCents: 400000, lessonCount: 4, paidAtTs: new Date('2032-02-01T00:00:00Z') } });
    const result = await createLessonCompletionUseCase({ getClient: async () => prisma, cipher, changelogFactory: failingScheduleAudit() }).completeLesson({
      teacherId: TEACHER_ID,
      scheduleId: schedule.id,
      attendance: [{ studentId: students[0].id, status: 'attended', deductionUnits: 2, expectedBalance: 4 }],
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).not.toContain(AUDIT_SECRET);
    expect(await prisma.schedule.findUniqueOrThrow({ where: { id: schedule.id } })).toMatchObject({ status: 'planned' });
    expect(await prisma.lesson.count({ where: { scheduleId: schedule.id } })).toBe(0);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: TEACHER_ID } })).toBe(0);
    expect(await prisma.scheduleCompletionSnapshot.count({ where: { scheduleId: schedule.id } })).toBe(0);
    expect(await prisma.changeLog.count({ where: { teacherId: TEACHER_ID } })).toBe(0);
  });

  it('rolls the caller-owned scheduling transaction back when the completion use case returns a failed result', async () => {
    const { students, schedule } = await createFixture(1);
    await prisma.payment.create({ data: { teacherId: TEACHER_ID, studentId: students[0].id, amount: 4000, amountCents: 400000, lessonCount: 4, paidAtTs: new Date('2032-02-01T00:00:00Z') } });
    const scheduling = createSchedulingCommandService({
      getClient: async () => prisma,
      cipher,
      completionFactory: (options) => createLessonCompletionUseCase({ ...options, changelogFactory: failingScheduleAudit() }),
    });

    const result = await scheduling.complete(TEACHER_ID, schedule.id, {
      clientRequestId: 'lesson-completion-outer-rollback-01',
      expectedUpdatedAt: schedule.updatedAtTs.toISOString(),
      attendance: [{ studentId: students[0].id, status: 'attended', deductionUnits: 2, expectedBalance: 4 }],
    });

    expect(result.ok).toBe(false);
    expect(await prisma.schedule.findUniqueOrThrow({ where: { id: schedule.id } })).toMatchObject({ status: 'planned' });
    expect(await prisma.lesson.count({ where: { scheduleId: schedule.id } })).toBe(0);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: TEACHER_ID } })).toBe(0);
    expect(await prisma.scheduleCompletionSnapshot.count({ where: { scheduleId: schedule.id } })).toBe(0);
    expect(await prisma.schedulingWebMutationReceipt.count({ where: { teacherId: TEACHER_ID, clientRequestId: 'lesson-completion-outer-rollback-01' } })).toBe(0);
  });
});
