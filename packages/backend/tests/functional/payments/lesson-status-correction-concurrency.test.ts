import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaClient, type Prisma } from '@prisma/client';
import { createApp } from '../../../src/index.js';
import { createLessonCompletionUseCase } from '../../../src/app/use-cases/lesson-completion/index.js';
import { createLessonStatusFixUseCase } from '../../../src/app/use-cases/lesson-status-fix/index.js';
import { createLessonLedgerService } from '../../../src/features/payments/index.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { acceptInvitation } from '../../helpers/invitations.js';

const prisma = new PrismaClient();
const app = createApp(prisma, { rawPrisma: prisma });
const TEST_RUN_ID = randomUUID();
const TEACHER_EMAIL = `lesson-status-correction-concurrency-${TEST_RUN_ID}@example.test`;
const cipher = createFieldCipher(loadEncryptionKey().key);
let cookie = '';
let teacherId = '';

async function clean() {
  if (!teacherId) return;
  await prisma.changeLog.deleteMany({ where: { teacherId } });
  await prisma.scheduleCompletionSnapshot.deleteMany({ where: { teacherId } });
  await prisma.lessonLedgerEntry.deleteMany({ where: { teacherId } });
  await prisma.lessonStatusCorrectionConfirmation.deleteMany({ where: { teacherId } });
  await prisma.lessonLedgerAdjustmentConfirmation.deleteMany({ where: { teacherId } });
  await prisma.payment.deleteMany({ where: { teacherId } });
  await prisma.lesson.deleteMany({ where: { teacherId } });
  await prisma.scheduleParticipant.deleteMany({ where: { teacherId } });
  await prisma.schedule.deleteMany({ where: { teacherId } });
  await prisma.student.deleteMany({ where: { teacherId } });
}

async function createStudent() {
  return prisma.student.create({ data: { teacherId, name: '并发更正学生', grade: '高一', source: 'test' } });
}

async function createLesson(studentId: string, status: 'attended' | 'absent') {
  const date = new Date('2026-10-08T01:00:00.000Z');
  const schedule = await prisma.schedule.create({
    data: {
      teacherId,
      studentId,
      type: 'lesson',
      title: '',
      classFormat: 'one_to_one',
      scheduledStartTs: date,
      scheduledEndTs: new Date(date.getTime() + 60 * 60 * 1000),
      status: 'completed',
      participants: { create: { teacherId, studentId } },
    },
  });
  const lesson = await prisma.lesson.create({ data: { teacherId, studentId, scheduleId: schedule.id, dateTs: date, status } });
  return { lesson, schedule };
}

async function addLegacyPurchase(studentId: string, lessonCount = 1) {
  return prisma.payment.create({
    data: { teacherId, studentId, amount: lessonCount * 200, amountCents: lessonCount * 20000, lessonCount, paidAtTs: new Date('2026-10-01T00:00:00.000Z') },
  });
}

