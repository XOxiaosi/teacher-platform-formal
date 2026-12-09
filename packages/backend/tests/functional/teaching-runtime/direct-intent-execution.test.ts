import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { err, internalError, ok } from '@teacher-platform/contracts';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';
import { createFieldCipher, decryptFieldValue, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createToolRegistry } from '../../../src/shared/tool-registry/index.js';
import { deferredIntentRegistry } from '../../../src/app/teaching-runtime/deferred-intent.js';
import { registerTeachingProposals } from '../../../src/app/teaching-runtime/teaching-proposals.js';
import { createTeachingTaskRuntimeRunner } from '../../../src/app/teaching-runtime/task-runtime-runner.js';
import type { TeachingRuntimeInput } from '../../../src/app/teaching-runtime/runtime-driver.js';
import { createLessonLedgerService } from '../../../src/features/payments/index.js';
import { toAgentTurnDtos } from '../../../src/app/routes/conversation-response.js';
import { createChangelogService, withChangelog } from '../../../src/shared/changelog/index.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';

let database: IsolatedPostgres;
let prisma: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: 'synthetic-direct-intent-at-least-32-characters' });
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });

async function setup() {
  const teacherId = `direct-${randomUUID()}`;
  const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
  const created = await tasks.createConversation({ teacherId });
  if (!created.ok) throw new Error('conversation');
  const conversationId = created.value.id;
  const receive = (message: string) => tasks.receiveMessage({ teacherId, conversationId, clientRequestId: randomUUID(), message });
  async function source(message = '新增备忘：下周检查作业', historicalBackfillFollowUp = false, historicalBackfillSourceMessages?: string[]) {
    const received = await receive(message); if (!received.ok) throw new Error('receive');
    const claimed = await tasks.claim({ teacherId, taskId: received.value.task.id });
    if (!claimed.ok || !('lease' in claimed.value)) throw new Error('claim');
    const registry = createToolRegistry();
    const options = { ...claimed.value.lease, getClient: async () => prisma, conversationId, cipher, signer,
      executionId: received.value.receipt.executionId, sourceTurnId: received.value.receipt.userTurnId,
      historicalBackfillFollowUp, historicalBackfillSourceMessages };
    registerTeachingProposals(deferredIntentRegistry(registry, options), { ...options, deferIntent: true });
    return { options, registry, run: (name: string, args: unknown, actor = teacherId) => registry.execute(name, args, { teacherId: actor }) };
  }
  return { teacherId, conversationId, tasks, source, receive };
}
const clear = { intentResolution: 'clear' };

