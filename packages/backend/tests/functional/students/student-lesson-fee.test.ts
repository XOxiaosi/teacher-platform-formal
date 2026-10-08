import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { PrismaClient, type Prisma } from '@prisma/client';
import { ok } from '@teacher-platform/contracts';
import { createStudentService } from '../../../src/features/students/student-service.js';
import { createStudentProfileEditor } from '../../../src/features/students/student-profile-editor.js';
import { readWeeklyTeachingFee } from '../../../src/features/lessons/weekly-teaching-fee.js';
import { createLessonCompletionUseCase } from '../../../src/app/use-cases/lesson-completion/lesson-completion-use-case.js';

const db = new PrismaClient();
const owner = 'a14-fee-owner';
const foreign = 'a14-fee-foreign';
const now = new Date('2026-10-08T04:00:00Z');
afterEach(async () => {
  for (const table of ['changeLog', 'lesson', 'scheduleParticipant', 'schedule', 'student'] as const) await db[table].deleteMany({ where: { teacherId: { in: [owner, foreign] } } });
});
afterAll(() => db.$disconnect());
async function student(unitPriceCents: number | null, teacherId = owner) {
  return db.student.create({ data: { teacherId, name: '合成测试生', grade: '高三', unitPriceCents } });
}
async function lesson(studentId: string, options: { teacherId?: string; date?: string; status?: string; fee?: number | null; frozen?: boolean; billingExempt?: boolean } = {}) {
  const teacherId = options.teacherId ?? owner;
  const date = new Date(options.date ?? '2026-10-06T02:00:00Z');
  const schedule = await db.schedule.create({ data: { teacherId, studentId, type: 'lesson', title: '合成课程', status: 'completed', scheduledStartTs: date, scheduledEndTs: new Date(date.getTime() + 7200000) } });
  return db.lesson.create({ data: { teacherId, studentId, scheduleId: schedule.id, dateTs: date, status: options.status ?? 'attended', billingExempt: options.billingExempt ?? false,
    ...(options.frozen ? { lessonFeeCents: options.fee ?? null, feeSnapshotAtTs: now } : {}) } });
}
describe('student per-lesson price and frozen teaching fees', () => {
  it('validates cents on create and profile edit, accepts free/unset and rejects stale edits', async () => {
    const service = createStudentService(db);
    for (const price of [-1, 1.1, 2147483648, '550', NaN, Infinity]) {
      const result = await service.createStudent({ teacherId: owner, name: '合成测试生', grade: '高三', unitPriceCents: price as number });
      expect(result.ok).toBe(false);
    }
    const initial = await student(55000);
    const editor = createStudentProfileEditor({ prisma: db, trustedClock: { now: async () => ok(new Date(initial.updatedAtTs.getTime() + 1000)) } });
    const free = await editor.updateStudentProfile({ teacherId: owner, studentId: initial.id, expectedUpdatedAt: initial.updatedAtTs, changes: { unitPriceCents: 0 } });
    expect(free.ok && free.value.after.unitPriceCents).toBe(0);
    expect((await editor.updateStudentProfile({ teacherId: owner, studentId: initial.id, expectedUpdatedAt: initial.updatedAtTs, changes: { unitPriceCents: 60000 } })).ok).toBe(false);
    expect((await editor.updateStudentProfile({ teacherId: foreign, studentId: initial.id, changes: { unitPriceCents: 60000 } })).ok).toBe(false);
    const current = await db.student.findUniqueOrThrow({ where: { id: initial.id } });
    const unsetEditor = createStudentProfileEditor({ prisma: db, trustedClock: { now: async () => ok(new Date(current.updatedAtTs.getTime() + 1000)) } });
    const unset = await unsetEditor.updateStudentProfile({ teacherId: owner, studentId: initial.id, expectedUpdatedAt: current.updatedAtTs, changes: { unitPriceCents: null } });
    expect(unset.ok && unset.value.after.unitPriceCents).toBe(null);
  });
  it('freezes a two-hour lesson once and retains its price through attendance corrections and student repricing', async () => {
    const s = await student(55000);
    const first = await lesson(s.id);
    expect(first.lessonFeeCents).toBe(55000);
    expect(first.feeSnapshotAtTs).not.toBeNull();
    await db.student.update({ where: { id: s.id }, data: { unitPriceCents: 60000 } });
    await db.lesson.update({ where: { id: first.id }, data: { status: 'absent', lessonFeeCents: 123 } });
    expect(await readWeeklyTeachingFee(db, owner, now)).toMatchObject({ amountCents: 0, attendedLessonCount: 0 });
    const restored = await db.lesson.update({ where: { id: first.id }, data: { status: 'attended', feeSnapshotAtTs: null } });
    expect(restored.lessonFeeCents).toBe(55000);
    expect(restored.feeSnapshotAtTs).toEqual(first.feeSnapshotAtTs);
    expect((await lesson(s.id, { billingExempt: true })).lessonFeeCents).toBe(60000);
    expect(await readWeeklyTeachingFee(db, owner, now)).toEqual({ amountCents: 115000, unpricedLessonCount: 0, attendedLessonCount: 2 });
  });
  it('freezes missing and absent prices; pending freezes only when finalized; old/imported missing stays missing', async () => {
    const s = await student(null);
    const unknown = await lesson(s.id);
    const pending = await lesson(s.id, { status: 'pending' });
    expect(pending.feeSnapshotAtTs).toBeNull();
    await db.student.update({ where: { id: s.id }, data: { unitPriceCents: 55000 } });
    const absent = await lesson(s.id, { status: 'absent' });
    const old = await lesson(s.id, { frozen: true });
    await db.student.update({ where: { id: s.id }, data: { unitPriceCents: 60000 } });
    expect((await db.lesson.update({ where: { id: pending.id }, data: { status: 'attended' } })).lessonFeeCents).toBe(60000);
    expect((await db.lesson.update({ where: { id: absent.id }, data: { status: 'attended' } })).lessonFeeCents).toBe(55000);
    for (const id of [unknown.id, old.id]) {
      await db.lesson.update({ where: { id }, data: { status: 'absent' } });
      expect((await db.lesson.update({ where: { id }, data: { status: 'attended' } })).lessonFeeCents).toBeNull();
    }
    expect(await readWeeklyTeachingFee(db, owner, now)).toEqual({ amountCents: 115000, unpricedLessonCount: 2, attendedLessonCount: 4 });
  });
  it('uses Shanghai Monday boundaries and teacher ownership, includes zero prices but excludes absent/pending', async () => {
    const priced = await student(55000); const free = await student(0); const other = await student(99900, foreign);
    await lesson(priced.id, { date: '2026-10-04T15:59:59.999Z' });
    await lesson(priced.id, { date: '2026-10-04T16:00:00Z' });
    await lesson(priced.id, { date: '2026-10-11T15:59:59.999Z' });
    await lesson(priced.id, { date: '2026-10-11T16:00:00Z' });
    await lesson(priced.id, { status: 'absent' }); await lesson(priced.id, { status: 'pending' });
    await lesson(free.id); await lesson(other.id, { teacherId: foreign });
    expect(await readWeeklyTeachingFee(db, owner, now)).toEqual({ amountCents: 110000, unpricedLessonCount: 0, attendedLessonCount: 3 });
  });
  it('rolls back price snapshots with their attendance transaction', async () => {
    const s = await student(55000); const pending = await lesson(s.id, { status: 'pending' });
    await expect(db.$transaction(async tx => { await tx.lesson.update({ where: { id: pending.id }, data: { status: 'attended' } }); throw new Error('rollback'); })).rejects.toThrow('rollback');
    expect(await db.lesson.findUniqueOrThrow({ where: { id: pending.id } })).toMatchObject({ status: 'pending', lessonFeeCents: null, feeSnapshotAtTs: null });
  });
  it('completes one small group with each attended student price and excludes the absent student', async () => {
    const students = await Promise.all([student(55000), student(30000), student(90000)]);
    const schedule = await db.schedule.create({ data: {
      teacherId: owner, type: 'lesson', title: '合成小班', classFormat: 'small_group', status: 'planned',
      scheduledStartTs: new Date('2026-10-06T02:00:00Z'), scheduledEndTs: new Date('2026-10-06T04:00:00Z'),
      participants: { create: students.map(s => ({ teacherId: owner, studentId: s.id })) },
    } });
    const completion = createLessonCompletionUseCase({ getClient: async () => db });
    const result = await completion.completeLesson({ teacherId: owner, scheduleId: schedule.id,
      attendance: students.map((s, index) => ({ studentId: s.id, status: index === 2 ? 'absent' : 'attended', deductionUnits: 0, expectedBalance: 0 })) });
    expect(result.ok).toBe(true);
    const rows = await db.lesson.findMany({ where: { scheduleId: schedule.id } });
    expect(rows).toHaveLength(3);
    expect(rows.find(row => row.studentId === students[0].id)).toMatchObject({ status: 'attended', lessonFeeCents: 55000 });
    expect(rows.find(row => row.studentId === students[1].id)).toMatchObject({ status: 'attended', lessonFeeCents: 30000 });
    expect(rows.find(row => row.studentId === students[2].id)).toMatchObject({ status: 'absent', lessonFeeCents: 90000 });
    expect(await readWeeklyTeachingFee(db, owner, now)).toEqual({ amountCents: 85000, unpricedLessonCount: 0, attendedLessonCount: 2 });
  });
  it('serializes concurrent price CAS and completion in both lock orders, preserving the winning snapshot', async () => {
    function signal<T>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>(done => { resolve = done; });
      return { promise, resolve };
    }
    async function assertWaitingForLock(pid: number) {
      for (let attempt = 0; attempt < 80; attempt++) {
        const rows = await db.$queryRaw<{ wait_event_type: string | null }[]>`SELECT wait_event_type FROM pg_stat_activity WHERE pid = ${pid}`;
        if (rows[0]?.wait_event_type === 'Lock') return;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error('Competing write did not reach a real PostgreSQL lock wait');
    }
    for (const first of ['price', 'completion'] as const) {
      const s = await student(55000); const pending = await lesson(s.id, { status: 'pending' });
      const locked = signal<void>(); const release = signal<void>(); const competingPid = signal<number>();
      const priceEdit = async (tx: Prisma.TransactionClient) => {
        const editor = createStudentProfileEditor({ prisma: tx, trustedClock: { now: async () => ok(new Date(s.updatedAtTs.getTime() + 1000)) } });
        const result = await editor.updateStudentProfile({ teacherId: owner, studentId: s.id, expectedUpdatedAt: s.updatedAtTs, changes: { unitPriceCents: 60000 } });
        expect(result.ok).toBe(true);
      };
      const finishLesson = (tx: Prisma.TransactionClient) => tx.lesson.update({ where: { id: pending.id }, data: { status: 'attended' } });
      const firstWrite = db.$transaction(async tx => {
        if (first === 'price') await priceEdit(tx); else await finishLesson(tx);
        locked.resolve(); await release.promise;
      }, { timeout: 10000 });
      await locked.promise;
      const competingWrite = db.$transaction(async tx => {
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        competingPid.resolve(pid);
        if (first === 'price') await finishLesson(tx); else await priceEdit(tx);
      }, { timeout: 10000 });
      try { await assertWaitingForLock(await competingPid.promise); }
      finally { release.resolve(); await Promise.all([firstWrite, competingWrite]); }
      const frozen = await db.lesson.findUniqueOrThrow({ where: { id: pending.id } });
      expect(frozen.lessonFeeCents).toBe(first === 'price' ? 60000 : 55000);
      expect(frozen.feeSnapshotAtTs).not.toBeNull();
      await db.student.update({ where: { id: s.id }, data: { unitPriceCents: 70000 } });
      expect(await db.lesson.findUniqueOrThrow({ where: { id: pending.id } })).toMatchObject({ lessonFeeCents: frozen.lessonFeeCents, feeSnapshotAtTs: frozen.feeSnapshotAtTs });
    }
  }, 15000);
});
