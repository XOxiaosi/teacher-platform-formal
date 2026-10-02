import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { err, validationError } from '@teacher-platform/contracts';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createSchedulingWebService } from '../../../src/features/scheduling-web/index.js';
import { createSchedulingCommandService, type ScheduleFields } from '../../../src/features/scheduling-commands/index.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';
import { cipher, signer, setupProposal } from './teaching-proposal-fixture.js';

let database: IsolatedPostgres;
let prisma: PrismaClient;
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; }, 60_000);
afterAll(async () => { await database?.cleanup(); });

const options = () => ({ getClient: async () => prisma, cipher,
  completionFactory: () => ({ completeSchedule: async () => err(validationError('No completion in this test')) }) });
const replacement = (start = '14:00', end = '15:00', day = '2090-09-24') => ({
  scheduledStart: `${day}T${start}:00+08:00`, scheduledEnd: `${day}T${end}:00+08:00`,
});

async function setup() {
  const s = await setupProposal(prisma);
  const fields: ScheduleFields = { day: '2090-09-23', start: '10:00', end: '11:00', location: '合成小班教室',
    participants: s.students.slice(0, 2).map(student => student.id), format: '小班', note: '保留课程备注' };
  const web = createSchedulingWebService(options());
  const created = await web.saveOnce(s.teacherId, { ...fields, clientRequestId: randomUUID() });
  if (!created.ok) throw new Error(created.error.message);
  return { ...s, fields, web, schedule: created.value.schedules[0] };
}

async function counts(teacherId: string, pendingActionId: string) {
  const where = { teacherId };
  return {
    schedules: await prisma.schedule.count({ where }),
    participants: await prisma.scheduleParticipant.count({ where }),
    lessons: await prisma.lesson.count({ where }),
    ledger: await prisma.lessonLedgerEntry.count({ where }),
    audits: await prisma.changeLog.count({ where }),
    commandReceipts: await prisma.schedulingWebMutationReceipt.count({ where: { ...where, clientRequestId: `agent-confirmed:${pendingActionId}` } }),
    confirmationReceipts: await prisma.conversationTurn.count({ where: { ...where, eventKey: `pending-action-result:${pendingActionId}` } }),
  };
}