function prepare(payload: Record<string, unknown>) {
  return request(app).post('/api/v1/lesson-status-corrections').set('Cookie', cookie).send(payload);
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function withRevisionHook(
  tx: Prisma.TransactionClient,
  hook: (tx: Prisma.TransactionClient, execute: () => Promise<number>) => Promise<number>,
): Prisma.TransactionClient {
  return new Proxy(tx, {
    get(target, property) {
      if (property === '$executeRaw') {
        const executeRaw = target.$executeRaw.bind(target) as (query: TemplateStringsArray, ...values: unknown[]) => Promise<number>;
        return (query: TemplateStringsArray, ...values: unknown[]) => {
          const execute = () => executeRaw(query, ...values);
          return query.join('').includes('"ledgerRevision"') ? hook(target, execute) : execute();
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

function withTransactionRevisionHook(
  root: PrismaClient,
  hook: (tx: Prisma.TransactionClient, execute: () => Promise<number>) => Promise<number>,
): PrismaClient {
  return new Proxy(root, {
    get(target, property) {
      if (property === '$transaction') {
        const transaction = target.$transaction.bind(target) as unknown as (
          callback: (tx: Prisma.TransactionClient) => Promise<unknown>,
          options?: unknown,
        ) => Promise<unknown>;
        return (callback: (tx: Prisma.TransactionClient) => Promise<unknown>, options?: unknown) =>
          transaction((tx) => callback(withRevisionHook(tx, hook)), options);
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as PrismaClient;
}

async function waitForLockWait(pid: number, blockingPid: number) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const [activity] = await prisma.$queryRaw<Array<{ wait_event_type: string | null; blocking_pids: number[] }>>`
      SELECT "wait_event_type", pg_blocking_pids("pid") AS "blocking_pids"
      FROM pg_stat_activity WHERE "pid" = ${pid}
    `;
    if (activity?.wait_event_type === 'Lock' && activity.blocking_pids?.some((candidate) => Number(candidate) === blockingPid)) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`PostgreSQL backend ${pid} did not wait on the student ledger row`);
}

beforeAll(async () => {
  const accepted = await acceptInvitation(app, prisma, { email: TEACHER_EMAIL });
  expect(accepted.response.status).toBe(201);
  cookie = accepted.response.headers['set-cookie'][0];
  teacherId = accepted.response.body.data.teacher.id;
});

beforeEach(clean);

afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});

describe('lesson status correction and ordinary completion concurrency', () => {
  it('serializes status correction behind an in-flight ordinary completion for the same student balance', async () => {
    const enrolled = await createStudent();
    await addLegacyPurchase(enrolled.id);
    const { lesson } = await createLesson(enrolled.id, 'absent');
    const prepared = await prepare({
      lessonId: lesson.id,
      targetStatus: 'attended',
      deductionUnits: 1,
      reason: '恢复误记缺勤',
      clientRequestId: 'lesson-correction-completion-race-01',
    });
    expect(prepared.status).toBe(201);

    const date = new Date('2026-10-10T01:00:00.000Z');
    const pendingSchedule = await prisma.schedule.create({ data: {
      teacherId,
      studentId: enrolled.id,
      type: 'lesson',
      title: '',
      classFormat: 'one_to_one',
      scheduledStartTs: date,
      scheduledEndTs: new Date(date.getTime() + 60 * 60 * 1000),
      status: 'planned',
      participants: { create: { teacherId, studentId: enrolled.id } },
    } });
    const completionOwnsRevision = deferred();
    const completionPid = deferred<number>();
    const releaseCompletion = deferred();
    const correctionPid = deferred<number>();
    const completionClient = withTransactionRevisionHook(prisma, async (_tx, execute) => {
      const rowsUpdated = await execute();
      const [backend] = await _tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      if (!backend) throw new Error('Could not identify completion transaction backend');
      completionPid.resolve(backend.pid);
      completionOwnsRevision.resolve();
      await releaseCompletion.promise;
      return rowsUpdated;
    });
    const correctionClient = withTransactionRevisionHook(prisma, async (tx, execute) => {
      const [backend] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      if (!backend) throw new Error('Could not identify correction transaction backend');
      correctionPid.resolve(backend.pid);
      return execute();
    });
    const completion = createLessonCompletionUseCase({ getClient: async () => completionClient, cipher });
    const completionPromise = completion.completeLesson({ teacherId, scheduleId: pendingSchedule.id,
      attendance: [{ studentId: enrolled.id, status: 'attended', deductionUnits: 1, expectedBalance: 1 }] });
    let correctionResult: Awaited<ReturnType<ReturnType<typeof createLessonStatusFixUseCase>['confirmLessonStatusCorrection']>> | undefined;
    let completionResult: Awaited<ReturnType<typeof completion.completeLesson>> | undefined;
    try {
      await completionOwnsRevision.promise;
      const correction = createLessonStatusFixUseCase({ getClient: async () => correctionClient, cipher });
      const correctionPromise = correction.confirmLessonStatusCorrection({ teacherId, confirmationId: prepared.body.data.confirmation.id });
      await waitForLockWait(await correctionPid.promise, await completionPid.promise);
      releaseCompletion.resolve();
      [correctionResult, completionResult] = await Promise.all([correctionPromise, completionPromise]);
    } finally {
      releaseCompletion.resolve();
    }
    expect(completionResult).toMatchObject({ ok: true });
    expect(correctionResult).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
    expect(await prisma.lessonLedgerEntry.aggregate({ where: { teacherId, studentId: enrolled.id, entryType: 'attendance_deduction' }, _sum: { lessonDelta: true } }))
      .toMatchObject({ _sum: { lessonDelta: -1 } });
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId, studentId: enrolled.id, entryType: 'attendance_deduction' } })).toBe(1);
    const balance = await createLessonLedgerService({ getClient: async () => prisma, cipher }).calculateBalance({ teacherId, studentId: enrolled.id });
    expect(balance).toMatchObject({ ok: true, value: { remaining: 0 } });
    const corrections = await prisma.lessonStatusCorrectionConfirmation.findMany({ where: { lessonId: lesson.id } });
    expect(corrections).toHaveLength(1);
    expect(corrections[0]?.status).toBe('pending');
  }, 20_000);
});
