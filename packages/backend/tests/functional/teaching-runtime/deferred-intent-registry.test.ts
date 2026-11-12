import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createScheduleService } from '../../../src/features/scheduling/index.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';
import { createFieldCipher, decryptJsonFieldValue, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createToolRegistry } from '../../../src/shared/tool-registry/index.js';
import { deferredIntentRegistry } from '../../../src/app/teaching-runtime/deferred-intent.js';
import { registerTeachingProposals } from '../../../src/app/teaching-runtime/teaching-proposals.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';

let database: IsolatedPostgres;
let prisma: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: 'synthetic-intent-registry-boundaries-at-least-32' });
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });

async function setup() {
  const teacherId = `intent-boundary-${randomUUID()}`;
  const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
  const conversation = await tasks.createConversation({ teacherId });
  if (!conversation.ok) throw new Error('synthetic conversation');
  const conversationId = conversation.value.id;
  async function source(message = '请先整理意图') {
    const received = await tasks.receiveMessage({ teacherId, conversationId, clientRequestId: randomUUID(), message });
    if (!received.ok) throw new Error('synthetic receive');
    const claimed = await tasks.claim({ teacherId, taskId: received.value.task.id });
    if (!claimed.ok || !('lease' in claimed.value)) throw new Error('synthetic claim');
    const registry = createToolRegistry();
    const options = { ...claimed.value.lease, getClient: async () => prisma, conversationId, cipher, signer,
      executionId: received.value.receipt.executionId, sourceTurnId: received.value.receipt.userTurnId };
    registerTeachingProposals(deferredIntentRegistry(registry, options), { ...options, deferIntent: true });
    return {
      async run(name: string, args: unknown) { return registry.execute(name, args, { teacherId }); },
      async card(name: string, args: unknown) {
        const result = await registry.execute(name, args, { teacherId });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, value: { status: 'pending_confirmation', saved: false } });
        if (!result.ok) throw new Error('synthetic prepare');
        return (result.value as { pendingActionId: string }).pendingActionId;
      },
    };
  }
  const confirm = async (pendingActionId: string) => {
    const token = signer.sign(pendingActionId); if (!token.ok) throw new Error('synthetic token');
    const result = await createConfirmPendingActionUseCase({ actionTokenSigner: signer,
      transaction: createConfirmationTransactionPort({ rawPrisma: prisma, cipher }) }).confirm({ teacherId, pendingActionId, actionToken: token.value });
    return result;
  };
  const status = async (id: string) => (await prisma.pendingAction.findUniqueOrThrow({ where: { id } })).status;
  return { teacherId, conversationId, source, confirm, status };
}

