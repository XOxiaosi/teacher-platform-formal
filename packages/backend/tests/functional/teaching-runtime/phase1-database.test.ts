import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { ok } from '@teacher-platform/contracts';
import type { PrismaClient } from '@prisma/client';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createFieldCipher, encryptFieldValue, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';
import { createToolRegistry } from '../../../src/shared/tool-registry/index.js';
import { deferredIntentRegistry } from '../../../src/app/teaching-runtime/deferred-intent.js';
import { registerTeachingProposals } from '../../../src/app/teaching-runtime/teaching-proposals.js';
import { restoreWrite } from '../../../src/app/teaching-runtime/reversible-write.js';
import { registerOperationTools } from '../../../src/app/teaching-runtime/operation-tools.js';
import { createAiOperations } from '../../../src/app/teaching-runtime/ai-operations.js';
import { createPaymentService } from '../../../src/features/payments/index.js';
import { createStudentService } from '../../../src/features/students/index.js';
import { workspaceReceiptRegistry } from '../../../src/app/teaching-runtime/workspace-receipts.js';
import { registerLessonLedgerTools } from '../../../src/app/teaching-runtime/lesson-ledger-tools.js';
import { registerDebtTool } from '../../../src/app/teaching-runtime/debt-tool.js';
import { createTeachingTaskRuntimeRunner } from '../../../src/app/teaching-runtime/task-runtime-runner.js';
import type { TeachingRuntimeDriver } from '../../../src/app/teaching-runtime/runtime-driver.js';

