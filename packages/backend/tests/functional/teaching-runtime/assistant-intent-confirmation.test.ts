import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ok, type CommonError, type Result } from '@teacher-platform/contracts';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createActionTokenSigner, createPendingActionService } from '../../../src/features/pending-action/index.js';
import { createWechatAgentLoop } from '../../../src/features/wechat/agent-loop.js';
import { createWechatOutboundSender } from '../../../src/features/wechat/outbound.js';
import { createChannelMessageService } from '../../../src/features/wechat/channel-message-service.js';
import { createWechatConfirmationPresentation } from '../../../src/features/wechat/wechat-confirmation-presentation.js';
import { createWechatConfirmationCommands } from '../../../src/app/teaching-runtime/wechat-confirmation-commands.js';
import { createFieldCipher, decryptFieldValue, decryptJsonFieldValue, encryptFieldValue, encryptJsonFieldValue, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createTeachingTaskRuntimeRunner } from '../../../src/app/teaching-runtime/task-runtime-runner.js';
import type { TeachingRuntimeDriver } from '../../../src/app/teaching-runtime/runtime-driver.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';
import { createCancelPendingActionUseCase } from '../../../src/app/use-cases/cancel-pending-action/index.js';
import { createLessonLedgerService } from '../../../src/features/payments/index.js';
import { intentHash } from '../../../src/app/teaching-runtime/deferred-intent-format.js';
import { createLessonCompletionUseCase } from '../../../src/app/use-cases/lesson-completion/index.js';
import { createCaptureService } from '../../../src/features/capture/index.js';

let database: IsolatedPostgres;
let prisma: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: 'synthetic-intent-confirmation-at-least-32-characters' });
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });

async function setup() {
  const teacherId = `intent-${randomUUID()}`;
  const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
  const created = await tasks.createConversation({ teacherId });
  if (!created.ok) throw new Error('synthetic conversation');
  const conversationId = created.value.id;
  const transaction = (client = prisma) => createConfirmationTransactionPort({ rawPrisma: client, cipher });
  const confirm = (client = prisma) => createConfirmPendingActionUseCase({ actionTokenSigner: signer, transaction: transaction(client) });
  async function send(message: string, name: string, args: unknown, repeat = false) {
    const received = await tasks.receiveMessage({ teacherId, conversationId, clientRequestId: randomUUID(), message });
    if (!received.ok) throw new Error('synthetic message');
    const results: Array<Result<unknown, CommonError>> = [];
    const model = vi.fn(async (input: Parameters<TeachingRuntimeDriver['run']>[0]) => {
      results.push(await input.tools.execute(name, args));
      if (repeat) results.push(await input.tools.execute(name, structuredClone(args)));
      return ok({ reply: '请核对本次意图，尚未写入资料。', status: 'waiting_input' as const,
        sessionRef: `synthetic:${input.taskId}`, checkpoint: null,
        cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: repeat ? 2 : 1, synthetic: true } });
    });
    const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks, actionTokenSigner: signer,
      driver: { availability: 'test', runtimeVersion: 'dsh-v1', run: model } });
    expect(await runner.run({ teacherId, taskId: received.value.task.id })).toMatchObject({ ok: true });
    expect(model).toHaveBeenCalledTimes(1);
    return { results, model, taskId: received.value.task.id };
  }
  async function card() {
    const rows = await prisma.pendingAction.findMany({ where: { teacherId, actionName: 'assistant.intent' } });
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    const token = signer.sign(row.id);
    if (!token.ok) throw new Error('synthetic token');
    return { row, parameters: decryptJsonFieldValue(cipher, row.parameters),
      summary: decryptFieldValue(cipher, row.afterSummary),
      input: { teacherId, pendingActionId: row.id, actionToken: token.value } };
  }
  const counts = () => Promise.all([
    prisma.student.count({ where: { teacherId } }), prisma.payment.count({ where: { teacherId } }),
    prisma.recurrenceRule.count({ where: { teacherId } }), prisma.schedule.count({ where: { teacherId } }),
    prisma.lesson.count({ where: { teacherId } }), prisma.lessonLedgerEntry.count({ where: { teacherId } }),
    prisma.memo.count({ where: { teacherId } }), prisma.studentRecord.count({ where: { teacherId } }),
    prisma.studentSourceRecord.count({ where: { teacherId } }), prisma.changeLog.count({ where: { teacherId } }),
  ]);
  return { teacherId, conversationId, send, card, counts, confirm, transaction };
}

