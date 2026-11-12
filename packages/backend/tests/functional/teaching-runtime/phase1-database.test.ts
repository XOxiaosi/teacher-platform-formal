import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';
import { createToolRegistry } from '../../../src/shared/tool-registry/index.js';
import { deferredIntentRegistry } from '../../../src/app/teaching-runtime/deferred-intent.js';
import { registerTeachingProposals } from '../../../src/app/teaching-runtime/teaching-proposals.js';
import { restoreWrite } from '../../../src/app/teaching-runtime/reversible-write.js';
import { registerOperationTools } from '../../../src/app/teaching-runtime/operation-tools.js';
import { createAiOperations } from '../../../src/app/teaching-runtime/ai-operations.js';

let database: IsolatedPostgres, db: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: 'phase1-synthetic-signing-secret-long-enough' });
beforeAll(async () => { database = await createIsolatedPostgres(); db = database.prisma; });
afterAll(async () => { await database?.cleanup(); });
async function setup(teacherId = `phase1-${randomUUID()}`) {
  const tasks = createTeachingTaskService({ prisma: db, cipher, runtimeAvailability: 'test_only' });
  const conversation = await tasks.createConversation({ teacherId }); if (!conversation.ok) throw new Error('conversation');
  const conversationId = conversation.value.id;
  return { teacherId, async turn(message: string) {
    const received = await tasks.receiveMessage({ teacherId, conversationId, clientRequestId: randomUUID(), message }); if (!received.ok) throw new Error('receive');
    const claimed = await tasks.claim({ teacherId, taskId: received.value.task.id }); if (!claimed.ok || !('lease' in claimed.value)) throw new Error('claim');
    const registry = createToolRegistry();
    const options = { ...claimed.value.lease, getClient: async () => db, cipher, signer, conversationId,
      sourceTurnId: received.value.receipt.userTurnId, executionId: received.value.receipt.executionId };
    registerTeachingProposals(deferredIntentRegistry(registry, options), { ...options, deferIntent: true });
    registerOperationTools(registry, { ...options, requestId: received.value.receipt.userTurnId,
      writeGuard: async () => undefined, report: createAiOperations(db, {}).report });
    return async (name: string, args = {}) => {
      const result = await registry.execute(name, args, { teacherId });
      return result;
    };
  } };
}
async function undo(teacherId: string, writeId?: string) {
  return db.$transaction(tx => restoreWrite(tx, cipher, teacherId, writeId), { isolationLevel: 'Serializable' });
}
describe('phase1 real PostgreSQL writes and undo (isolated synthetic database only)', () => {
  it('creates from name alone with no confirmation card, returns a dated receipt and restores the exact prior state', async () => {
    const s = await setup(), run = await s.turn('新增学生林安');
    const saved = await run('students.create.prepare', { name: '林安' });
    expect(saved).toMatchObject({ ok: true, value: { saved: true, writeId: expect.any(String), summary: expect.stringMatching(/\d{4}-\d{2}-\d{2}.*林安.*年级/u) } });
    expect(await db.pendingAction.count({ where: { teacherId: s.teacherId, status: 'pending' } })).toBe(0);
    expect(await db.student.findFirst({ where: { teacherId: s.teacherId } })).toMatchObject({ grade: '' });
    await undo(s.teacherId);
    expect(await db.student.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await db.aiWriteReceipt.count({ where: { teacherId: s.teacherId, undoneAtTs: { not: null } } })).toBe(1);
    expect(await run('students.create.prepare', { name: '林安' })).toMatchObject({ ok: true, value: { saved: false, status: 'undone' } });
  });
  it.each(['同一个人', '新学生', '取消'])('asks about namesakes across grades and follows the teacher response: %s', async answer => {
    const s = await setup(); await db.student.create({ data: { teacherId: s.teacherId, name: '林安', grade: '高一' } });
    const ask = await s.turn('新增学生林安');
    expect(await ask('students.create.prepare', { name: '林安', grade: '' })).toMatchObject({ ok: true, value: { saved: false, status: 'needs_clarification' } });
    expect(await db.student.count({ where: { teacherId: s.teacherId } })).toBe(1);
    const reply = await s.turn(answer === '新学生' ? '是新学生' : answer);
    expect(await reply('students.create.prepare', { name: '林安' })).toMatchObject({ ok: true, value: { status: answer === '新学生' ? 'saved' : answer === '取消' ? 'cancelled' : 'existing_student' } });
    expect(await db.student.count({ where: { teacherId: s.teacherId } })).toBe(answer === '新学生' ? 2 : 1);
  });
  it('does not accept a model-only namesake decision or a foreign write ID', async () => {
    const s = await setup(); await db.student.create({ data: { teacherId: s.teacherId, name: '林安' } });
    const run = await s.turn('新增学生林安');
    expect(await run('students.create.prepare', { name: '林安', namesakeDecision: 'new' })).toMatchObject({ ok: true, value: { saved: false } });
    const other = await setup(), create = await other.turn('新增学生外师合成生');
    const saved = await create('students.create.prepare', { name: '外师合成生' }); if (!saved.ok) throw new Error('save');
    await expect(undo(s.teacherId, (saved.value as { writeId: string }).writeId)).rejects.toThrow();
  });
  it('replays concurrent and cross-message retries once and blocks undo after a dependent later edit', async () => {
    const s = await setup(), run = await s.turn('新增学生林安');
    const results = await Promise.all([run('students.create.prepare', { name: '林安' }), run('students.create.prepare', { name: '林安' })]);
    expect(results.every(r => r.ok)).toBe(true);
    const retry = await s.turn('新增学生林安');
    expect(await retry('students.create.prepare', { name: '林安' })).toMatchObject({ ok: true, value: { saved: true } });
    expect(await db.student.count({ where: { teacherId: s.teacherId } })).toBe(1);
    const student = await db.student.findFirstOrThrow({ where: { teacherId: s.teacherId } });
    await db.student.update({ where: { id: student.id }, data: { grade: '高一' } });
    await expect(undo(s.teacherId)).rejects.toThrow('后续修改');
    expect((await db.student.findUniqueOrThrow({ where: { id: student.id } })).grade).toBe('高一');
  });
  it('writes payment directly with the actual remaining balance and undoes purchase and ledger atomically', async () => {
    const s = await setup(); const student = await db.student.create({ data: { teacherId: s.teacherId, name: '林安' } });
    const run = await s.turn('林安在2020年9月1日缴费1000元购买10次课');
    expect(await run('payments.create.prepare', { intentResolution: 'clear', studentId: student.id, amount: 1000, lessonCount: 10, paidAt: '2020-09-01T00:00:00+08:00' }))
      .toMatchObject({ ok: true, value: { saved: true, summary: expect.stringContaining('林安剩余 10 课时') } });
    await undo(s.teacherId);
    expect(await db.payment.findMany({ where: { teacherId: s.teacherId } })).toMatchObject([{status:'withdrawn',amountCents:100000}]);
    const entries = await db.lessonLedgerEntry.findMany({ where: { teacherId: s.teacherId } });
    expect(entries).toHaveLength(2);
    expect(entries.find(e => e.entryType === 'purchase')?.lessonDelta).toBe(10);
    expect(entries.find(e => e.entryType === 'manual_adjustment')?.lessonDelta).toBe(-10);
    expect(entries.reduce((sum, e) => sum + e.lessonDelta, 0)).toBe(0);
    expect((await db.student.findUniqueOrThrow({ where: { id: student.id } })).ledgerRevision).toBe(student.ledgerRevision);
  });
  it('retries undo-latest without undoing the next write', async () => {
    const s = await setup(); const one = await s.turn('新增学生合成甲'); await one('students.create.prepare', { name: '合成甲' });
    const two = await s.turn('新增学生合成乙'); await two('students.create.prepare', { name: '合成乙' });
    const run = await s.turn('撤回最近一条');
    expect(await run('writes.undo')).toMatchObject({ ok: true, value: { saved: true } });
    expect(await run('writes.undo')).toMatchObject({ ok: true, value: { saved: true } });
    expect(await db.student.count({ where: { teacherId: s.teacherId } })).toBe(1);
  });
  it('does not undo another conversation when the current conversation has no writes', async () => {
    const first = await setup();
    const create = await first.turn('新增学生跨会话保留生');
    expect(await create('students.create.prepare', {name:'跨会话保留生'})).toMatchObject({ok:true,value:{saved:true}});
    const empty = await setup(first.teacherId);
    const undoLatest = await empty.turn('刚才那条撤回');
    expect(await undoLatest('writes.undo')).toMatchObject({ok:false});
    expect(await db.student.count({where:{teacherId:first.teacherId}})).toBe(1);
  });
});