describe('deferred intent replacements preserve exactly the confirmed operation', () => {
  it('reuses identical calls, retains independent same-tool items, and explicitly replaces only the specified card', async () => {
    const s = await setup(); const source = await s.source();
    const first = await source.card('memos.prepare', { title: '项目甲', content: '旧内容' });
    expect(await source.card('memos.prepare', { content: '旧内容', title: '项目甲', intent: '同样的意图换一种说法' })).toBe(first);
    const second = await source.card('memos.prepare', { title: '项目乙', content: '独立内容' });
    const revised = await source.card('memos.prepare', { title: '项目甲', content: '修订内容', replaceIntentId: first });
    expect(await s.status(first)).toBe('cancelled');
    expect(await s.status(second)).toBe('pending'); expect(await s.status(revised)).toBe('pending');
    const plan = decryptJsonFieldValue(cipher, (await prisma.pendingAction.findUniqueOrThrow({ where: { id: revised } })).parameters) as { args: unknown };
    expect(plan.args).toEqual({ title: '项目甲', content: '修订内容' });
    expect(await s.confirm(first)).toMatchObject({ ok: false });
    expect(await s.confirm(second)).toMatchObject({ ok: true }); expect(await s.confirm(revised)).toMatchObject({ ok: true });
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(2);
  });
  it('replaces a complete intake within one source without cancelling an independent memo', async () => {
    const s = await setup(); const source = await s.source('新增学生林安，年级高三');
    const old = await source.card('students.intake.prepare', { students: [{ key: 'one', name: '林安', grade: '高二' }] });
    const memo = await source.card('memos.prepare', { title: '独立备忘', content: '不要被建档修订撤销' });
    const current = await source.card('students.intake.prepare', { students: [{ key: 'one', name: '林安', grade: '高三' }] });
    expect(await s.status(old)).toBe('cancelled'); expect(await s.status(memo)).toBe('pending');
    expect(await s.confirm(old)).toMatchObject({ ok: false }); expect(await s.confirm(current)).toMatchObject({ ok: true });
    expect(await prisma.student.findMany({ where: { teacherId: s.teacherId }, select: { name: true, grade: true } })).toEqual([{ name: '林安', grade: '高三' }]);
  });
  it('a newer user intent cancels prior drafts and a stale worker cannot cancel or replace the new card', async () => {
    const s = await setup(); const first = await s.source('原安排');
    const old = await first.card('memos.prepare', { title: '旧安排', content: '旧内容' });
    const next = await s.source('改成新的安排');
    const current = await next.card('memos.prepare', { title: '新安排', content: '新内容' });
    expect(await s.status(old)).toBe('cancelled');
    expect(await first.run('memos.prepare', { title: '迟到旧安排', content: '不可覆盖新意图' })).toMatchObject({ ok: false });
    expect(await s.status(current)).toBe('pending');
    expect(await s.confirm(current)).toMatchObject({ ok: true });
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(1);
  });
  it('rejects foreign or nonexistent replacement IDs without cancelling or preparing anything', async () => {
    const owner = await setup(); const foreign = await setup();
    const foreignCard = await (await foreign.source()).card('memos.prepare', { title: '其他教师', content: '不可替换' });
    const source = await owner.source();
    for (const replaceIntentId of [foreignCard, 'not-a-real-intent']) {
      expect(await source.run('memos.prepare', { title: '修改', content: '无效目标', replaceIntentId })).toMatchObject({ ok: false });
    }
    expect(await foreign.status(foreignCard)).toBe('pending');
    expect(await prisma.pendingAction.count({ where: { teacherId: owner.teacherId } })).toBe(0);
  });
  it('a new confirmed intent reuses the durable saved child receipt without another business write', async () => {
    const s = await setup(); const args = { title: '只保存一次', content: '重复新意图保持幂等' };
    const first = await (await s.source()).card('memos.prepare', args);
    const saved = await s.confirm(first); expect(saved).toMatchObject({ ok: true });
    const second = await (await s.source('再次核对同一安排')).card('memos.prepare', args);
    expect(second).not.toBe(first);
    const replay = await s.confirm(second); expect(replay).toMatchObject({ ok: true });
    if (saved.ok && replay.ok) expect(replay.value.result).toEqual(saved.value.result);
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId, actionName: 'memos.create' } })).toBe(1);
    const child = await prisma.pendingAction.findFirstOrThrow({ where: { teacherId: s.teacherId, actionName: 'memos.create' } });
    expect(await s.confirm(child.id)).toMatchObject({ ok: false });
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await s.confirm(second)).toEqual(replay);
    expect(await prisma.conversationTurn.count({ where: { teacherId: s.teacherId, eventKind: 'pending_action_confirmation_result' } })).toBe(2);
  });
  it('retires only the superseded legacy action category while preserving other legacy cards', async () => {
    const s = await setup();
    const registry = createToolRegistry();
    registerTeachingProposals(registry, { getClient: async () => prisma, teacherId: s.teacherId, conversationId: s.conversationId, cipher, signer });
    const memo = await registry.execute('memos.prepare', { title: '旧备忘', content: '旧内容' }, { teacherId: s.teacherId });
    const student = await registry.execute('students.create.prepare', { name: '独立学生', grade: '高二' }, { teacherId: s.teacherId });
    expect(memo).toMatchObject({ ok: true }); expect(student).toMatchObject({ ok: true });
    if (!memo.ok || !student.ok) throw new Error('synthetic legacy');
    const oldMemo = (memo.value as { pendingActionId: string }).pendingActionId;
    const oldStudent = (student.value as { pendingActionId: string }).pendingActionId;
    const source = await s.source('重做刚才备忘');
    await source.card('memos.prepare', { title: '新备忘', content: '修订内容' });
    expect(await s.status(oldMemo)).toBe('cancelled'); expect(await s.status(oldStudent)).toBe('pending');
    expect(await s.confirm(oldMemo)).toMatchObject({ ok: false });
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });
  it('accepts the audited already-completed readback without creating a second lesson or deduction', async () => {
    const s = await setup();
    const student = await prisma.student.create({ data: { teacherId: s.teacherId, name: '合成完课学生', grade: '高二' } });
    const scheduled = await createScheduleService({ getClient: async () => prisma, cipher }).createSchedule({
      teacherId: s.teacherId, clientRequestId: randomUUID(), type: 'lesson', participantIds: [student.id], classFormat: 'small_group',
      location: '合成教室', scheduledStart: new Date('2090-09-23T02:00:00Z'), scheduledEnd: new Date('2090-09-23T04:00:00Z') });
    expect(scheduled).toMatchObject({ ok: true }); if (!scheduled.ok) throw new Error('synthetic schedule');
    const args = { scheduleId: scheduled.value.schedule.id, attendance: [{ studentId: student.id, status: 'attended', deductionUnits: 0 }] };
    const first = await (await s.source('这节课上完了，不扣课')).card('lessons.complete.prepare', args);
    expect(await s.confirm(first)).toMatchObject({ ok: true });
    const count = async () => Promise.all([prisma.lesson.count({ where: { teacherId: s.teacherId } }),
      prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId } }), prisma.pendingAction.count({ where: { teacherId: s.teacherId, actionName: 'scheduling.complete' } })]);
    const before = await count();
    const readOnly = await (await s.source('核对已完成的相同课程')).run('lessons.complete.prepare', args);
    expect(readOnly).toMatchObject({ ok: false });
    expect(await count()).toEqual(before);
    const second = await (await s.source('这节课上完了，不扣课')).card('lessons.complete.prepare', args);
    const confirmed = await s.confirm(second);
    expect(confirmed).toMatchObject({ ok: true, value: { result: { summary: expect.stringContaining('未重复写入') } } });
    expect(await count()).toEqual(before);
  });
});