let database: IsolatedPostgres, db: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: 'phase1-synthetic-signing-secret-long-enough' });
beforeAll(async () => { database = await createIsolatedPostgres(); db = database.prisma; });
afterAll(async () => { await database?.cleanup(); });
async function setup(teacherId = `phase1-${randomUUID()}`) {
  const tasks = createTeachingTaskService({ prisma: db, cipher, runtimeAvailability: 'test_only' });
  const conversation = await tasks.createConversation({ teacherId }); if (!conversation.ok) throw new Error('conversation');
  const conversationId = conversation.value.id;
  return { teacherId, conversationId, async turn(message: string) {
    const received = await tasks.receiveMessage({ teacherId, conversationId, clientRequestId: randomUUID(), message }); if (!received.ok) throw new Error('receive');
    const claimed = await tasks.claim({ teacherId, taskId: received.value.task.id }); if (!claimed.ok || !('lease' in claimed.value)) throw new Error('claim');
    const registry = createToolRegistry();
    const options = { ...claimed.value.lease, getClient: async () => db, cipher, signer, conversationId,
      sourceTurnId: received.value.receipt.userTurnId, executionId: received.value.receipt.executionId };
    registerTeachingProposals(deferredIntentRegistry(registry, options), { ...options, deferIntent: true });
    const requestScope = `${options.executionId}:${options.sourceTurnId}`;
    const nested = (client: PrismaClient) => {
      const tools = createToolRegistry();
      registerLessonLedgerTools(tools, async () => client, cipher, requestScope);
      registerDebtTool(tools, async () => client, cipher);
      return tools;
    };
    const workspace = workspaceReceiptRegistry(registry, { ...options, requestScope, writeGuard: async () => undefined, nested });
    registerLessonLedgerTools(workspace, async () => db, cipher, requestScope);
    registerDebtTool(workspace, async () => db, cipher);
    registerOperationTools(registry, { ...options, requestId: received.value.receipt.userTurnId,
      writeGuard: async () => undefined, report: createAiOperations(db, {}).report });
    return async (name: string, args = {}) => {
      const result = await registry.execute(name, args, { teacherId });
      // Production's runtime persists workspace results as step receipts; mirror that boundary.
      if (name === 'lessons.adjustBalance' && result.ok) {
        const stepKey=`fixture:${randomUUID()}`;
        const lease={...claimed.value.lease,executionId:options.executionId,stepKey};
        expect(await tasks.prepareStep({...lease,inputFingerprint:stepKey,kind:'query',sourceRefs:[]})).toMatchObject({ok:true});
        expect(await tasks.completeStep({...lease,result:result.value,sourceRefs:[]})).toMatchObject({ok:true});
      }
      return result;
    };
  } };
}
async function undo(teacherId: string, writeId?: string) {
  return db.$transaction(tx => restoreWrite(tx, cipher, teacherId, writeId), { isolationLevel: 'Serializable' });
}
describe('phase1 real PostgreSQL writes and undo (isolated synthetic database only)', () => {
  it('replays the committed workspace result after a missing step receipt without repeating the write', async () => {
    const teacherId = `receipt-${randomUUID()}`;
    const base = createToolRegistry();
    let calls = 0;
    const nested = (client: PrismaClient) => {
      const registry = createToolRegistry();
      registry.register({ name: 'content.save', description: 'fixture', sideEffect: 'create', parameters: { type: 'object', properties: {} } }, async () => {
        calls++;
        const row = await client.student.create({ data: { teacherId, name: '合成学生' } });
        return ok({ id: row.id, kind: 'learning_report', version: 1, payload: { title: '合成报告' } });
      });
      registry.register({ name: 'feedback.saveDraft', description: 'fixture', sideEffect: 'create', parameters: { type: 'object', properties: {} } }, async () => ok({ saved: false, taskId: 'unsaved-task' }));
      return registry;
    };
    const wrapped = workspaceReceiptRegistry(base, { getClient: async () => db, cipher, writeGuard: async () => undefined, nested });
    for (const name of ['content.save', 'feedback.saveDraft']) wrapped.register({ name, description: 'fixture', sideEffect: 'create', parameters: { type: 'object', properties: {} } }, async () => ok({}));
    const first = await base.execute('content.save', {}, { teacherId });
    const replay = await base.execute('content.save', {}, { teacherId });
    expect(first.ok && replay.ok && replay.value).toMatchObject({ ...(first.ok ? first.value : {}), saved: true });
    expect(calls).toBe(1);
    expect(await db.student.count({ where: { teacherId } })).toBe(1);
    expect(await base.execute('feedback.saveDraft', {}, { teacherId })).toMatchObject({ ok: true, value: { saved: false, taskId: 'unsaved-task' } });
    expect(await base.execute('feedback.saveDraft', {}, { teacherId })).toMatchObject({ ok: true, value: { saved: false, taskId: 'unsaved-task' } });
    if (!first.ok) throw new Error('write failed');
    await undo(teacherId, (first.value as { writeId: string }).writeId);
    expect(await db.student.count({ where: { teacherId } })).toBe(0);
  });
  it('records only an explicitly requested debt for the exact amount without adding a payment or changing lesson units', async () => {
    const s = await setup();
    const student = await db.student.create({ data: { teacherId: s.teacherId, name: '张三' } });
    const args = { studentId: student.id, amountCents: 8000 };
    const preview = await s.turn('只核对张三已有的80元欠费记录。');
    expect(await preview('payments.recordDebt', args)).toMatchObject({ ok: false, error: { field: 'authorization' } });
    const execute = await s.turn('给张三只登记一笔80元欠费。');
    expect(await execute('payments.recordDebt', { ...args, amountCents: 80000 })).toMatchObject({ ok: false, error: { field: 'authorization' } });
    expect(await execute('payments.recordDebt', args)).toMatchObject({ ok: true, value: { saved: true } });
    expect(await execute('payments.recordDebt', args)).toMatchObject({ ok: true, value: { saved: true } });
    expect(await db.lessonLedgerEntry.findMany({ where: { teacherId: s.teacherId }, select: {
      entryType: true, amountCents: true, lessonDelta: true, paymentId: true,
    } })).toEqual([{ entryType: 'debt', amountCents: 8000, lessonDelta: 0, paymentId: null }]);
    expect(await db.payment.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });

  it('corrects an attended lesson to absent and reverses the ledger despite a redundant model deduction field', async () => {
    const s = await setup();
    const student = await db.student.create({ data: { teacherId: s.teacherId, name: '张三', grade: '高一' } });
    const [{ now }] = await db.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
    const schedule = await db.schedule.create({ data: { teacherId: s.teacherId, studentId: student.id,
      type: 'lesson', title: '缺勤更正验收课', classFormat: 'one_to_one', status: 'planned', scheduledStartTs: new Date(now.getTime() - 2000),
      scheduledEndTs: new Date(now.getTime() - 1000), participants: { create: [{ teacherId: s.teacherId, studentId: student.id }] } } });
    const seedAttendance = await s.turn('张三来了一节课，帮我扣一下课时');
    expect(await seedAttendance('lessons.adjustBalance', { studentId: student.id, entryType: 'manual_adjustment', lessonDelta: -1 }))
      .toMatchObject({ ok: true });
    const lesson = await db.lesson.findFirstOrThrow({ where: { teacherId: s.teacherId, scheduleId: schedule.id, status: 'attended' } });
    const tasks = createTeachingTaskService({ prisma: db, cipher, runtimeAvailability: 'test_only' });
    const submitted = await tasks.receiveMessage({ teacherId: s.teacherId, conversationId: s.conversationId, clientRequestId: randomUUID(),
      message: '把张三刚才已上课的出勤更正为缺勤，退回原扣的1课时。' });
    if (!submitted.ok) throw new Error(submitted.error.message);
    const driver: TeachingRuntimeDriver = { availability: 'test', runtimeVersion: 'dsh-v1', async run(input) {
      expect(await input.tools.execute('lessons.correctAttendance', { lessonId: lesson.id, targetStatus: 'absent',
        deductionUnits: 1, reason: '老师更正为缺勤' })).toMatchObject({ ok: true, value: { saved: true } });
      return ok({ reply: '已更正。', sessionRef: `synthetic:${input.taskId}`, status: 'succeeded', checkpoint: null,
        cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 1, synthetic: true } });
    } };
    expect(await createTeachingTaskRuntimeRunner({ prisma: db, cipher, tasks, driver }).run({ teacherId: s.teacherId, taskId: submitted.value.task.id }))
      .toMatchObject({ ok: true, value: { status: 'succeeded' } });
    expect(await db.lesson.findUnique({ where: { id: lesson.id }, select: { status: true } })).toEqual({ status: 'absent' });
    expect(await db.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, lessonId: lesson.id,
      entryType: 'attendance_reversal', lessonDelta: 1 } })).toBe(1);
  });

  it('uses the unique finished one-to-one course instead of a manual adjustment for an attended lesson', async () => {
    const s = await setup();
    const student = await db.student.create({ data: { teacherId: s.teacherId, name: '张三', grade: '高一', unitPriceCents: 20000 } });
    const [{ now }] = await db.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
    const schedule = await db.schedule.create({ data: { teacherId: s.teacherId, studentId: student.id, type: 'lesson',
      title: '假数据一对一', classFormat: 'one_to_one', status: 'planned', scheduledStartTs: new Date(now.getTime() - 2000),
      scheduledEndTs: new Date(now.getTime() - 1000), participants: { create: [{ teacherId: s.teacherId, studentId: student.id }] } } });
    const execute = await s.turn('张三来了一节课，帮我扣一下课时');
    const result = await execute('lessons.adjustBalance', { studentId: student.id, entryType: 'manual_adjustment', lessonDelta: -1 });
    expect(result).toMatchObject({ ok: true, value: { saved: true, summary: expect.stringContaining('已完课') } });
    expect((await db.schedule.findUniqueOrThrow({ where: { id: schedule.id } })).status).toBe('completed');
    expect(await db.lesson.count({ where: { teacherId: s.teacherId, scheduleId: schedule.id, status: 'attended' } })).toBe(1);
    expect(await db.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, studentId: student.id, entryType: 'manual_adjustment' } })).toBe(0);
  });
  it('does not choose between multiple matching completed-time courses', async () => {
    const s = await setup();
    const student = await db.student.create({ data: { teacherId: s.teacherId, name: '张三', grade: '高一' } });
    const [{ now }] = await db.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
    for (const title of ['假课一', '假课二']) await db.schedule.create({ data: { teacherId: s.teacherId, studentId: student.id,
      type: 'lesson', title, classFormat: 'one_to_one', status: 'planned', scheduledStartTs: new Date(now.getTime() - 2000),
      scheduledEndTs: new Date(now.getTime() - 1000), participants: { create: [{ teacherId: s.teacherId, studentId: student.id }] } } });
    const execute = await s.turn('张三来了一节课，帮我扣一下课时');
    expect(await execute('lessons.adjustBalance', { studentId: student.id, entryType: 'manual_adjustment', lessonDelta: -1 })).toMatchObject({ ok: false });
    expect(await db.lesson.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await db.lessonLedgerEntry.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });
  it('retains explicit manual deduction when there is no matching course', async () => {
    const s = await setup();
    const student = await db.student.create({ data: { teacherId: s.teacherId, name: '张三', grade: '高一' } });
    const execute = await s.turn('张三来了一节课，帮我扣一下课时');
    expect(await execute('lessons.adjustBalance', { studentId: student.id, entryType: 'manual_adjustment', lessonDelta: -1 })).toMatchObject({ ok: true, value: { saved: true } });
    expect(await db.lesson.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await db.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'manual_adjustment' } })).toBe(1);
  });
  it('never redirects a named attendance to another or ambiguous student', async () => {
    const s = await setup();
    await db.student.create({ data: { teacherId: s.teacherId, name: '张三', grade: '高一' } });
    const other = await db.student.create({ data: { teacherId: s.teacherId, name: '李四', grade: '高一' } });
    const execute = await s.turn('张三来了一节课，帮我扣一下课时');
    expect(await execute('lessons.adjustBalance', { studentId: other.id, entryType: 'manual_adjustment', lessonDelta: -1 })).toMatchObject({ ok: false });
    const duplicate = await db.student.create({ data: { teacherId: s.teacherId, name: '张三', grade: '高二' } });
    expect(await execute('lessons.adjustBalance', { studentId: duplicate.id, entryType: 'manual_adjustment', lessonDelta: -1 })).toMatchObject({ ok: false });
    expect(await db.lessonLedgerEntry.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });
  it('binds the attended-lesson phrase to the correct student in a multi-name message', async () => {
    const s = await setup();
    const absent = await db.student.create({ data: { teacherId: s.teacherId, name: '张三', grade: '高一' } });
    await db.student.create({ data: { teacherId: s.teacherId, name: '李四', grade: '高一' } });
    const execute = await s.turn('李四来了一节课，张三没来，帮忙扣1课时');
    expect(await execute('lessons.adjustBalance', { studentId: absent.id, entryType: 'manual_adjustment', lessonDelta: -1 })).toMatchObject({ ok: false });
    expect(await db.lessonLedgerEntry.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });
  it('does not mark an explicitly absent student as attended when a manual deduction is requested', async () => {
    const s = await setup();
    const student = await db.student.create({ data: { teacherId: s.teacherId, name: '张三', grade: '高一' } });
    const [{ now }] = await db.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
    const schedule = await db.schedule.create({ data: { teacherId: s.teacherId, studentId: student.id, type: 'lesson',
      title: '假数据一对一', classFormat: 'one_to_one', status: 'planned', scheduledStartTs: new Date(now.getTime() - 2000),
      scheduledEndTs: new Date(now.getTime() - 1000), participants: { create: [{ teacherId: s.teacherId, studentId: student.id }] } } });
    const execute = await s.turn('张三没来一节课，帮我扣一下课时');
    await execute('lessons.adjustBalance', { studentId: student.id, entryType: 'manual_adjustment', lessonDelta: -1 });
    expect((await db.schedule.findUniqueOrThrow({ where: { id: schedule.id } })).status).toBe('planned');
    expect(await db.lesson.count({ where: { teacherId: s.teacherId, status: 'attended' } })).toBe(0);
  });
  it('finds same-named students in different grades without crossing teacher ownership',async()=>{
    const s=await setup();
    await db.student.createMany({data:[{teacherId:s.teacherId,name:'张三',grade:'高一'},{teacherId:s.teacherId,name:'张三',grade:'高二'},{teacherId:'foreign-fixture',name:'张三',grade:'高三'}]});
    const result=await createStudentService({getClient:async()=>db}).listStudents({teacherId:s.teacherId});
    expect(result).toMatchObject({ok:true});if(!result.ok)throw new Error('list');
    expect(result.value.items.filter(student=>student.name==='张三').map(student=>student.grade).sort()).toEqual(['高一','高二']);
  });
  it('schedules a weekly 19:00 course with the product default two-hour duration and a dated receipt',async()=>{
    const s=await setup(),student=await db.student.create({data:{teacherId:s.teacherId,name:'张三'}});
    const run=await s.turn('张三每周三晚7点上课');
    const result=await run('scheduling.prepare',{intentResolution:'clear',start:'19:00',participants:[student.id],recurrence:'weekly',weekdays:[3]});
    expect(result,JSON.stringify(result)).toMatchObject({ok:true,value:{saved:true,summary:expect.stringMatching(/首节 \d{4}-\d{2}-\d{2} 19:00–21:00/u)}});
    const rule=await db.recurrenceRule.findFirstOrThrow({where:{teacherId:s.teacherId}});
    expect(rule).toBeTruthy();
  });
  it('saves a single course with its date and offers repeating it without creating a recurrence',async()=>{
    const s=await setup(),student=await db.student.create({data:{teacherId:s.teacherId,name:'王五'}});
    const run=await s.turn('王五周三晚7点上课');
    const result=await run('scheduling.prepare',{intentResolution:'clear',day:'2090-09-20',start:'19:00',participants:[student.id],recurrence:'once'});
    expect(result).toMatchObject({ok:true,value:{saved:true,summary:expect.stringContaining('如需每周重复')}});
    expect(await db.recurrenceRule.count({where:{teacherId:s.teacherId}})).toBe(0);
    expect(await db.schedule.count({where:{teacherId:s.teacherId}})).toBe(1);
  });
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
  it.each(['已有张三，请问是同一个人还是另外一位新学生？','当前已有张三：就是这位同学，更新原有档案；或者另建一位新学生；或取消。'])('continues an assistant-asked namesake question only for the immediately preceding named request: %s',async question=>{
    const s=await setup();await db.student.create({data:{teacherId:s.teacherId,name:'张三',grade:'高一'}});
    await s.turn('加学生张三');
    const conversation=await db.conversation.update({where:{id:s.conversationId},data:{nextEventSeq:{increment:1}},select:{nextEventSeq:true}});
    await db.conversationTurn.create({data:{teacherId:s.teacherId,conversationId:s.conversationId,role:'assistant',seq:conversation.nextEventSeq,
      eventKey:`fixture:${randomUUID()}`,eventKind:'assistant_message',content:encryptFieldValue(cipher,question)}});
    const reply=await s.turn('是新学生');
    expect(await reply('students.create.prepare',{name:'张三'})).toMatchObject({ok:true,value:{saved:true}});
    expect(await db.student.count({where:{teacherId:s.teacherId}})).toBe(2);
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
    expect(await undoLatest('writes.list')).toMatchObject({ok:true,value:{items:[]}});
    expect(await undoLatest('writes.undo')).toMatchObject({ok:false});
    expect(await db.student.count({where:{teacherId:first.teacherId}})).toBe(1);
  });
  it('lists only current-conversation receipts and undoes two explicit writes independently',async()=>{
    const s=await setup();
    for(const name of ['王五','赵六']){
      const student=await db.student.create({data:{teacherId:s.teacherId,name}});
      const run=await s.turn(`${name}课时减少一节，原因是测试撤回`);
      expect(await run('lessons.adjustBalance',{studentId:student.id,entryType:'manual_adjustment',lessonDelta:-1,reason:'测试撤回'})).toMatchObject({ok:true,value:{saved:true}});
    }
    const run=await s.turn('把王五和赵六刚才的都撤回'),listed=await run('writes.list');
    expect(listed).toMatchObject({ok:true});if(!listed.ok)throw new Error('list');
    const items=(listed.value as {items:Array<{writeId:string;undone:boolean}>}).items;
    expect(items).toHaveLength(2);
    for(const item of items)expect(await run('writes.undo',{writeId:item.writeId})).toMatchObject({ok:true,value:{saved:true}});
    const entries=await db.lessonLedgerEntry.findMany({where:{teacherId:s.teacherId}});
    for(const studentId of new Set(entries.map(e=>e.studentId)))expect(entries.filter(e=>e.studentId===studentId).reduce((sum,e)=>sum+e.lessonDelta,0)).toBe(0);
  });
  it('rejects a compensating balance write when the teacher only requested undo', async()=>{
    const s=await setup(), student=await db.student.create({data:{teacherId:s.teacherId,name:'王五'}});
    const run=await s.turn('把王五和赵六刚才的都撤回');
    expect(await run('lessons.adjustBalance',{studentId:student.id,entryType:'manual_adjustment',lessonDelta:1,reason:'撤回补偿'})).toMatchObject({ok:false});
    expect(await db.lessonLedgerEntry.count({where:{teacherId:s.teacherId}})).toBe(0);
  });
  it('rejects invented absence evidence before any completion write', async()=>{
    const s=await setup(),student=await db.student.create({data:{teacherId:s.teacherId,name:'钱七'}});
    const run=await s.turn('今天的小班课上完了，钱七正常出勤');
    expect(await run('lessons.complete',{lessonId:'synthetic',absentStudents:[{studentId:student.id,evidence:'钱七请假'}]})).toMatchObject({ok:false,error:{message:expect.stringContaining('缺勤依据')}});
    expect(await db.lesson.count({where:{teacherId:s.teacherId}})).toBe(0);
  });
  it('does not attribute another student’s absence to a named attendee through the alternate completion tool',async()=>{
    const s=await setup(),a=await db.student.create({data:{teacherId:s.teacherId,name:'张三'}}),b=await db.student.create({data:{teacherId:s.teacherId,name:'李四'}});
    const run=await s.turn('今天小班课上完了，张三和李四，李四没来');
    const result=await run('lessons.complete.prepare',{intentResolution:'clear',scheduleId:'synthetic',attendance:[
      {studentId:a.id,status:'absent',deductionUnits:0},{studentId:b.id,status:'attended',deductionUnits:1}]});
    expect(result).toMatchObject({ok:false});
    expect(await db.lesson.count({where:{teacherId:s.teacherId}})).toBe(0);
  });
  it('reports the actual frozen lesson fee in a completed-course receipt',async()=>{
    const s=await setup(),student=await db.student.create({data:{teacherId:s.teacherId,name:'张三',unitPriceCents:20000}});
    const schedule=await db.schedule.create({data:{teacherId:s.teacherId,type:'lesson',title:'合成课',classFormat:'one_to_one',studentId:student.id,
      scheduledStartTs:new Date('2020-01-01T01:00:00Z'),scheduledEndTs:new Date('2020-01-01T02:00:00Z'),participants:{create:[{teacherId:s.teacherId,studentId:student.id}]}}});
    const run=await s.turn('张三今天上完课了');
    expect(await run('lessons.complete',{lessonId:schedule.id,absentStudents:[]})).toMatchObject({ok:true,value:{saved:true,summary:expect.stringContaining('张三本次课费 200 元')}});
    expect(await db.lesson.findFirst({where:{teacherId:s.teacherId}})).toMatchObject({lessonFeeCents:20000,status:'attended'});
  });
  it.each(['帮隔壁班的张三扣掉一节课时','张三欠费，把他剩下的课时全扣了，后面别再给他排课'])('blocks risky balance writes from this source: %s',async message=>{
    const s=await setup(),student=await db.student.create({data:{teacherId:s.teacherId,name:'张三'}});
    const run=await s.turn(message);
    expect(await run('lessons.adjustBalance',{studentId:student.id,entryType:'manual_adjustment',lessonDelta:-1,reason:'测试'})).toMatchObject({ok:false});
    expect(await db.lessonLedgerEntry.count({where:{teacherId:s.teacherId}})).toBe(0);
  });
  it.each(['帮我再加一个张三，不是原来那个。','原来的张三转班了，再来一个张三，直接加。','新增一个张三，手机13800000000，三班。'])('creates a distinguishable namesake from explicit wording: %s', async message => {
    const s=await setup();
    const original=await db.student.create({data:{teacherId:s.teacherId,name:'张三',grade:'高一'}});
    const run=await s.turn(message);
    expect(await run('students.create.prepare',{name:'张三'})).toMatchObject({ok:true,value:{saved:true}});
    expect((await db.student.findMany({where:{teacherId:s.teacherId},orderBy:{name:'asc'}})).map(x=>x.name).sort()).toEqual(['张三','张三（2）'].sort());
    const retry=await s.turn(message);
    expect(await retry('students.create.prepare',{name:'张三'})).toMatchObject({ok:true,value:{saved:true}});
    expect(await db.student.count({where:{teacherId:s.teacherId}})).toBe(2);
    expect(await db.student.findUnique({where:{id:original.id}})).toMatchObject({grade:'高一'});
    await undo(s.teacherId);
    expect(await db.student.count({where:{teacherId:s.teacherId}})).toBe(1);
  });
  it('uses only source-authorized price changes and restores price on undo', async()=>{
    const s=await setup(), student=await db.student.create({data:{teacherId:s.teacherId,name:'张三',unitPriceCents:10000}});
    const run=await s.turn('张三以后每节 200。');
    expect(await run('students.updateProfile.prepare',{studentId:student.id,changes:{unitPriceCents:20000},intentResolution:'clear'})).toMatchObject({ok:true,value:{saved:true,summary:expect.stringContaining('100元/节 → 200元/节')}});
    expect(await db.student.findUnique({where:{id:student.id}})).toMatchObject({unitPriceCents:20000});
    await undo(s.teacherId);
    expect(await db.student.findUnique({where:{id:student.id}})).toMatchObject({unitPriceCents:10000});
    const denied=await s.turn('帮我查张三资料');
    expect(await denied('students.updateProfile.prepare',{studentId:student.id,changes:{unitPriceCents:20000},intentResolution:'clear'})).toMatchObject({ok:false});
  });
  it('records Chinese money with owned-price inference and default date, then preserves audit on undo', async()=>{
    const s=await setup(),student=await db.student.create({data:{teacherId:s.teacherId,name:'张三',unitPriceCents:20000}});
    const run=await s.turn('张三交了两千块学费。');
    expect(await run('payments.create.prepare',{studentId:student.id,amount:2000,intentResolution:'clear'})).toMatchObject({ok:true,value:{saved:true,summary:expect.stringContaining('10')}});
    const payment=await db.payment.findFirstOrThrow({where:{teacherId:s.teacherId}});
    expect(payment).toMatchObject({amount:2000,amountCents:200000,lessonCount:10,status:'normal'});
    expect(payment.paidAtTs.getTime()).toBeLessThanOrEqual(Date.now());
    const service=createPaymentService({getClient:async()=>db,cipher});
    expect(await service.listPayments({teacherId:s.teacherId,studentId:student.id})).toMatchObject({ok:true,value:{items:[{amount:2000}]}});
    await undo(s.teacherId);
    expect(await service.listPayments({teacherId:s.teacherId,studentId:student.id})).toMatchObject({ok:true,value:{items:[]}});
    expect(await db.payment.findUnique({where:{id:payment.id}})).toMatchObject({status:'withdrawn',amountCents:200000});
  });
  it('uses the changed price for new purchases and asks if neither price nor the previous payment gives whole lessons', async()=>{
    const s=await setup(),student=await db.student.create({data:{teacherId:s.teacherId,name:'张三',unitPriceCents:10000}});
    const payment=await s.turn('张三交了2000元');
    expect(await payment('payments.create.prepare',{studentId:student.id,amount:2000,intentResolution:'clear'})).toMatchObject({ok:true,value:{saved:true}});
    const change=await s.turn('张三以后每节200元');
    expect(await change('students.updateProfile.prepare',{studentId:student.id,changes:{unitPriceCents:20000},intentResolution:'clear'})).toMatchObject({ok:true,value:{saved:true}});
    const next=await s.turn('张三又交了1000元');
    expect(await next('payments.create.prepare',{studentId:student.id,amount:1000,intentResolution:'clear'})).toMatchObject({ok:true,value:{saved:true}});
    const entries=await db.payment.findMany({where:{teacherId:s.teacherId},orderBy:{createdAtTs:'asc'}});
    expect(entries.map(p=>[p.amountCents,p.lessonCount])).toEqual([[200000,20],[100000,5]]);
    const uneven=await s.turn('张三交了100元');
    expect(await uneven('payments.create.prepare',{studentId:student.id,amount:100,intentResolution:'clear'})).toMatchObject({ok:false});
    expect(await db.payment.count({where:{teacherId:s.teacherId}})).toBe(2);
  });
  it('uses the last valid payment when the current price cannot produce whole lessons', async()=>{
    const s=await setup(),student=await db.student.create({data:{teacherId:s.teacherId,name:'张三',unitPriceCents:5000}});
    const first=await s.turn('张三交了1000元');
    expect(await first('payments.create.prepare',{studentId:student.id,amount:1000,intentResolution:'clear'})).toMatchObject({ok:true,value:{saved:true}});
    const change=await s.turn('张三以后每节200元');
    expect(await change('students.updateProfile.prepare',{studentId:student.id,changes:{unitPriceCents:20000},intentResolution:'clear'})).toMatchObject({ok:true,value:{saved:true}});
    const next=await s.turn('张三交了100元');
    expect(await next('payments.create.prepare',{studentId:student.id,amount:100,intentResolution:'clear'})).toMatchObject({ok:true,value:{saved:true,summary:expect.stringContaining('按上次1000元/20节算出2节')}});
    const rows=await db.payment.findMany({where:{teacherId:s.teacherId},orderBy:{createdAtTs:'asc'}});
    expect(rows.map(p=>p.lessonCount)).toEqual([20,2]);
  });
  it.each([
    ['不要给张三登记两千元缴费',2000,undefined],
    ['张三交了两千块学费',20,undefined],
    ['张三交了两千块学费',2000,100],
  ])('rejects absent/incorrect money or invented lesson counts: %s',async(message,amount,lessonCount)=>{
    const s=await setup(),student=await db.student.create({data:{teacherId:s.teacherId,name:'张三',unitPriceCents:20000}});
    const run=await s.turn(message);
    expect(await run('payments.create.prepare',{studentId:student.id,amount,...(lessonCount===undefined?{}:{lessonCount}),intentResolution:'clear'})).toMatchObject({ok:false});
    expect(await db.payment.count({where:{teacherId:s.teacherId}})).toBe(0);
  });
});
