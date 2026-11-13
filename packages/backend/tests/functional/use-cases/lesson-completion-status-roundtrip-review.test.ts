import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLessonCompletionUseCase } from '../../../src/app/use-cases/lesson-completion/index.js';
import { createLessonStatusFixUseCase } from '../../../src/app/use-cases/lesson-status-fix/index.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';

const prisma = new PrismaClient();
const teacherId = `review-roundtrip-${randomUUID()}`;
const cipher = createFieldCipher(loadEncryptionKey().key);

async function cleanup() {
  await prisma.changeLog.deleteMany({ where: { teacherId } });
  await prisma.scheduleCompletionSnapshot.deleteMany({ where: { teacherId } });
  await prisma.lessonLedgerEntry.deleteMany({ where: { teacherId } });
  await prisma.lessonStatusCorrectionConfirmation.deleteMany({ where: { teacherId } });
  await prisma.lesson.deleteMany({ where: { teacherId } });
  await prisma.schedule.deleteMany({ where: { teacherId } });
  await prisma.payment.deleteMany({ where: { teacherId } });
  await prisma.student.deleteMany({ where: { teacherId } });
}

beforeEach(cleanup);
afterEach(cleanup);
afterAll(async () => { await cleanup(); await prisma.$disconnect(); });

describe('review reproducer: explicit deduction survives attendance correction round-trip', () => {
  it('preserves a teacher-confirmed 3-unit deduction after attended → absent → attended', async () => {
    const student = await prisma.student.create({ data: { teacherId, name: '合成复核学生', grade: '高二' } });
    const schedule = await prisma.schedule.create({ data: {
      teacherId, studentId: student.id, type: 'lesson', title: '合成复核课程', classFormat: 'one_to_one',
      scheduledStartTs: new Date('2032-02-03T04:00:00Z'), scheduledEndTs: new Date('2032-02-03T05:00:00Z'), status: 'planned',
      participants: { create: [{ teacherId, studentId: student.id }] },
    } });
    await prisma.payment.create({ data: { teacherId, studentId: student.id, amount: 10000, amountCents: 1000000, lessonCount: 10, paidAtTs: new Date('2032-02-01T00:00:00Z') } });

    const completion = await createLessonCompletionUseCase({ getClient: async () => prisma, cipher }).completeLesson({
      teacherId, scheduleId: schedule.id,
      attendance: [{ studentId: student.id, status: 'attended', deductionUnits: 3, expectedBalance: 10 }],
    });
    expect(completion.ok).toBe(true);
    if (!completion.ok) return;
    const lessonId = completion.value.participants[0].lesson.id;
    expect(completion.value.participants[0]).toMatchObject({ deductionUnits: 3, balanceBefore: 10, balanceAfter: 7 });
    expect(await prisma.scheduleCompletionSnapshot.findFirst({ where: { scheduleId: schedule.id, studentId: student.id } }))
      .toMatchObject({ balanceBefore: 10, balanceAfter: 7 });

    const fix = createLessonStatusFixUseCase({ getClient: async () => prisma, cipher });
    const absent = await fix.prepareLessonStatusCorrection({
      teacherId, lessonId, targetStatus: 'absent', reason: '合成往返核验', clientRequestId: `review-absent-${randomUUID()}`,
    });
    expect(absent.ok).toBe(true);
    if (!absent.ok) return;
    expect(absent.value.plannedLedgerEntry).toMatchObject({ entryType: 'attendance_reversal', lessonDelta: 3 });
    const confirmedAbsent = await fix.confirmLessonStatusCorrection({ teacherId, confirmationId: absent.value.confirmation.id });
    expect(confirmedAbsent.ok && confirmedAbsent.value.balance.remaining).toBe(10);
    if (!confirmedAbsent.ok) return;

    const attended = await fix.prepareLessonStatusCorrection({
      teacherId, lessonId, targetStatus: 'attended', reason: '合成往返核验', clientRequestId: `review-attended-${randomUUID()}`,
    });
    expect(attended.ok).toBe(true);
    if (!attended.ok) return;
    const confirmedAttended = await fix.confirmLessonStatusCorrection({ teacherId, confirmationId: attended.value.confirmation.id });
    expect(confirmedAttended.ok).toBe(true);
    if (!confirmedAttended.ok) return;

    expect({
      plannedDeductionAfterReturn: attended.value.plannedLedgerEntry?.lessonDelta ?? null,
      finalBalance: confirmedAttended.value.balance.remaining,
    }).toEqual({ plannedDeductionAfterReturn: -3, finalBalance: 7 });
  });
});
