import type { Prisma, PrismaClient } from '@prisma/client';
import { err, ok, validationError } from '@teacher-platform/contracts';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';

type Db = PrismaClient | Prisma.TransactionClient;

/** Membership changes use server time; a rule's date alone cannot protect today's elapsed slots. */
export async function memberAdditionBoundary(db: Db, teacherId: string, old: { id: string; participants: { studentId: string }[]; startTime: string }, input: {
  fromDate: string; rule: { startDate: string; start: string; participants: string[] };
}) {
  const added = input.rule.participants.filter((id) => !old.participants.some((person) => person.studentId === id));
  if (!added.length) return ok({ added, now: null });
  const now = await createDatabaseTrustedClock(db).now(); if (!now.ok) return now;
  const concrete = await db.schedule.findFirst({ where: { teacherId, recurrenceRuleId: old.id, recurrenceDay: new Date(`${input.fromDate}T00:00:00.000Z`) }, select: { scheduledStartTs: true } });
  const originalStart = concrete?.scheduledStartTs ?? new Date(`${input.fromDate}T${old.startTime}:00+08:00`);
  // Same-day rule edits preserve a concrete exception's actual time. A drag to another day supplies a new time.
  const replacementStart = concrete && input.rule.startDate === input.fromDate ? concrete.scheduledStartTs : new Date(`${input.rule.startDate}T${input.rule.start}:00+08:00`);
  if (originalStart <= now.value || replacementStart <= now.value) {
    return err(validationError('新增成员只加入尚未开始的课程，请刷新并选择下一次未开始的日期', 'fromDate'));
  }
  return ok({ added, now: now.value });
}

/** Keep concrete exceptions while adding only the new members to future, unstarted lessons. */
export async function addMembersToFutureOccurrences(db: Db, teacherId: string, ruleId: string, added: string[], now: Date) {
  const pending = await db.schedule.findMany({ where: {
    teacherId, recurrenceRuleId: ruleId, status: { in: ['planned', 'extra'] }, scheduledStartTs: { gt: now },
  }, select: { id: true, classFormat: true, participants: { select: { studentId: true } } } });
  for (const row of pending) {
    await db.scheduleParticipant.createMany({ data: added.map((studentId) => ({ teacherId, scheduleId: row.id, studentId })), skipDuplicates: true });
    // Changing membership invalidates any preview that held the previous schedule version.
    const participantCount = new Set([...row.participants.map((item) => item.studentId), ...added]).size;
    await db.schedule.update({ where: { id: row.id }, data: { updatedAtTs: now, ...(row.classFormat === 'one_to_one' && participantCount > 1 ? { classFormat: 'small_group' } : {}) } });
  }
}
