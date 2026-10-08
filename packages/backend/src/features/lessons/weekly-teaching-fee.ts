import type { PrismaClient } from '@prisma/client';

/** Lesson dates, not write dates: historical corrections belong to their teaching week. */
export async function readWeeklyTeachingFee(prisma: PrismaClient, teacherId: string, now: Date) {
  const local = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  local.setUTCHours(0, 0, 0, 0);
  local.setUTCDate(local.getUTCDate() - (local.getUTCDay() + 6) % 7);
  const start = new Date(local.getTime() - 8 * 60 * 60 * 1000);
  const end = new Date(start.getTime() + 7 * 24 * 60 * 60 * 1000);
  const result = await prisma.lesson.aggregate({
    where: { teacherId, status: 'attended', dateTs: { gte: start, lt: end } },
    _sum: { lessonFeeCents: true },
    _count: { _all: true, lessonFeeCents: true },
  });
  return {
    amountCents: result._sum.lessonFeeCents ?? 0,
    unpricedLessonCount: result._count._all - result._count.lessonFeeCents,
    attendedLessonCount: result._count._all,
  };
}