describe('confirmed scheduling commands share the timetable contract', () => {
  it('reschedules a formal small group in place and replays its saved confirmation receipt', async () => {
    const s = await setup();
    expect((await s.prepare('scheduling.reschedule.prepare', { scheduleId: s.schedule.id, replacement: replacement() })).result.ok).toBe(true);
    const card = await s.card();
    expect((await prisma.schedule.findUniqueOrThrow({ where: { id: s.schedule.id } })).scheduledStartTs.toISOString()).toBe('2090-09-23T02:00:00.000Z');
    const confirmed = await s.confirm.confirm(card.input);
    expect(confirmed).toMatchObject({ ok: true, value: { result: { references: [{ type: 'Schedule', id: s.schedule.id }] } } });
    const state = await s.web.state(s.teacherId);
    expect(state).toMatchObject({ ok: true, value: { schedules: [{ id: s.schedule.id, day: '2090-09-24', start: '14:00', end: '15:00',
      participants: s.fields.participants, format: '小班', location: s.fields.location, note: s.fields.note, status: '已排期' }] } });
    const row = await prisma.schedule.findUniqueOrThrow({ where: { id: s.schedule.id } });
    expect(row).toMatchObject({ status: 'planned', classFormat: 'small_group', parentId: null });
    expect(row.updatedAtTs.toISOString()).not.toBe(s.schedule.updatedAt);
    const after = await counts(s.teacherId, card.input.pendingActionId);
    expect(after).toEqual({ schedules: 1, participants: 2, lessons: 0, ledger: 0, audits: 1, commandReceipts: 1, confirmationReceipts: 1 });
    expect(await s.confirm.confirm(card.input)).toEqual(confirmed);
    expect(await counts(s.teacherId, card.input.pendingActionId)).toEqual(after);
  });

  it('retains the original weekly occurrence association and all members after a move', async () => {
    const s = await setupProposal(prisma);
    const commands = createSchedulingCommandService(options());
    const day = '2090-09-23';
    const fields: ScheduleFields = { day, start: '10:00', end: '11:00', location: '合成教室', format: '小班',
      participants: s.students.slice(0, 2).map(student => student.id), note: '周期课备注' };
    const created = await commands.createRule(s.teacherId, { ...fields, startDate: day,
      weekdays: [new Date(`${day}T00:00:00Z`).getUTCDay() || 7], clientRequestId: randomUUID() });
    if (!created.ok) throw new Error(created.error.message);
    const rule = created.value.recurrenceRules[0];
    const materialized = await commands.saveOccurrence(s.teacherId, `${rule.id}@${day}`, { ...fields,
      clientRequestId: randomUUID(), expectedUpdatedAt: rule.updatedAt });
    if (!materialized.ok) throw new Error(materialized.error.message);
    const scheduleId = materialized.value.schedules[0].id;
    expect((await s.prepare('scheduling.reschedule.prepare', { scheduleId, replacement: replacement() })).result.ok).toBe(true);
    const card = await s.card();
    expect((await s.confirm.confirm(card.input)).ok).toBe(true);
    const state = await createSchedulingWebService(options()).state(s.teacherId);
    expect(state).toMatchObject({ ok: true, value: { schedules: [{ id: scheduleId, recurrenceRuleId: rule.id, recurrenceDay: day,
      day: '2090-09-24', participants: fields.participants, format: '小班', note: fields.note }] } });
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });

  it('rechecks a conflict introduced after preparation and rolls back the claim and receipts', async () => {
    const s = await setup();
    expect((await s.prepare('scheduling.reschedule.prepare', { scheduleId: s.schedule.id, replacement: replacement() })).result.ok).toBe(true);
    const card = await s.card();
    expect((await s.web.saveOnce(s.teacherId, { ...s.fields, day: '2090-09-24', start: '14:00', end: '15:00',
      participants: [s.students[2].id], format: '一对一', clientRequestId: randomUUID() })).ok).toBe(true);
    const before = await counts(s.teacherId, card.input.pendingActionId);
    expect(await s.confirm.confirm(card.input)).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    expect(await counts(s.teacherId, card.input.pendingActionId)).toEqual(before);
    expect(await prisma.pendingAction.findUniqueOrThrow({ where: { id: card.input.pendingActionId } })).toMatchObject({ status: 'pending' });
    const state = await s.web.state(s.teacherId);
    expect(state.ok && state.value.schedules.find(item => item.id === s.schedule.id)).toMatchObject({ day: s.fields.day, start: s.fields.start });
  });

  it.each(['scheduling.reschedule.prepare', 'scheduling.cancel.prepare'])('%s rejects a stale snapshot after a webpage edit', async name => {
    const s = await setup();
    const args = name.includes('reschedule') ? { scheduleId: s.schedule.id, replacement: replacement() } : { scheduleId: s.schedule.id };
    expect((await s.prepare(name, args)).result.ok).toBe(true);
    const card = await s.card();
    expect((await s.web.saveOccurrence(s.teacherId, s.schedule.id, { ...s.fields, note: '网页已修订备注',
      clientRequestId: randomUUID(), expectedUpdatedAt: s.schedule.updatedAt })).ok).toBe(true);
    const before = await counts(s.teacherId, card.input.pendingActionId);
    expect(await s.confirm.confirm(card.input)).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
    expect(await counts(s.teacherId, card.input.pendingActionId)).toEqual(before);
    expect(await prisma.pendingAction.findUniqueOrThrow({ where: { id: card.input.pendingActionId } })).toMatchObject({ status: 'pending' });
  });

  it('cancels a formal small group through the same command, preserves members and replays exactly', async () => {
    const s = await setup();
    expect((await s.prepare('scheduling.cancel.prepare', { scheduleId: s.schedule.id })).result.ok).toBe(true);
    const card = await s.card();
    const result = await s.confirm.confirm(card.input);
    expect(result).toMatchObject({ ok: true, value: { result: { references: [{ type: 'Schedule', id: s.schedule.id }] } } });
    expect(await s.web.state(s.teacherId)).toMatchObject({ ok: true, value: { schedules: [{ id: s.schedule.id,
      status: '已取消', format: '小班', participants: s.fields.participants }] } });
    const after = await counts(s.teacherId, card.input.pendingActionId);
    expect(after).toEqual({ schedules: 1, participants: 2, lessons: 0, ledger: 0, audits: 1, commandReceipts: 1, confirmationReceipts: 1 });
    expect(await s.confirm.confirm(card.input)).toEqual(result);
    expect(await counts(s.teacherId, card.input.pendingActionId)).toEqual(after);
  });

  it('rolls the shared schedule mutation back if saving the confirmation receipt fails', async () => {
    const s = await setup();
    expect((await s.prepare('scheduling.reschedule.prepare', { scheduleId: s.schedule.id, replacement: replacement() })).result.ok).toBe(true);
    const card = await s.card();
    const transaction = createConfirmationTransactionPort({ rawPrisma: prisma, cipher });
    const confirm = createConfirmPendingActionUseCase({ actionTokenSigner: signer, transaction: {
      run: work => transaction.run(context => work({ ...context, wechatReceipts: { ...context.wechatReceipts,
        save: async () => { throw new Error('synthetic receipt failure'); } } })),
    } });
    const before = await counts(s.teacherId, card.input.pendingActionId);
    expect((await confirm.confirm(card.input)).ok).toBe(false);
    expect(await counts(s.teacherId, card.input.pendingActionId)).toEqual(before);
    expect(await s.web.state(s.teacherId)).toMatchObject({ ok: true, value: { schedules: [{ id: s.schedule.id,
      day: s.fields.day, start: s.fields.start, participants: s.fields.participants }] } });
    expect(await prisma.pendingAction.findUniqueOrThrow({ where: { id: card.input.pendingActionId } })).toMatchObject({ status: 'pending' });
  });

  it('rejects editing a cancelled course through both channels until it is restored', async () => {
    const s = await setup();
    const cancelled = await s.web.cancel(s.teacherId, s.schedule.id, { clientRequestId: randomUUID(), expectedUpdatedAt: s.schedule.updatedAt });
    if (!cancelled.ok) throw new Error(cancelled.error.message);
    const snapshot = cancelled.value.schedules[0];
    expect((await s.prepare('scheduling.reschedule.prepare', { scheduleId: s.schedule.id, replacement: replacement() })).result.ok).toBe(true);
    const card = await s.card();
    const before = await counts(s.teacherId, card.input.pendingActionId);
    expect(await s.confirm.confirm(card.input)).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    expect(await s.web.saveOccurrence(s.teacherId, s.schedule.id, { ...s.fields, day: '2090-09-24', start: '14:00', end: '15:00',
      clientRequestId: randomUUID(), expectedUpdatedAt: snapshot.updatedAt })).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    expect(await counts(s.teacherId, card.input.pendingActionId)).toEqual(before);
    expect(await s.web.state(s.teacherId)).toMatchObject({ ok: true, value: { schedules: [snapshot] } });
    expect(await prisma.pendingAction.findUniqueOrThrow({ where: { id: card.input.pendingActionId } })).toMatchObject({ status: 'pending' });
  });
});