describe('clear current instructions execute directly; ambiguous instructions wait', () => {
  it('reads fresh student facts after its own write within a single execution', async()=>{
    const s=await setup();
    const student=await prisma.student.create({data:{teacherId:s.teacherId,name:'张三',unitPriceCents:10000}});
    const received=await s.receive('张三以后每节200元');if(!received.ok)throw new Error('receive');
    const runner=createTeachingTaskRuntimeRunner({prisma,cipher,tasks:s.tasks,actionTokenSigner:signer,driver:{availability:'test',runtimeVersion:'dsh-v1',run:async input=>{
      const before=await input.tools.execute('students.get',{studentId:student.id});
      expect(JSON.stringify(before)).toContain('10000');
      const saved=await input.tools.execute('students.updateProfile.prepare',{...clear,studentId:student.id,changes:{unitPriceCents:20000}});
      expect(saved).toMatchObject({ok:true,value:{saved:true}});
      const after=await input.tools.execute('students.get',{studentId:student.id});
      expect(after).toMatchObject({ok:true});expect(JSON.stringify(after)).toContain('20000');
      return ok({reply:'已保存',status:'succeeded' as const,sessionRef:`synthetic:${input.taskId}`,checkpoint:null,cost:{modelCalls:0,inputTokens:0,outputTokens:0,toolCalls:3,synthetic:true}});
    }}});
    expect(await runner.run({teacherId:s.teacherId,taskId:received.value.task.id})).toMatchObject({ok:true,value:{status:'succeeded'}});
  });
  it.each([
    { kind: 'memo', failReceipt: false }, { kind: 'memo', failReceipt: true },
    { kind: 'intake', failReceipt: false }, { kind: 'intake', failReceipt: true },
  ])('keeps extended-client audits atomic and restores normal audit scope: $kind / failure=$failReceipt', async ({ kind, failReceipt }) => {
    const s = await setup(); const source = await s.source(kind === 'intake'
      ? '新增学生审计合成生，年级高一，登记缴费1000元购买10次课，付款时间2020年9月1日10:00' : '保存本轮明确的合成安排');
    const outsideAudit = createChangelogService(prisma, cipher);
    const automaticAudit = vi.spyOn(outsideAudit, 'recordChange');
    const audited = withChangelog(prisma, outsideAudit) as unknown as PrismaClient;
    const client = (failReceipt ? audited.$extends({ query: { conversationTurn: { async create({ args, query }) {
      if (args.data.eventKind === 'agent_auto_save_receipt') throw new Error('synthetic extended-client receipt failure');
      return query(args);
    } } } }) : audited) as unknown as PrismaClient;
    const registry = createToolRegistry();
    const options = { ...source.options, getClient: async () => client };
    registerTeachingProposals(deferredIntentRegistry(registry, options), { ...options, deferIntent: true });
    const result = await registry.execute(kind === 'memo' ? 'memos.prepare' : 'students.intake.prepare', kind === 'memo'
      ? { ...clear, title: '审计合成备忘', content: '仅用于隔离测试' }
      : { ...clear, students: [{ key: 'a', name: '审计合成生', grade: '高一',
        payment: { amount: 1000, units: 10, paidAt: '2020-09-01T10:00:00+08:00' } }] }, { teacherId: s.teacherId });
    expect(automaticAudit).not.toHaveBeenCalled();
    if (failReceipt) {
      expect(result).toMatchObject({ ok: false });
      for (const count of await Promise.all([prisma.memo.count({ where: { teacherId: s.teacherId } }),
        prisma.student.count({ where: { teacherId: s.teacherId } }), prisma.payment.count({ where: { teacherId: s.teacherId } }),
        prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId } }), prisma.changeLog.count({ where: { teacherId: s.teacherId } })])) expect(count).toBe(0);
    } else {
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, value: { saved: true } });
      expect(await prisma.changeLog.count({ where: { teacherId: s.teacherId, source: 'agent-autosave' } })).toBeGreaterThan(0);
      expect(await prisma.changeLog.count({ where: { teacherId: s.teacherId, source: 'agent-confirmed' } })).toBe(0);
      if (kind === 'intake') {
        expect(await prisma.payment.count({ where: { teacherId: s.teacherId, amount: 1000, lessonCount: 10 } })).toBe(1);
        expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'purchase', lessonDelta: 10 } })).toBe(1);
        expect(await prisma.changeLog.count({ where: { teacherId: s.teacherId, targetType: 'Payment', source: 'agent-autosave' } })).toBe(1);
      }
    }
    const normal = await audited.student.create({ data: { teacherId: s.teacherId, name: '后续普通审计合成生', grade: '高一' } });
    expect(automaticAudit).toHaveBeenCalledOnce();
    expect(await prisma.changeLog.count({ where: { teacherId: s.teacherId, targetId: normal.id, source: 'system' } })).toBe(1);
  });
  it('saves a clear instruction once under concurrent repeats with a real receipt and honest audit', async () => {
    const s = await setup(); const source = await s.source();
    const args = { ...clear, title: '检查作业', content: '下周检查作业' };
    const results = await Promise.all([source.run('memos.prepare', args), source.run('memos.prepare', args)]);
    expect(results).toEqual([expect.objectContaining({ ok: true, value: expect.objectContaining({ saved: true, executionSource: 'agent-autosave' }) }),
      expect.objectContaining({ ok: true, value: expect.objectContaining({ saved: true }) })]);
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId, status: 'pending' } })).toBe(0);
    expect(await prisma.changeLog.count({ where: { teacherId: s.teacherId, source: 'agent-confirmed' } })).toBe(0);
    expect(await prisma.conversationTurn.count({ where: { teacherId: s.teacherId, eventKind: 'agent_auto_save_receipt' } })).toBe(1);
  });
  it('keeps ambiguous and legacy calls inert and executes only the clarified revision', async () => {
    const s = await setup(); const source = await s.source('记一下那个学生的事情');
    const pending = await source.run('memos.prepare', { intentResolution: 'needs_clarification', clarificationQuestion: '是否保存为教师备忘？', title: '课堂跟进', content: '跟进学习' });
    expect(pending).toMatchObject({ ok: true, value: { saved: false, status: 'pending_confirmation' } });
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(0);
    const legacy = await source.run('memos.prepare', { title: '旧检查点', content: '保持原确认' });
    expect(legacy).toMatchObject({ ok: true, value: { saved: false } });
    if (!pending.ok) throw new Error('pending');
    const id = (pending.value as { pendingActionId: string }).pendingActionId;
    expect(await source.run('memos.prepare', { ...clear, replaceIntentId: id, title: '课堂跟进', content: '跟进学习' }))
      .toMatchObject({ ok: true, value: { saved: true } });
    expect((await prisma.pendingAction.findUniqueOrThrow({ where: { id } })).status).toBe('cancelled');
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(1);
  });
  it('rejects missing business fields, foreign actors and foreign objects without any committed write', async () => {
    const s = await setup(); const source = await s.source('新增学生');
    expect(await source.run('students.create.prepare', { ...clear, name: '合成甲' })).toMatchObject({ ok: false });
    expect(await source.run('memos.prepare', { ...clear, title: '越权', content: '越权' }, 'another-teacher')).toMatchObject({ ok: false });
    const foreign = await prisma.student.create({ data: { teacherId: 'foreign-direct', name: '外部学生', grade: '高二' } });
    expect(await source.run('students.records.capture.prepare', { ...clear, studentId: foreign.id, summary: '不应写入' })).toMatchObject({ ok: false });
    expect(await prisma.student.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.studentRecord.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });
  it('refuses a superseded worker and an expired lease', async () => {
    const s = await setup(); const source = await s.source();
    expect(await s.receive('取消上条要求，只查询课表')).toMatchObject({ ok: true });
    expect(await source.run('memos.prepare', { ...clear, title: '旧要求', content: '不应保存' })).toMatchObject({ ok: false });
    const t = await setup(); const expired = await t.source();
    await prisma.taskRuntime.update({ where: { id: expired.options.taskId }, data: { leaseExpiresAtTs: new Date(0) } });
    expect(await expired.run('memos.prepare', { ...clear, title: '过期', content: '不应保存' })).toMatchObject({ ok: false });
    expect(await prisma.memo.count({ where: { teacherId: { in: [s.teacherId, t.teacherId] } } })).toBe(0);
  });
  it('rolls back business writes and internal actions when durable receipt persistence fails', async () => {
    const s = await setup(); const source = await s.source();
    const failing = prisma.$extends({ query: { conversationTurn: { async create({ args, query }) {
      if (args.data.eventKind === 'agent_auto_save_receipt') throw new Error('synthetic receipt failure');
      return query(args);
    } } } }) as unknown as PrismaClient;
    const registry = createToolRegistry();
    registerTeachingProposals(deferredIntentRegistry(registry, { ...source.options, getClient: async () => failing }), { ...source.options, deferIntent: true });
    expect(await registry.execute('memos.prepare', { ...clear, title: '回滚', content: '不能只保存一半' }, { teacherId: s.teacherId })).toMatchObject({ ok: false });
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.changeLog.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });
  it('records composite student/payment/schedule directly without charging future attendance', async () => {
    const s = await setup(); const source = await s.source('加两个学生一个小a一个小吧，都是高二新生，小a在2020年9月1日缴费500元预交10次，每周六下午2-4上课，2032年10月30日开始至11月27日结束');
    const result = await source.run('students.intake.prepare', { ...clear,
      students: [{ key: 'a', name: '小a', grade: '高二', payment: { amount: 500, units: 10, paidAt: '2020-09-01T10:00:00+08:00' } },
        { key: 'b', name: '小吧', grade: '高二' }],
      weeklySchedule: { weekdays: [6], start: '14:00', end: '16:00', startDate: '2032-10-30', endDate: '2032-11-27', participants: ['a', 'b'], format: '小班' } });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, value: { saved: true } });
    expect(await prisma.student.count({ where: { teacherId: s.teacherId } })).toBe(2);
    expect(await prisma.payment.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await prisma.recurrenceRule.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await prisma.lesson.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.changeLog.count({ where: { teacherId: s.teacherId, source: 'agent-confirmed' } })).toBe(0);
  });
  it('rejects model-added payments during direct intake and rolls the entire attempt back', async () => {
    const s = await setup(); const source = await s.source('加两个学生一个小a一个小吧，都是高二新生');
    const result = await source.run('students.intake.prepare', { ...clear, students: [
      { key: 'a', name: '小a', grade: '高二', payment: { amount: 500, units: 10, paidAt: '2020-09-01T10:00:00+08:00' } },
      { key: 'b', name: '小吧', grade: '高二' },
    ] });
    expect(result).toMatchObject({ ok: false });
    expect(await prisma.student.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.payment.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });
  it('preserves the full two-student history receipt and cumulative balances without duplicate deduction', async () => {
    const s = await setup(); const source = await s.source('补录两人小班课，默认出勤');
    const students = await Promise.all(['合成学生甲', '合成学生乙'].map(name => prisma.student.create({ data: { teacherId: s.teacherId, name, grade: '高二' } })));
    const args = { ...clear, sessions: ['2020-09-05', '2020-09-12'].map(day => ({ day, start: '10:00', end: '12:00',
      attendances: students.map(student => ({ studentId: student.id, status: 'attended', deductionUnits: 1 })) })) };
    expect(await source.run('lessons.backfillGroupComplete.prepare', { sessions: args.sessions, format: '小班' }))
      .toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(0);
    const result = await source.run('lessons.backfillGroupComplete.prepare', args);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, value: { saved: true,
      summary: expect.stringContaining('已保存 2 堂历史小班课及逐人出勤；') } });
    if (!result.ok) throw new Error('history');
    expect((result.value as { summary: string }).summary).toContain('已存在的相同完课未重复扣课。');
    for (const name of ['合成学生甲', '合成学生乙']) expect((result.value as { summary: string }).summary).toContain(`${name}已扣 2 次，剩余 -2 次`);
    expect(await source.run('lessons.backfillGroupComplete.prepare', args)).toEqual(result);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_deduction' } })).toBe(4);
    const ledger = createLessonLedgerService({ getClient: async () => prisma, cipher });
    for (const student of students) expect(await ledger.calculateBalance({ teacherId: s.teacherId, studentId: student.id })).toMatchObject({ ok: true, value: { attended: 2, remaining: -2 } });
  });
  it('reviews a natural group request, rejects the old scope, and saves the narrowed ten lessons only once', async () => {
    const s = await setup();
    const students = await Promise.all(['合成甲', '合成乙'].map(name => prisma.student.create({ data: { teacherId: s.teacherId, name } })));
    const sessions = ['09-05', '09-12', '09-19', '09-26', '10-02', '10-04', '10-06', '10-17', '10-24', '10-31',
      '11-07', '11-14', '11-21', '11-28', '12-05'].map(date => ({ day: `2020-${date}`, start: '19:00', end: '21:00',
      attendances: students.map(student => ({ studentId: student.id, status: 'attended' })) }));
    const tool = 'lessons.backfillGroupComplete.prepare';
    const original = '合成甲和合成乙的课是每周六晚七到九，九月四次，国庆二四六三次，十月十七二十四三十一，十一月四次，十二月五号，你帮我处理一下';
    const initial = await s.source(original);
    const proposed = await initial.run(tool, { ...clear, sessions, location: '教学点' });
    expect(proposed).toMatchObject({ ok: true, value: { saved: false, summary: expect.stringContaining('补录 15 堂') } });
    if (!proposed.ok) throw new Error('expected initial proposal');
    const confirmation = createConfirmPendingActionUseCase({ actionTokenSigner: signer,
      transaction: createConfirmationTransactionPort({ rawPrisma: prisma, cipher }) });
    const confirm = (pendingActionId: string, teacherId = s.teacherId) => {
      const token = signer.sign(pendingActionId);
      if (!token.ok) throw new Error('expected confirmation token');
      return confirmation.confirm({ teacherId, pendingActionId, actionToken: token.value });
    };
    const firstTen = await s.source('录入前十次课', true, [original]);
    expect(await firstTen.run(tool, { ...clear, sessions: sessions.slice(1, 11) }))
      .toMatchObject({ ok: false, error: { message: expect.stringContaining('原补录清单') } });
    const latest = await s.source('先只补到十月三十一日', true);
    expect(await confirm((proposed.value as { pendingActionId: string }).pendingActionId)).toMatchObject({ ok: false });
    expect(await latest.run(tool, { ...clear, sessions })).toMatchObject({ ok: false, error: { message: expect.stringContaining('截止范围') } });
    const followUp = await s.source('对的', true, ['先只补到十月三十一日', '再录入前十次课']);
    expect(await followUp.run(tool, { ...clear, sessions: sessions.slice(1, 11) })).toMatchObject({ ok: false, error: { message: expect.stringContaining('截止范围') } });
    expect(await followUp.run('students.updateProfile.prepare', { ...clear, studentId: students[0]!.id, changes: { name: '不应改名' } })).toMatchObject({ ok: false });
    const narrowed = await followUp.run(tool, { ...clear, sessions: sessions.slice(0, 10), location: '教学点' });
    expect(narrowed).toMatchObject({ ok: true, value: { saved: false, summary: expect.stringContaining('补录 10 堂') } });
    if (!narrowed.ok) throw new Error('expected narrowed proposal');
    const { pendingActionId, summary } = narrowed.value as { pendingActionId: string; summary: string };
    expect(summary).toContain('合成甲出勤扣 1 次');
    expect(summary).toContain('合成乙剩余 0 → -10 次');
    expect(summary).not.toContain('2020-11-07');
    const courses = () => prisma.schedule.count({ where: { teacherId: s.teacherId } });
    expect(await courses()).toBe(0);
    expect(await confirm(pendingActionId, 'another-teacher')).toMatchObject({ ok: false });
    const confirmed = await confirm(pendingActionId);
    expect(confirmed, JSON.stringify(confirmed)).toMatchObject({ ok: true, value: { result: { summary: expect.stringContaining('已保存 10 堂') } } });
    expect(await confirm(pendingActionId)).toEqual(confirmed);
    expect(await courses()).toBe(10);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_deduction' } })).toBe(20);
  }, 30_000);

  it('keeps standalone assent inert and rejects a changed preview before any historical deduction', async () => {
    const s = await setup();
    const student = await prisma.student.create({ data: { teacherId: s.teacherId, name: '合成甲' } });
    const tool = 'lessons.backfillGroupComplete.prepare';
    const sessions = [{ day: '2020-09-05', start: '19:00', end: '21:00', attendances: [{ studentId: student.id, status: 'attended' }] }];
    const unrelated = await s.source('对的');
    expect(await unrelated.run(tool, { ...clear, sessions })).toMatchObject({ ok: false });
    const unboundRange = await s.source('补录前一堂');
    expect(await unboundRange.run(tool, { ...clear, sessions })).toMatchObject({ ok: false, error: { field: 'historySource' } });
    const entitled = await s.source('补录合成甲的历史小班课，先给我核对卡');
    const review = await entitled.run(tool, { ...clear, sessions });
    expect(review).toMatchObject({ ok: true, value: { saved: false } });
    if (!review.ok) throw new Error('expected preview');
    const { pendingActionId } = review.value as { pendingActionId: string };
    const token = signer.sign(pendingActionId);
    if (!token.ok) throw new Error('expected confirmation token');
    await prisma.student.update({ where: { id: student.id }, data: { name: '改名后合成甲' } });
    const confirmation = createConfirmPendingActionUseCase({ actionTokenSigner: signer,
      transaction: createConfirmationTransactionPort({ rawPrisma: prisma, cipher }) });
    expect(await confirmation.confirm({ teacherId: s.teacherId, pendingActionId, actionToken: token.value })).toMatchObject({ ok: false });
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });
  it('replaces a one-lesson trial and reuses the same full small-group review on retries', async () => {
    const s = await setup();
    const students = await Promise.all(['合成甲', '合成乙'].map(name => prisma.student.create({ data: { teacherId: s.teacherId, name } })));
    const source = await s.source('合成甲和合成乙的课每周六晚上七到九，九月份两次课，5号和12号，你帮我处理一下');
    const tool = 'lessons.backfillGroupComplete.prepare';
    const sessions = ['2020-09-05', '2020-09-12'].map(day => ({ day, start: '19:00', end: '21:00',
      attendances: students.map(student => ({ studentId: student.id, status: 'attended', deductionUnits: 1 })) }));
    const trial = await source.run(tool, { ...clear, sessions: sessions.slice(0, 1) });
    const full = await source.run(tool, { ...clear, sessions });
    const retried = await source.run(tool, { intentResolution: 'needs_clarification',
      sessions: [...sessions].reverse().map(session => ({ ...session,
        attendances: [...session.attendances].reverse().map(({ studentId, status }) => ({ studentId, status })) })) });
    expect(trial).toMatchObject({ ok: true, value: { saved: false } });
    expect(full).toMatchObject({ ok: true, value: { saved: false } });
    expect(retried).toEqual(full);
    expect(await prisma.pendingAction.findMany({ where: { teacherId: s.teacherId },
      orderBy: { createdAtTs: 'asc' }, select: { status: true } })).toEqual([{ status: 'cancelled' }, { status: 'pending' }]);
    const current = await prisma.pendingAction.findFirstOrThrow({ where: { teacherId: s.teacherId, status: 'pending' } });
    const summary = decryptFieldValue(cipher, current.afterSummary);
    expect(summary).toContain('2020-09-05、2020-09-12');
    expect(summary.match(/19:00–21:00/gu)).toHaveLength(1);
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(0);
    const token = signer.sign(current.id);
    if (!token.ok) throw new Error('expected confirmation token');
    const confirmation = createConfirmPendingActionUseCase({ actionTokenSigner: signer,
      transaction: createConfirmationTransactionPort({ rawPrisma: prisma, cipher }) });
    expect(await confirmation.confirm({ teacherId: s.teacherId, pendingActionId: current.id, actionToken: token.value })).toMatchObject({ ok: true });
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId, status: 'completed' } })).toBe(2);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_deduction' } })).toBe(4);
  });

  it('carries the date cutoff through the visible conversation and writes only the confirmed group batch', async () => {
    const s = await setup();
    const students = await Promise.all(['合成甲', '合成乙'].map(name => prisma.student.create({ data: { teacherId: s.teacherId, name } })));
    const tool = 'lessons.backfillGroupComplete.prepare';
    const sessions = ['09-05', '09-12', '09-19', '09-26', '10-02', '10-04', '10-06', '10-17', '10-24', '10-31',
      '11-07', '11-14', '11-21', '11-28', '12-05'].map(date => ({ day: `2020-${date}`, start: '19:00', end: '21:00',
      attendances: students.map(student => ({ studentId: student.id, status: 'attended', deductionUnits: 1 })) }));
    async function send(message: string, count: number, inspect?: (input: TeachingRuntimeInput) => Promise<void>) {
      const received = await s.receive(message);
      if (!received.ok) throw new Error(received.error.message);
      const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks: s.tasks, actionTokenSigner: signer,
        driver: { availability: 'test', runtimeVersion: 'dsh-v1', async run(input) {
          await inspect?.(input);
          const preview = await input.tools.execute(tool, { ...clear, sessions: sessions.slice(0, count) });
          expect(preview).toMatchObject({ ok: true, value: { saved: false } });
          return ok({ reply: '已经准备好执行。', status: 'waiting_input', sessionRef: `synthetic:${input.taskId}`,
            checkpoint: null, cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 1, synthetic: true } });
        } } });
      expect(await runner.run({ teacherId: s.teacherId, taskId: received.value.task.id })).toMatchObject({ ok: true, value: { status: 'waiting_input' } });
      return prisma.pendingAction.findFirstOrThrow({ where: { teacherId: s.teacherId, conversationId: s.conversationId, status: 'pending' } });
    }
    await send('合成甲和合成乙的课每周六晚上七到九，九月四次课，国庆二四六三次，十月十七二十四三十一，十一月四次，十二月五号，你帮我处理一下', 15);
    await send('先只补到十月三十一日', 10, async input => {
      expect(input.history).toHaveLength(3);
    });
    const card = await send('对的', 10, async input => {
      expect(input.history[1]?.content).toContain('先只补到十月三十一日');
      expect(await input.tools.execute(tool, { ...clear, sessions })).toMatchObject({ ok: false, error: { message: expect.stringContaining('截止范围') } });
    });
    expect(decryptFieldValue(cipher, card.afterSummary)).toContain('补录 10 堂');
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(0);
    const token = signer.sign(card.id);
    if (!token.ok) throw new Error('expected confirmation token');
    const confirmation = createConfirmPendingActionUseCase({ actionTokenSigner: signer,
      transaction: createConfirmationTransactionPort({ rawPrisma: prisma, cipher }) });
    expect(await confirmation.confirm({ teacherId: s.teacherId, pendingActionId: card.id, actionToken: token.value })).toMatchObject({ ok: true });
    const ledger = createLessonLedgerService({ getClient: async () => prisma, cipher });
    for (const student of students) expect(await ledger.calculateBalance({ teacherId: s.teacherId, studentId: student.id }))
      .toMatchObject({ ok: true, value: { attended: 10, remaining: -10 } });
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId, status: 'completed' } })).toBe(10);
  }, 30_000);
  it('reprepares a changed group review when the runner would otherwise replay a cancelled card', async () => {
    const s = await setup();
    const students = await Promise.all(['合成甲', '合成乙'].map(name => prisma.student.create({ data: { teacherId: s.teacherId, name } })));
    const received = await s.receive('补录合成甲和合成乙的9月5日小班课，先给我核对卡');
    if (!received.ok) throw new Error('receive');
    const sessions = [{ day: '2020-09-05', start: '19:00', end: '21:00',
      attendances: students.map(student => ({ studentId: student.id, status: 'attended', deductionUnits: 1 })) }];
    const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks: s.tasks, actionTokenSigner: signer,
      driver: { availability: 'test', runtimeVersion: 'dsh-v1', async run(input) {
        const preview = (location: string) => input.tools.execute('lessons.backfillGroupComplete.prepare', { ...clear, sessions, location });
        const original = await preview('合成教室甲');
        const revised = await preview('合成教室乙');
        const restored = await preview('合成教室甲');
        expect(restored).toMatchObject({ ok: true, value: { saved: false, summary: expect.stringContaining('合成教室甲') } });
        expect(restored).not.toEqual(original);
        expect(restored).not.toEqual(revised);
        return ok({ reply: '已整理', status: 'waiting_input', sessionRef: `synthetic:${input.taskId}`,
          checkpoint: null, cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 3, synthetic: true } });
      } } });
    expect(await runner.run({ teacherId: s.teacherId, taskId: received.value.task.id })).toMatchObject({ ok: true, value: { status: 'waiting_input' } });
    const pending = await prisma.pendingAction.findMany({ where: { teacherId: s.teacherId, status: 'pending' } });
    expect(pending).toHaveLength(1);
    expect(decryptFieldValue(cipher, pending[0]!.afterSummary)).toContain('合成教室甲');
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });
  it('rejects 31 shared historical lessons atomically and saves all 30 in one batch', async () => {
    const s = await setup();
    const source = await s.source('补录合成学生甲、合成学生乙的小班历史课，两人每次都出勤，各扣1次');
    const students = await Promise.all(['合成学生甲', '合成学生乙'].map(name => prisma.student.create({ data: { teacherId: s.teacherId, name } })));
    const sessions = Array.from({ length: 31 }, (_, index) => ({
      day: new Date(Date.UTC(2020, 8, 5 + index * 7)).toISOString().slice(0, 10), start: '19:00', end: '21:00',
      attendances: students.map(student => ({ studentId: student.id, status: 'attended', deductionUnits: 1 })),
    }));
    const count = () => prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_deduction' } });
    expect(await source.run('lessons.backfillGroupComplete.prepare', { ...clear, sessions }))
      .toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR', message: expect.stringContaining('30') } });
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await count()).toBe(0);

    const valid = { ...clear, sessions: sessions.slice(0, 30) };
    const result = await source.run('lessons.backfillGroupComplete.prepare', valid);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, value: { saved: true } });
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId, status: 'completed' } })).toBe(30);
    expect(await prisma.lesson.count({ where: { teacherId: s.teacherId, status: 'attended' } })).toBe(60);
    const ledger = createLessonLedgerService({ getClient: async () => prisma, cipher });
    for (const student of students) expect(await ledger.calculateBalance({ teacherId: s.teacherId, studentId: student.id }))
      .toMatchObject({ ok: true, value: { remaining: -30 } });
    expect(await source.run('lessons.backfillGroupComplete.prepare', valid)).toEqual(result);
    expect(await count()).toBe(60);
    const last = await s.source(`补录 ${sessions[30]!.day} 19:00–21:00 的小班课，合成学生甲和合成学生乙都出勤，各扣1次`);
    expect(await last.run('lessons.backfillGroupComplete.prepare', { ...clear, sessions: sessions.slice(30) }))
      .toMatchObject({ ok: true, value: { saved: true } });
    expect(await prisma.schedule.count({ where: { teacherId: s.teacherId, status: 'completed' } })).toBe(31);
    expect(await count()).toBe(62);
  }, 30_000);

  it.each([false, true])('rejects 201 students and saves an explicitly named 200-student batch only once (review=%s)', async review => {
    const s = await setup();
    const letters = '甲乙丙丁戊己庚辛壬癸春夏秋冬风云';
    const students = Array.from({ length: 201 }, (_, index) => ({
      key: `s${index}`, name: `合成${letters[Math.floor(index / 16)]}${letters[index % 16]}`,
    }));
    const valid = students.slice(0, 200);
    const source = await s.source(`${review ? '批量添加200' : '新增二百'}名学生：名单：${valid.map(student => student.name).join('、')}${review ? '，先给我确认卡' : ''}`);
    const count = () => prisma.student.count({ where: { teacherId: s.teacherId } });
    expect(await source.run('students.intake.prepare', { ...clear, students }))
      .toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR', message: expect.stringContaining('200') } });
    expect(await count()).toBe(0);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(0);
    const result = await source.run('students.intake.prepare', { ...clear, students: valid });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, value: { saved: !review } });
    if (review) {
      expect(await count()).toBe(0);
      if (!result.ok) throw new Error('expected confirmation');
      const { pendingActionId } = result.value as { pendingActionId: string };
      const token = signer.sign(pendingActionId);
      if (!token.ok) throw new Error('expected confirmation token');
      const confirm = createConfirmPendingActionUseCase({ actionTokenSigner: signer,
        transaction: createConfirmationTransactionPort({ rawPrisma: prisma, cipher }) });
      const input = { teacherId: s.teacherId, pendingActionId, actionToken: token.value };
      const saved = await confirm.confirm(input);
      expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true, value: { result: { references: expect.any(Array) } } });
      if (saved.ok) expect(saved.value.result.references.filter(ref => ref.type === 'Student')).toHaveLength(200);
      expect(await confirm.confirm(input)).toEqual(saved);
    } else {
      expect(await source.run('students.intake.prepare', { ...clear, students: valid })).toEqual(result);
    }
    expect(await count()).toBe(200);
  }, 45_000);

  it('keeps the concrete batch limit in the durable reply even if the model gives a generic explanation', async () => {
    const s = await setup();
    const received = await s.receive('补录31堂小班历史课');
    if (!received.ok) throw new Error('receive');
    const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks: s.tasks, actionTokenSigner: signer,
      driver: { availability: 'test', runtimeVersion: 'dsh-v1', async run(input) {
        const rejected = await input.tools.execute('lessons.backfillGroupComplete.prepare', { ...clear, sessions: Array(31).fill(null) });
        expect(rejected).toMatchObject({ ok: false, error: { field: 'teachingBatchLimit.history.31' } });
        return ok({ reply: '参数不符合要求，请稍后再试。', status: 'waiting_input' as const,
          sessionRef: `synthetic:${input.taskId}`, checkpoint: null,
          cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 1, synthetic: true } });
      } } });
    expect(await runner.run({ teacherId: s.teacherId, taskId: received.value.task.id })).toMatchObject({ ok: true });
    const execution = await prisma.agentExecution.findUniqueOrThrow({ where: { id: received.value.receipt.executionId } });
    expect(decryptFieldValue(cipher, execution.reply!)).toBe('这次要补 31 堂课，一次最多能补 30 堂。这次没有补录，也没扣课时。先发前 30 堂课的补录要求，看到已保存后，再发剩下的 1 堂。');
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(0);
  });

  it('returns the real saved summary through the runtime and refresh projection instead of a confirmation card', async () => {
    const s = await setup(); const received = await s.receive('新增备忘，周六备课');
    if (!received.ok) throw new Error('receive');
    const summary = '已保存备忘：' + '周六备课并检查两位学生的课堂记录。'.repeat(8);
    const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks: s.tasks, actionTokenSigner: signer,
      driver: { availability: 'test', runtimeVersion: 'dsh-v1', run: vi.fn(async input => {
        const result = await input.tools.execute('memos.prepare', { ...clear, title: '周六备课', content: summary });
        expect(result).toMatchObject({ ok: true, value: { saved: true } });
        return ok({ reply: '模型结束', status: 'succeeded' as const, sessionRef: `synthetic:${input.taskId}`, checkpoint: null,
          cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 1, synthetic: true } });
      }) } });
    expect(await runner.run({ teacherId: s.teacherId, taskId: received.value.task.id })).toMatchObject({ ok: true, value: { status: 'succeeded' } });
    const rows = await prisma.conversationTurn.findMany({ where: { teacherId: s.teacherId }, orderBy: { seq: 'asc' } });
    const last = rows.filter(row => row.role === 'assistant').at(-1)!;
    expect(decryptFieldValue(cipher, last.content)).toContain('已保存');
    expect(decryptFieldValue(cipher, last.content)).not.toMatch(/确认|尚未保存|模型结束/u);
    const step = rows.find(row => row.eventKind === 'step_result')!;
    // The public route receives already-decrypted fields from its repository.
    const { decryptJsonFieldValue } = await import('../../../src/shared/field-encryption/index.js');
    const projected = toAgentTurnDtos([{ ...step, createdAt: step.createdAtTs, content: summary, toolResults: decryptJsonFieldValue(cipher, step.toolResults) }], []);
    expect(projected[0]).toMatchObject({ kind: 'tool', eventKind: 'agent_auto_save_result', status: 'success' });
    expect(projected[0]).toMatchObject({ resultSummary: summary });
    expect(projected.some(turn => turn.kind === 'confirmation')).toBe(false);
  });
  it('replays an already saved operation from a new source without creating a second memo', async () => {
    const s = await setup(); const first = await s.source();
    const args = { ...clear, title: '周六备课', content: '核对教材' };
    const saved = await first.run('memos.prepare', args);
    expect(saved).toMatchObject({ ok: true, value: { saved: true } });
    const second = await s.source('请再核对刚才的同一条备忘');
    expect(await second.run('memos.prepare', args)).toMatchObject({ ok: true, value: { saved: true } });
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(1);
  });
  it('reports the committed result when step persistence fails and projects its durable receipt as a fallback', async () => {
    const s = await setup(); const received = await s.receive('保存备忘：周六备课');
    if (!received.ok) throw new Error('receive');
    const tasks = { ...s.tasks, completeStep: vi.fn(async () => err(internalError('synthetic step failure'))) };
    const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks, actionTokenSigner: signer,
      driver: { availability: 'test', runtimeVersion: 'dsh-v1', run: vi.fn(async input => {
        const result = await input.tools.execute('memos.prepare', { ...clear, title: '备课', content: '核对教材' });
        expect(result).toMatchObject({ ok: true, value: { saved: true, stepSyncWarning: expect.any(String) } });
        return ok({ reply: '已保存', status: 'succeeded' as const, sessionRef: `synthetic:${input.taskId}`, checkpoint: null,
          cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 1, synthetic: true } });
      }) } });
    const outcome = await runner.run({ teacherId: s.teacherId, taskId: received.value.task.id });
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true, value: { status: 'partial' } });
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(1);
    const row = await prisma.conversationTurn.findFirstOrThrow({ where: { teacherId: s.teacherId, eventKind: 'agent_auto_save_receipt' } });
    const { decryptJsonFieldValue } = await import('../../../src/shared/field-encryption/index.js');
    const turns = toAgentTurnDtos([{ ...row, createdAt: row.createdAtTs, content: decryptFieldValue(cipher, row.content), toolResults: decryptJsonFieldValue(cipher, row.toolResults) }]);
    expect(turns[0]).toMatchObject({ kind: 'tool', eventKind: 'agent_auto_save_result', resultSummary: expect.stringContaining('备忘') });
    expect(turns.some(turn => turn.kind === 'confirmation')).toBe(false);
  });
  it.each(['result', 'throw'] as const)('reports actual saved work as partial when the driver fails after saving: %s', async failure => {
    const s = await setup(); const received = await s.receive('保存备忘：周六备课');
    if (!received.ok) throw new Error('receive');
    const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks: s.tasks, actionTokenSigner: signer,
      driver: { availability: 'test', runtimeVersion: 'dsh-v1', run: vi.fn(async input => {
        expect(await input.tools.execute('memos.prepare', { ...clear, title: '备课', content: '核对教材' })).toMatchObject({ ok: true, value: { saved: true } });
        if (failure === 'throw') throw new Error('synthetic driver failure');
        return err({ ...internalError('synthetic driver failure'), retryable: true });
      }) } });
    expect(await runner.run({ teacherId: s.teacherId, taskId: received.value.task.id })).toMatchObject({ ok: true, value: { status: 'partial' } });
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(1);
    const reply = await prisma.conversationTurn.findFirstOrThrow({ where: { teacherId: s.teacherId, role: 'assistant' } });
    expect(decryptFieldValue(cipher, reply.content)).toContain('以上内容已保存；后续操作未完成：');
    expect(decryptFieldValue(cipher, reply.content)).not.toContain('尚未保存');
  });
  it('keeps the saved result when subsequent checkpoint persistence fails', async () => {
    const s = await setup(); const received = await s.receive('保存备忘：周六备课');
    if (!received.ok) throw new Error('receive');
    const failing = prisma.$extends({ query: { taskRuntime: { async updateMany({ args, query }) {
      if (args.data.dshSessionRef) throw new Error('synthetic checkpoint failure');
      return query(args);
    } } } }) as unknown as PrismaClient;
    const runner = createTeachingTaskRuntimeRunner({ prisma, getClient: async () => failing, cipher, tasks: s.tasks, actionTokenSigner: signer,
      driver: { availability: 'test', runtimeVersion: 'dsh-v1', run: vi.fn(async input => {
        expect(await input.tools.execute('memos.prepare', { ...clear, title: '备课', content: '核对教材' })).toMatchObject({ ok: true, value: { saved: true } });
        return ok({ reply: '已保存', status: 'succeeded' as const, sessionRef: `synthetic:${input.taskId}`, checkpoint: null,
          cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 1, synthetic: true } });
      }) } });
    const result = await runner.run({ teacherId: s.teacherId, taskId: received.value.task.id });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, value: { status: 'partial' } });
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(1);
    const reply = await prisma.conversationTurn.findFirstOrThrow({ where: { teacherId: s.teacherId, role: 'assistant' } });
    expect(decryptFieldValue(cipher, reply.content)).toContain('以上内容已保存');
  });
});
