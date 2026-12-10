import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { createToolRegistry } from '../../../src/shared/tool-registry/index.js';
import { deferredIntentRegistry } from '../../../src/app/teaching-runtime/deferred-intent.js';
import { registerTeachingProposals } from '../../../src/app/teaching-runtime/teaching-proposals.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createScheduleService } from '../../../src/features/scheduling/index.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
let database: IsolatedPostgres;
const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: randomBytes(32) });
beforeAll(async () => { database = await createIsolatedPostgres(); });
afterAll(async () => { await database?.cleanup(); });
async function setup(message: string) {
  const prisma = database.prisma, teacherId = `subject-${randomUUID()}`;
  const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
  const conversation = await tasks.createConversation({ teacherId });
  if (!conversation.ok) throw new Error('conversation');
  const received = await tasks.receiveMessage({ teacherId, conversationId: conversation.value.id, clientRequestId: randomUUID(), message });
  if (!received.ok) throw new Error('receive');
  const claim = await tasks.claim({ teacherId, taskId: received.value.task.id });
  if (!claim.ok || !('lease' in claim.value)) throw new Error('claim');
  const options = { ...claim.value.lease, getClient: async () => prisma, cipher, signer, conversationId: conversation.value.id,
    executionId: received.value.receipt.executionId, sourceTurnId: received.value.receipt.userTurnId };
  const registry = createToolRegistry();
  registerTeachingProposals(deferredIntentRegistry(registry, options), { ...options, deferIntent: true });
  const students = await Promise.all(['小林', '小周'].map(name => prisma.student.create({ data: { teacherId, name, unitPriceCents: 10000 } })));
  return { prisma, teacherId, students, run: (name: string, args: Record<string, unknown>) => registry.execute(name, { intentResolution: 'clear', ...args }, { teacherId }) };
}
describe('正式工具按实际学生绑定本轮操作', () => {
  it('口语完课实际保存一次扣课，另一位学生不受影响', async () => {
    const s = await setup('小林今天这堂课结束了，帮我记成已完成，扣1次，小周的课别动');
    const created = await createScheduleService({ getClient: async () => s.prisma, cipher }).createSchedule({ teacherId: s.teacherId,
      clientRequestId: randomUUID(), type: 'lesson', participantIds: [s.students[0]!.id], classFormat: 'one_to_one', location: '合成教室',
      scheduledStart: new Date(Date.now() - 4 * 3600000), scheduledEnd: new Date(Date.now() - 2 * 3600000) });
    if (!created.ok) throw new Error(created.error.message);
    const args = { scheduleId: created.value.schedule.id, attendance: [{ studentId: s.students[0]!.id, status: 'attended', deductionUnits: 1 }] };
    const saved = await s.run('lessons.complete.prepare', args);
    expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true, value: { saved: true } });
    expect(await s.run('lessons.complete.prepare', args)).toMatchObject({ ok: true, value: { saved: true } });
    expect(await s.prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, studentId: s.students[0]!.id, lessonDelta: -1 } })).toBe(1);
    expect(await s.prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, studentId: s.students[1]!.id } })).toBe(0);
    expect((await s.prisma.schedule.findUniqueOrThrow({ where: { id: created.value.schedule.id } })).status).toBe('completed');
  });
  it.each(['取消小林明天的课程，小周那堂不要取消', '小林明天那堂课停一下，小周那堂别动'])('只取消被授权的课程：%s', async message => {
    const s = await setup(message);
    const start = new Date(Date.now() + 86400000), end = new Date(start.getTime() + 7200000);
    const schedules = [];
    for (const student of s.students) {
      const created = await createScheduleService({ getClient: async () => s.prisma, cipher }).createSchedule({ teacherId: s.teacherId,
        clientRequestId: randomUUID(), type: 'lesson', participantIds: [student.id], classFormat: 'one_to_one',
        scheduledStart: new Date(start.getTime() + schedules.length * 10800000),
        scheduledEnd: new Date(end.getTime() + schedules.length * 10800000), location: '合成教室' });
      if (!created.ok) throw new Error(created.error.message);
      schedules.push(created.value.schedule);
    }
    expect(await s.run('scheduling.cancel.prepare', { scheduleId: schedules[0]!.id })).toMatchObject({ ok: true, value: { saved: true } });
    expect(await s.run('scheduling.cancel.prepare', { scheduleId: schedules[0]!.id })).toMatchObject({ ok: true, value: { saved: true } });
    expect(await s.run('scheduling.cancel.prepare', { scheduleId: schedules[1]!.id })).toMatchObject({ ok: false });
    expect((await s.prisma.schedule.findUniqueOrThrow({ where: { id: schedules[0]!.id } })).status).toBe('cancelled');
    expect((await s.prisma.schedule.findUniqueOrThrow({ where: { id: schedules[1]!.id } })).status).toBe('planned');
    expect(await s.prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });
  it.each([true, false])('口语缴费只记对应学生的金额，重复请求不重复入账；显式日期=%s', async explicit => {
    const s = await setup('小林昨天转来1200元，买6次课，帮我记一笔；小周今天转来800元买4次课，先不要登记');
    const paidAt = new Date(Date.now() + 8 * 3600000 - 86400000).toISOString().slice(0, 10) + 'T00:00:00+08:00';
    const args = { studentId: s.students[0]!.id, amount: 1200, lessonCount: 6, ...(explicit ? { paidAt } : {}) };
    expect(await s.run('payments.create.prepare', args)).toMatchObject({ ok: true, value: { saved: true } });
    expect(await s.run('payments.create.prepare', args)).toMatchObject({ ok: true, value: { saved: true } });
    expect(await s.run('payments.create.prepare', { ...args, studentId: s.students[1]!.id, amount: 800, lessonCount: 4 })).toMatchObject({ ok: false });
    expect(await s.run('payments.create.prepare', { ...args, amount: 800, lessonCount: 4 })).toMatchObject({ ok: false });
    expect(await s.prisma.payment.count({ where: { teacherId: s.teacherId } })).toBe(1);
    const payment = await s.prisma.payment.findFirstOrThrow({ where: { teacherId: s.teacherId } });
    expect(payment.studentId).toBe(s.students[0]!.id); expect(payment.amount).toBe(1200); expect(payment.lessonCount).toBe(6);
    expect(payment.paidAtTs.toISOString()).toBe(new Date(paidAt).toISOString());
    expect(await s.prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'purchase', lessonDelta: 6 } })).toBe(1);
  });
  it('其他资料的否定不挡单价，本轮另一学生不能借用该单价', async () => {
    const s = await setup('修改小林每节单价为200元，其他资料不要改，小周的单价别动');
    const result = await s.run('students.updateProfile.prepare', { studentId: s.students[0]!.id, changes: { unitPriceCents: 20000 } });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, value: { saved: true } });
    expect(await s.run('students.updateProfile.prepare', { studentId: s.students[1]!.id, changes: { unitPriceCents: 20000 } })).toMatchObject({ ok: false });
    expect(await s.run('students.updateProfile.prepare', { studentId: s.students[0]!.id, changes: { unitPriceCents: 20100 } })).toMatchObject({ ok: false });
    expect(await s.run('students.updateProfile.prepare', { studentId: s.students[0]!.id, changes: { unitPriceCents: 20000, grade: '高三' } })).toMatchObject({ ok: false });
    expect((await s.prisma.student.findUniqueOrThrow({ where: { id: s.students[1]!.id } })).unitPriceCents).toBe(10000);
  });
});