describe('AI write intents defer business execution until an authenticated confirmation', () => {
  it('honors an explicit completion review even when the model requests direct execution or marks the proposal clear', async () => {
    const s = await setup();
    const student = await prisma.student.create({ data: { teacherId: s.teacherId, name: '完课核对合成学生', grade: '高二' } });
    const schedule = await prisma.schedule.create({ data: { teacherId: s.teacherId, studentId: student.id, type: 'lesson',
      title: '完课核对', classFormat: 'one_to_one', scheduledStartTs: new Date('2025-09-18T02:00:00Z'),
      scheduledEndTs: new Date('2025-09-18T03:00:00Z'), status: 'planned',
      participants: { create: { teacherId: s.teacherId, studentId: student.id } } } });
    const message = '完课核对合成学生上完了，扣1课时。请用完课确认卡，先给我核对。';
    const direct = await s.send(message, 'lessons.complete', { lessonId: schedule.id, absentStudents: [] });
    expect(direct.results[0]).toMatchObject({ ok: false, error: { message: expect.stringContaining('要求先核对') } });
    const proposal = await s.send(message, 'lessons.complete.prepare', { scheduleId: schedule.id, intentResolution: 'clear',
      attendance: [{ studentId: student.id, status: 'attended', deductionUnits: 1 }] });
    expect(proposal.results[0]).toMatchObject({ ok: true, value: { saved: false, status: 'pending_confirmation' } });
    expect((await prisma.schedule.findUniqueOrThrow({ where: { id: schedule.id } })).status).toBe('planned');
    const deductions = () => prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_deduction' } });
    expect(await deductions()).toBe(0);
    const card = await s.card();
    const saved = await s.confirm().confirm(card.input);
    expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true, value: { pendingAction: { status: 'consumed' } } });
    expect(await s.confirm().confirm(card.input)).toEqual(saved);
    expect((await prisma.schedule.findUniqueOrThrow({ where: { id: schedule.id } })).status).toBe('completed');
    expect(await deductions()).toBe(1);
  });

  it('waits for the material review before archiving a candidate to a student', async () => {
    const s = await setup();
    const student = await prisma.student.create({ data: { teacherId: s.teacherId, name: encryptFieldValue(cipher, '资料归档合成生'), grade: '高二' } });
    const captureService = createCaptureService({ prisma, cipher });
    const text = '合成课堂观察：已完成动量守恒练习';
    const created = await captureService.createText({ teacherId: s.teacherId, clientRequestId: randomUUID(), text, candidates: [{ text }] });
    if (!created.ok) throw new Error(created.error.message);
    const { id: eventId, candidates: [candidate] } = created.value.capture;
    const readCandidate = () => captureService.get({ teacherId: s.teacherId, eventId });
    const records = () => prisma.studentRecord.count({ where: { teacherId: s.teacherId, studentId: student.id } });
    const sent = await s.send('将这条已选候选归档给资料归档合成生', 'materials.candidates.archive.prepare', {
      eventId, candidateId: candidate!.id, version: 1, studentId: student.id, intentResolution: 'clear',
    }, true);
    expect(sent.results).toHaveLength(2);
    for (const result of sent.results) expect(result).toMatchObject({ ok: true, value: { status: 'pending_confirmation', saved: false } });
    const card = await s.card();
    expect(card.summary).toContain(`原始材料：${text}\n当前候选：${text}`);
    expect(card.summary).toContain('资料归档合成生');
    expect(card.summary).toContain('可见范围：仅教师可见');
    expect(await records()).toBe(0);
    expect(await readCandidate()).toMatchObject({ ok: true, value: { candidate: { version: 1, reviewStatus: 'pending' } } });

    const saved = await s.confirm().confirm(card.input);
    expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
    expect(await s.confirm().confirm(card.input)).toEqual(saved);
    expect(await records()).toBe(1);
    expect(await readCandidate()).toMatchObject({ ok: true, value: { rawText: text,
      candidate: { version: 2, reviewStatus: 'confirmed', confirmedRecord: { studentId: student.id } } } });
  });

  it.each([
    { operation: 'edit', args: { text: '核对后的候选内容' }, reviewStatus: 'pending', updatedText: '核对后的候选内容' },
    { operation: 'defer', args: {}, reviewStatus: 'deferred', updatedText: '合成候选待核对' },
    { operation: 'reject', args: {}, reviewStatus: 'rejected', updatedText: '合成候选待核对' },
  ])('requires a material review before $operation even for a clear request', async ({ operation, args, reviewStatus, updatedText }) => {
    const s = await setup();
    const captureService = createCaptureService({ prisma, cipher });
    const text = '合成候选待核对';
    const created = await captureService.createText({ teacherId: s.teacherId, clientRequestId: randomUUID(), text, candidates: [{ text }] });
    if (!created.ok) throw new Error(created.error.message);
    const { id: eventId, candidates: [candidate] } = created.value.capture;
    const readCandidate = () => captureService.get({ teacherId: s.teacherId, eventId });
    const sent = await s.send('处理已选中的材料候选', `materials.candidates.${operation}.prepare`, {
      eventId, candidateId: candidate!.id, version: 1, intentResolution: 'clear', ...args,
    });
    expect(sent.results[0]).toMatchObject({ ok: true, value: { status: 'pending_confirmation', saved: false } });
    expect(await readCandidate()).toMatchObject({ ok: true, value: { candidate: { payload: { text }, version: 1, reviewStatus: 'pending' } } });
    const card = await s.card();
    expect(card.summary).toContain(`当前候选：${text}`);
    expect(await s.confirm().confirm(card.input)).toMatchObject({ ok: true });
    expect(await readCandidate()).toMatchObject({ ok: true, value: { rawText: text,
      candidate: { payload: { text: updatedText }, version: 2, reviewStatus } } });
  });

  it('shows the actual refund for each student and voids a completed course only after confirmation', async () => {
    const s = await setup();
    const students = await Promise.all(['测试甲', '测试乙'].map(name => prisma.student.create({ data: { teacherId: s.teacherId, name: encryptFieldValue(cipher, name), grade: '高二' } })));
    const schedule = await prisma.schedule.create({ data: { teacherId: s.teacherId, studentId: students[0]!.id, type: 'lesson', title: '测试小班', classFormat: 'small_group', scheduledStartTs: new Date('2032-09-18T02:00:00Z'), scheduledEndTs: new Date('2032-09-18T04:00:00Z'), status: 'planned', participants: { create: students.map(student => ({ teacherId: s.teacherId, studentId: student.id })) } } });
    const completed = await createLessonCompletionUseCase({ getClient: async () => prisma, cipher }).completeLesson({ teacherId: s.teacherId, scheduleId: schedule.id, attendance: students.map((student, index) => ({ studentId: student.id, status: 'attended' as const, deductionUnits: index + 1, expectedBalance: 0 })) });
    expect(completed.ok).toBe(true);
    const sent = await s.send('删除已完成的课程并退回扣掉的课时', 'scheduling.cancel.prepare', { scheduleId: schedule.id, intentResolution: 'clear' });
    expect(sent.results[0]).toMatchObject({ ok: true });
    const card = await s.card();
    expect(card.summary).toContain('测试甲退回 1 课时');
    expect(card.summary).toContain('测试乙退回 2 课时');
    expect((await prisma.schedule.findUniqueOrThrow({ where: { id: schedule.id } })).status).toBe('completed');
    const saved = await s.confirm().confirm(card.input);
    expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
    expect((await prisma.schedule.findUniqueOrThrow({ where: { id: schedule.id } })).status).toBe('cancelled');
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_reversal' } })).toBe(2);
    expect(await s.confirm().confirm(card.input)).toEqual(saved);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_reversal' } })).toBe(2);
  });
  it('rejects a completed-course intent when a balance changes after its refund preview', async () => {
    const s = await setup();
    const student = await prisma.student.create({ data: { teacherId: s.teacherId, name: '合成学生', grade: '高二' } });
    const schedule = await prisma.schedule.create({ data: { teacherId: s.teacherId, studentId: student.id, type: 'lesson', title: '测试课程', classFormat: 'one_to_one', scheduledStartTs: new Date('2032-09-18T02:00:00Z'), scheduledEndTs: new Date('2032-09-18T04:00:00Z'), status: 'planned', participants: { create: [{ teacherId: s.teacherId, studentId: student.id }] } } });
    expect((await createLessonCompletionUseCase({ getClient: async () => prisma, cipher }).completeLesson({ teacherId: s.teacherId, scheduleId: schedule.id, attendance: [{ studentId: student.id, status: 'attended', deductionUnits: 2, expectedBalance: 0 }] })).ok).toBe(true);
    await s.send('删除已完成课程并退课时', 'scheduling.cancel.prepare', { scheduleId: schedule.id, intentResolution: 'clear' });
    const card = await s.card();
    await prisma.payment.create({ data: { teacherId: s.teacherId, studentId: student.id, amount: 100, amountCents: 10000, lessonCount: 1, paidAtTs: new Date() } });
    expect((await s.confirm().confirm(card.input)).ok).toBe(false);
    expect((await prisma.schedule.findUniqueOrThrow({ where: { id: schedule.id } })).status).toBe('completed');
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_reversal' } })).toBe(0);
  });
  it('rejects an older confirmed-intent card that contains no refund preview', async () => {
    const s = await setup();
    const student = await prisma.student.create({ data: { teacherId: s.teacherId, name: '历史卡测试', grade: '高二' } });
    const schedule = await prisma.schedule.create({ data: { teacherId: s.teacherId, studentId: student.id, type: 'lesson', title: '测试课程', classFormat: 'one_to_one', scheduledStartTs: new Date('2032-09-18T02:00:00Z'), scheduledEndTs: new Date('2032-09-18T04:00:00Z'), status: 'planned', participants: { create: [{ teacherId: s.teacherId, studentId: student.id }] } } });
    expect((await createLessonCompletionUseCase({ getClient: async () => prisma, cipher }).completeLesson({ teacherId: s.teacherId, scheduleId: schedule.id, attendance: [{ studentId: student.id, status: 'attended', deductionUnits: 2, expectedBalance: 0 }] })).ok).toBe(true);
    await s.send('删除已完成课程并退课时', 'scheduling.cancel.prepare', { scheduleId: schedule.id, intentResolution: 'clear' });
    const card = await s.card();
    const current = card.parameters as Record<string, unknown>;
    const body = Object.fromEntries(Object.entries(current).filter(([key]) => !['completedVoid', 'planHash'].includes(key)));
    await prisma.pendingAction.update({ where: { id: card.row.id }, data: { parameters: encryptJsonFieldValue(cipher, { ...body, planHash: intentHash(body) }) } });
    expect((await s.confirm().confirm(card.input)).ok).toBe(false);
    expect((await prisma.schedule.findUniqueOrThrow({ where: { id: schedule.id } })).status).toBe('completed');
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: s.teacherId, entryType: 'attendance_reversal' } })).toBe(0);
  });

  it('saves a genuinely delivered draft through bare WeChat confirmation and replays safely across web and WeChat', async () => {
    const s = await setup();
    await prisma.teacherRegistry.create({ data: { id: s.teacherId, email: `${randomUUID()}@example.test`, passwordHash: 'synthetic', displayName: '合成教师' } });
    const externalUser = `wx-${randomUUID()}`;
    const identity = await prisma.channelIdentity.create({ data: { teacherId: s.teacherId, platform: 'wechat', externalUserId: externalUser } });
    await s.send('添加备忘，准备合成讲义', 'memos.prepare', { title: '准备合成讲义', content: '准备合成讲义' });
    const card = await s.card();
    const now = Date.now();
    const requestId = randomUUID();
    await prisma.channelMessage.create({ data: { channel: 'wechat', teacherId: s.teacherId, channelIdentityId: identity.id,
      externalMessageId: requestId, fromExternalUserId: externalUser, contentText: '新增合成学生', status: 'processed', createdAtTs: new Date(now - 3000) } });
    const sender = createWechatOutboundSender({ channelMessageService: createChannelMessageService({ prisma }),
      clock: { now: async () => ok(new Date(now - 2000)) }, adapter: { send: async () => ok({ messageId: randomUUID() }) }, maxTextLength: 100 });
    expect(await sender.sendReply({ teacherId: s.teacherId, channelIdentityId: identity.id, targetExternalUserId: externalUser,
      correlationId: requestId, text: `${card.summary}\n操作附注：确认 ${card.row.id}` })).toMatchObject({ ok: true });
    const pendingActions = createPendingActionService({ prisma, cipher, actionTokenSigner: signer,
      conversationOwner: { getOwnedConversation: async () => ok({ id: s.conversationId, status: 'active' }) } });
    const commands = createWechatConfirmationCommands({ pendingActions, confirmPendingAction: s.confirm(),
      clock: { now: async () => ok(new Date()) }, presentedActionIds: createWechatConfirmationPresentation({ prisma, getClient: async () => prisma, cipher }) });
    const model = vi.fn();
    const loop = createWechatAgentLoop({ agentConverse: { execute: model }, confirmationCommands: commands,
      conversationResolver: { resolveForMessage: async () => ok(s.conversationId) } });
    async function bareConfirm() {
      const externalMessageId = randomUUID();
      await prisma.channelMessage.create({ data: { channel: 'wechat', teacherId: s.teacherId, channelIdentityId: identity.id,
        externalMessageId, fromExternalUserId: externalUser, contentText: '确认', status: 'processing', createdAtTs: new Date() } });
      return loop.execute({ teacherId: s.teacherId, message: { channel: 'wechat', channelIdentityId: identity.id, externalMessageId,
        fromExternalUserId: externalUser, conversationType: 'private', messageType: 'text', text: '确认' } });
    }
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await bareConfirm()).toMatchObject({ ok: true, value: { reply: expect.stringContaining('已确认并完成') } });
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await bareConfirm()).toMatchObject({ ok: true, value: { reply: expect.stringContaining('已确认并完成') } });
    expect(await s.confirm().confirm(card.input)).toMatchObject({ ok: true, value: { pendingAction: { status: 'consumed' } } });
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await commands.confirm({ teacherId: `foreign-${randomUUID()}`, conversationId: s.conversationId, pendingActionId: card.row.id })).toMatchObject({ ok: false });
    expect(model).not.toHaveBeenCalled();
  });
  it('requires an explicit name and permits a student without grade', async () => {
    const s = await setup();
    const rejected = await s.send('输入新学生', 'students.create.prepare', { name: '学生甲' });
    expect(rejected.results[0]).toMatchObject({ ok: false });
    expect(await prisma.student.count({ where: { teacherId: s.teacherId } })).toBe(0);
    const saved = await s.send('新增学生学生甲', 'students.create.prepare', { name: '学生甲' });
    expect(saved.results[0]).toMatchObject({ ok: true, value: { saved: true } });
    expect(await prisma.student.count({ where: { teacherId: s.teacherId } })).toBe(1);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId, status: 'pending' } })).toBe(0);
  });

  it('freezes the displayed memo parameters and rejects cross-account confirmation, then saves exactly once', async () => {
    const s = await setup();
    const args = { title: '准备讲义', content: '为下周复习准备两份讲义' };
    const result = await s.send('添加备忘，准备讲义', 'memos.prepare', args, true);
    expect(result.results).toHaveLength(2);
    for (const item of result.results) expect(item).toMatchObject({ ok: true, value: { status: 'pending_confirmation', saved: false } });
    const card = await s.card();
    const frozen = structuredClone(card.parameters);
    expect(card.summary).toContain(args.title);
    expect(card.summary).toContain(args.content);
    args.title = '后来改动的标题'; args.content = '这些内容没有获确认';
    expect((await s.card()).parameters).toEqual(frozen);
    expect(await s.counts()).toEqual(Array(10).fill(0));
    expect(await s.confirm().confirm({ ...card.input, teacherId: `foreign-${randomUUID()}` })).toMatchObject({ ok: false });
    expect(await s.counts()).toEqual(Array(10).fill(0));
    const saved = await s.confirm().confirm(card.input);
    expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true, value: { pendingAction: { status: 'consumed' } } });
    const memos = await prisma.memo.findMany({ where: { teacherId: s.teacherId } });
    expect(memos).toHaveLength(1);
    expect(decryptFieldValue(cipher, memos[0]!.title)).toBe('准备讲义');
    expect(decryptFieldValue(cipher, memos[0]!.content)).toBe('为下周复习准备两份讲义');
    const after = await s.counts();
    expect(await s.confirm().confirm(card.input)).toEqual(saved);
    expect(await s.counts()).toEqual(after);
    expect(result.model).toHaveBeenCalledTimes(1);
  });

  it('keeps an ordinary teaching record uncommitted until the teacher confirms', async () => {
    const s = await setup();
    const student = await prisma.student.create({ data: { teacherId: s.teacherId, name: '合成记录学生', grade: '高二' } });
    const before = await s.counts();
    const result = await s.send('记录学生教学记录，作业订正有进步', 'students.records.capture.prepare', {
      studentId: student.id, category: 'achievement', summary: '作业订正有进步', sourceText: '作业订正有进步',
    });
    expect(result.results[0]).toMatchObject({ ok: true, value: { status: 'pending_confirmation', saved: false } });
    const card = await s.card();
    expect(await s.counts()).toEqual(before);
    expect(await prisma.conversationTurn.count({ where: { teacherId: s.teacherId, eventKind: 'agent_auto_save_receipt' } })).toBe(0);
    const saved = await s.confirm().confirm(card.input);
    expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
    const records = await prisma.studentRecord.findMany({ where: { teacherId: s.teacherId } });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ studentId: student.id, category: 'achievement' });
    const source = await prisma.studentSourceRecord.findUniqueOrThrow({ where: { id: records[0]!.sourceRecordId! } });
    expect(decryptFieldValue(cipher, source.rawText!)).toBe('作业订正有进步');
    const after = await s.counts();
    expect(await s.confirm().confirm(card.input)).toEqual(saved);
    expect(await s.counts()).toEqual(after);
  });

  // The deterministic driver selects the record tool. These cases verify the
  // platform's admission/confirmation/persistence, not a live model's routing.
  it.each([true, false])('saves a free classroom note with an unknown peer and no course times (explicit source=%s)', async explicitSource => {
    const s = await setup();
    const student = await prisma.student.create({ data: { teacherId: s.teacherId, name: '合成观察学生', grade: '高二' } });
    const original = '给合成观察学生记一下：今天上课讨论了弹簧的临界条件。\n和另一位姓名未知的同学一起判断接触力是否为零；他能说明理由，但还需要检查临界状态两侧。';
    const ledger = createLessonLedgerService({ getClient: async () => prisma, cipher });
    const balance = () => ledger.calculateBalance({ teacherId: s.teacherId, studentId: student.id });
    expect(await balance()).toMatchObject({ ok: true, value: { remaining: 0 } });
    const before = await s.counts();
    const result = await s.send(original, 'students.records.capture.prepare', {
      studentId: student.id, ...(explicitSource ? { sourceText: original } : {}),
    }, true);
    const definitions = result.model.mock.calls[0]![0].tools.definitions;
    expect(definitions.map(tool => tool.name)).toEqual(expect.arrayContaining([
      'students.get', 'students.records.capture.prepare', 'memos.prepare', 'scheduling.prepare', 'lessons.backfillComplete.prepare',
    ]));
    const recordPurpose = definitions.find(tool => tool.name === 'students.records.capture.prepare')!.description;
    expect(recordPurpose).toContain('学生档案下保存自由文字');
    expect(recordPurpose).toContain('不需要上课起止时间或其他同班学生姓名');
    expect(recordPurpose).toContain('不创建课表、出勤或扣课流水');
    for (const item of result.results) expect(item).toMatchObject({ ok: true, value: { status: 'pending_confirmation', saved: false } });
    const card = await s.card();
    expect(card.parameters).toMatchObject({ toolName: 'students.records.capture.prepare', args: {
      studentId: student.id, category: 'general_note', summary: original, sourceText: original,
    } });
    expect(card.summary).toContain(original);
    expect(card.parameters).not.toHaveProperty('args.occurredAt');
    expect(card.parameters).not.toHaveProperty('args.start');
    expect(card.parameters).not.toHaveProperty('args.end');
    expect(await s.counts()).toEqual(before);
    expect(await balance()).toMatchObject({ ok: true, value: { remaining: 0 } });

    const confirmed = await s.confirm().confirm(card.input);
    expect(confirmed, JSON.stringify(confirmed)).toMatchObject({ ok: true, value: { pendingAction: { status: 'consumed' } } });
    const records = await prisma.studentRecord.findMany({ where: { teacherId: s.teacherId, studentId: student.id } });
    expect(records).toHaveLength(1);
    const record = records[0]!;
    expect(record).toMatchObject({ category: 'general_note', reviewStatus: 'confirmed', visibility: 'internal_only', occurredAtTs: expect.any(Date) });
    expect(decryptFieldValue(cipher, record.summary)).toBe(original);
    const source = await prisma.studentSourceRecord.findUniqueOrThrow({ where: { id: record.sourceRecordId! } });
    expect(source).toMatchObject({ teacherId: s.teacherId, studentId: student.id, sourceType: 'agent_text' });
    expect(decryptFieldValue(cipher, source.rawText!)).toBe(original);
    expect(record.summary).toMatch(/^enc:v1:/); expect(source.rawText).toMatch(/^enc:v1:/);
    const after = await s.counts();
    // Existing student only; no purchase, recurrence, schedule, lesson, ledger or memo.
    expect(after.slice(0, 7)).toEqual(before.slice(0, 7));
    expect(after[7]).toBe(before[7]! + 1); expect(after[8]).toBe(before[8]! + 1);
    expect(await balance()).toMatchObject({ ok: true, value: { remaining: 0 } });
    expect(await s.confirm().confirm(card.input)).toEqual(confirmed);
    expect(await s.counts()).toEqual(after);
    expect(result.model).toHaveBeenCalledTimes(1);
  });

  it('rejects an unauthorized attendance draft and permits a later classroom record', async () => {
    const s = await setup();
    const student = await prisma.student.create({ data: { teacherId: s.teacherId, name: '合成纠正学生', grade: '高一' } });
    const before = await s.counts();
    // Deliberately simulate a wrong tool choice. No real model understanding is asserted.
    const mistaken = await s.send('今天课上合成纠正学生讨论了弹簧临界问题，和另一位同学有不同判断。',
      'lessons.backfillComplete.prepare', { studentId: student.id });
    expect(mistaken.results[0]).toMatchObject({ ok: false });
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(0);
    const correctedText = '不是补录课时，也不要记出勤或扣课，只给合成纠正学生存课堂备忘：\n弹簧临界问题需要先判断接触条件；另一位同学的姓名不清楚。';
    const correction = await s.send(correctedText, 'students.records.capture.prepare', { studentId: student.id });
    const prepared = correction.results[0];
    expect(prepared).toMatchObject({ ok: true, value: { status: 'pending_confirmation', saved: false } });
    if (!prepared.ok) throw new Error(JSON.stringify(prepared.error));
    const pendingActionId = (prepared.value as { pendingActionId: string }).pendingActionId;
    const current = await prisma.pendingAction.findUniqueOrThrow({ where: { id: pendingActionId } });
    expect(decryptJsonFieldValue(cipher, current.parameters)).toMatchObject({ toolName: 'students.records.capture.prepare', args: {
      studentId: student.id, category: 'general_note', summary: correctedText, sourceText: correctedText,
    } });
    expect(await s.counts()).toEqual(before);
    const token = signer.sign(current.id); if (!token.ok) throw new Error('synthetic correction token');
    const input = { teacherId: s.teacherId, pendingActionId: current.id, actionToken: token.value };
    const saved = await s.confirm().confirm(input); expect(saved).toMatchObject({ ok: true });
    const record = await prisma.studentRecord.findFirstOrThrow({ where: { teacherId: s.teacherId, studentId: student.id } });
    expect(record).toMatchObject({ category: 'general_note', visibility: 'internal_only' });
    expect(decryptFieldValue(cipher, record.summary)).toBe(correctedText);
    const source = await prisma.studentSourceRecord.findUniqueOrThrow({ where: { id: record.sourceRecordId! } });
    expect(decryptFieldValue(cipher, source.rawText!)).toBe(correctedText);
    const after = await s.counts();
    expect(after.slice(0, 7)).toEqual(before.slice(0, 7));
    expect(after[7]).toBe(before[7]! + 1); expect(after[8]).toBe(before[8]! + 1);
    expect(await createLessonLedgerService({ getClient: async () => prisma, cipher }).calculateBalance({ teacherId: s.teacherId, studentId: student.id }))
      .toMatchObject({ ok: true, value: { remaining: 0 } });
    expect(await s.confirm().confirm(input)).toEqual(saved);
    expect(await s.counts()).toEqual(after);
  });

  it('defers an existing student update and checks target ownership when executing the approved intent', async () => {
    const s = await setup();
    const student = await prisma.student.create({ data: { teacherId: s.teacherId, name: '合成待修改', grade: '高二' } });
    const before = await prisma.student.findUniqueOrThrow({ where: { id: student.id } });
    const result = await s.send('把这个学生改为高三', 'students.updateProfile.prepare', {
      studentId: student.id, changes: { grade: '高三' },
    });
    expect(result.results[0]).toMatchObject({ ok: true, value: { saved: false, status: 'pending_confirmation' } });
    expect(await prisma.student.findUnique({ where: { id: student.id } })).toEqual(before);
    const card = await s.card();
    expect(await s.confirm().confirm(card.input)).toMatchObject({ ok: true });
    expect(await prisma.student.findUnique({ where: { id: student.id } })).toMatchObject({ grade: '高三' });
    const foreign = await setup();
    const unauthorized = await foreign.send('把这个学生改为高一', 'students.updateProfile.prepare', {
      studentId: student.id, changes: { grade: '高一' },
    });
    expect(unauthorized.results[0]).toMatchObject({ ok: true, value: { saved: false, status: 'pending_confirmation' } });
    const denied = await foreign.card();
    expect(await foreign.confirm().confirm(denied.input)).toMatchObject({ ok: false });
    expect(await prisma.student.findUnique({ where: { id: student.id } })).toMatchObject({ teacherId: s.teacherId, grade: '高三' });
    expect(await foreign.counts()).toEqual(Array(10).fill(0));
  });

  it('rolls back the parent, generated child and all business writes when the final receipt fails', async () => {
    const s = await setup();
    await s.send('添加备忘，准备讲义', 'memos.prepare', { title: '事务回滚', content: '合成回滚验证' });
    const card = await s.card();
    const original = { parameters: card.row.parameters, summary: card.row.afterSummary };
    const broken = prisma.$extends({ query: { conversationTurn: { async create({ args, query }) {
      if (args.data.eventKind === 'pending_action_confirmation_result') throw new Error('synthetic final receipt failure');
      return query(args);
    } } } }) as unknown as PrismaClient;
    expect(await s.confirm(broken).confirm(card.input)).toMatchObject({ ok: false });
    expect(await s.counts()).toEqual(Array(10).fill(0));
    const rows = await prisma.pendingAction.findMany({ where: { teacherId: s.teacherId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: card.row.id, status: 'pending', parameters: original.parameters, afterSummary: original.summary });
    expect(await s.confirm().confirm(card.input)).toMatchObject({ ok: true });
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(1);
  });

  it('serializes concurrent confirmations and refuses cancelled or expired intents', async () => {
    const s = await setup();
    await s.send('添加备忘', 'memos.prepare', { title: '并发确认', content: '只保存一次' });
    const card = await s.card();
    const results = await Promise.all([s.confirm().confirm(card.input), s.confirm().confirm(card.input)]);
    for (const result of results) expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(results[1]).toEqual(results[0]);
    expect(await prisma.memo.count({ where: { teacherId: s.teacherId } })).toBe(1);
    for (const status of ['cancelled', 'expired']) {
      const other = await setup();
      await other.send('添加备忘', 'memos.prepare', { title: '不可执行', content: status });
      const blocked = await other.card();
      if (status === 'cancelled') {
        expect(await createCancelPendingActionUseCase({ transaction: other.transaction() }).cancel(blocked.input)).toMatchObject({ ok: true });
      } else await prisma.pendingAction.update({ where: { id: blocked.row.id }, data: { expiresAtTs: new Date('2000-01-01') } });
      expect(await other.confirm().confirm(blocked.input)).toMatchObject({ ok: false });
      expect(await other.counts()).toEqual(Array(10).fill(0));
    }
  });

  it('answers a pure read without creating a confirmation or modifying business data', async () => {
    const s = await setup();
    const result = await s.send('查询学生名单', 'students.list', {});
    expect(result.results[0]).toMatchObject({ ok: true });
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await s.counts()).toEqual(Array(10).fill(0));
  });
});
