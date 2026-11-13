import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { err, internalError, notFound, ok } from '@teacher-platform/contracts';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createFieldCipher, loadEncryptionKey, encryptJsonFieldValue, decryptFieldValue, decryptJsonFieldValue } from '../../../src/shared/field-encryption/index.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createLessonLedgerService, createPaymentService } from '../../../src/features/payments/index.js';
import { createToolRegistry } from '../../../src/shared/tool-registry/tool-registry.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';
import { registerStudentIntakeProposal } from '../../../src/app/teaching-runtime/student-intake-proposal.js';
import { createStudentIntakeExecutor } from '../../../src/app/teaching-runtime/student-intake-executor.js';
import { parseStudentIntake, studentIntakeIntent, validateStudentIntakeAuthorization, type StudentIntakeAuthorization } from '../../../src/app/teaching-runtime/student-intake-parser.js';
import { assessTeachingRequest, scopedTeachingTools } from '../../../src/app/teaching-runtime/teaching-request-policy.js';
import { registerTeachingProposals } from '../../../src/app/teaching-runtime/teaching-proposals.js';
import { parseHostRequest } from '../../../../../scripts/dsh-teaching-host.js';

let database: IsolatedPostgres;
let prisma: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: 'synthetic-intake-secret-at-least-32-characters' });
const now = new Date('2026-10-03T12:00:00Z');
const grant: StudentIntakeAuthorization = { students: [{ name: '小a', grade: '高二' }, { name: '小吧', grade: '高二' }],
  writes: ['students.create.prepare', 'payments.create.prepare', 'scheduling.prepare', 'lessons.backfillGroupComplete.prepare'] };
const request = () => ({ students: [{ key: 'a', name: '小a', grade: '高二', payment: { paidAt: '2020-09-01T00:00:00+08:00', amount: 2600, units: 10 } },
  { key: 'b', name: '小吧', grade: '高二', payment: { paidAt: '2020-09-01T00:00:00+08:00', amount: 3900, units: 15 } }],
  weeklySchedule: { weekdays: [6], start: '14:00', end: '16:00', startDate: '2099-09-05', participants: ['a', 'b'] },
  historySessions: ['2020-09-05', '2020-09-12', '2020-09-19'].map((day, i) => ({ day, start: '14:00', end: '16:00',
    attendances: [{ studentKey: 'a', status: 'attended' }, ...(i ? [{ studentKey: 'b', status: 'attended' }] : [])] })) });
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });

async function setup(authorization: StudentIntakeAuthorization | undefined = grant, fullRegistration = false) {
  const teacherId = `intake-${randomUUID()}`;
  const conversation = await createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' }).createConversation({ teacherId });
  if (!conversation.ok) throw new Error('conversation');
  const registry = createToolRegistry();
  const register = fullRegistration ? registerTeachingProposals : registerStudentIntakeProposal;
  register(registry, { getClient: async () => prisma, teacherId, conversationId: conversation.value.id, signer, cipher, intakeAuthorization: authorization });
  const prepare = (args: unknown = request()) => registry.execute('students.intake.prepare', args, { teacherId });
  const preparedInput = async (args?: unknown) => {
    const result = await prepare(args); if (!result.ok) throw new Error(JSON.stringify(result.error));
    const pendingActionId = (result.value as { pendingActionId: string }).pendingActionId;
    const token = signer.sign(pendingActionId); if (!token.ok) throw new Error('token');
    return { teacherId, pendingActionId, actionToken: token.value };
  };
  const confirm = (failAfter = false) => createConfirmPendingActionUseCase({ actionTokenSigner: signer,
    transaction: createConfirmationTransactionPort({ rawPrisma: prisma, cipher, registryFactory: tx => ({ get(name) {
      if (name !== 'students.intake') return err(notFound('unknown'));
      const executor = createStudentIntakeExecutor(tx, cipher);
      return ok({ async execute(input) { const result = await executor.execute(input); return result.ok && failAfter ? err(internalError('synthetic final failure')) : result; } });
    } }) }),
  });
  const counts = async () => {
    const where = { teacherId };
    return Promise.all([prisma.student.count({ where }), prisma.payment.count({ where }), prisma.recurrenceRule.count({ where }),
      prisma.schedule.count({ where }), prisma.lesson.count({ where }), prisma.lessonLedgerEntry.count({ where }), prisma.scheduleCompletionSnapshot.count({ where }),
      prisma.schedulingWebMutationReceipt.count({ where }), prisma.changeLog.count({ where }), prisma.conversationTurn.count({ where: { teacherId, eventKind: 'pending_action_confirmation_result' } })]);
  };
  return { teacherId, conversationId: conversation.value.id, registry, prepare, preparedInput, confirm, counts };
}

describe('one atomic student intake confirmation', () => {
  it('carries a missing-grade reply into one Sunday student-intake card without saving before confirmation', async () => {
    const original = '添加一个学生名字叫陈知行，每周天早上8点到10点上课';
    const clarification = assessTeachingRequest(original);
    expect(clarification.reply).toContain('陈知行的年级');
    expect(clarification.reply).not.toMatch(/工具|权限|能力|不支持/);
    expect(clarification.writes).toEqual([]);
    expect(clarification.intakeAuthorization).toBeUndefined();
    const history = [{ role: 'user' as const, content: original }, { role: 'assistant' as const, content: clarification.reply! }];
    const policy = assessTeachingRequest('高一', history);
    expect(policy.writes).toEqual(['students.intake.prepare']);
    expect(policy.autoSaveWrites).toBeUndefined();
    expect(policy.intakeAuthorization).toEqual({ students: [{ name: '陈知行', grade: '高一' }],
      writes: ['students.create.prepare', 'scheduling.prepare'] });
    const s = await setup(policy.intakeAuthorization!, true);
    expect(await s.counts()).toEqual(Array(10).fill(0));
    const names = scopedTeachingTools(s.registry.list().map(tool => tool.name), policy);
    expect(names).toContain('students.intake.prepare'); expect(names).not.toContain('scheduling.prepare');
    const host = parseHostRequest({ sessionId: 'synthetic-grade', executionId: 'synthetic-grade-execution', sessionRoot: process.cwd(), resume: false,
      message: '高一', history, model: 'synthetic-only', budget: { model: 'synthetic-only', version: 1, maxInputTokens: 50000, maxOutputTokens: 1000 },
      tools: s.registry.list().filter(tool => names.includes(tool.name)) });
    expect(host.tools.map(tool => tool.name)).toContain('students.intake.prepare');
    const proposal = { students: [{ key: 'first', name: '陈知行', grade: '高一' }],
      weeklySchedule: { weekdays: [7], start: '08:00', end: '10:00', startDate: '2099-09-06', participants: ['first'], format: '一对一' } };
    const input = await s.preparedInput(proposal);
    expect(await s.counts()).toEqual(Array(10).fill(0));
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(1);
    const pending = await prisma.pendingAction.findUniqueOrThrow({ where: { id: input.pendingActionId } });
    expect(decryptFieldValue(cipher, pending.afterSummary)).toContain('陈知行');
    const saved = await s.confirm().confirm(input); expect(saved.ok, JSON.stringify(saved)).toBe(true);
    const students = await prisma.student.findMany({ where: { teacherId: s.teacherId } });
    expect(students).toHaveLength(1); expect(students[0]).toMatchObject({ name: '陈知行', grade: '高一' });
    const rules = await prisma.recurrenceRule.findMany({ where: { teacherId: s.teacherId }, include: { participants: true } });
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ weekdays: [7], startTime: '08:00', endTime: '10:00', classFormat: 'one_to_one', enabled: true });
    expect(rules[0]!.participants.map(row => row.studentId)).toEqual([students[0]!.id]);
    const counts = await s.counts(); expect(await s.confirm().confirm(input)).toEqual(saved); expect(await s.counts()).toEqual(counts);
    expect(await s.prepare(proposal)).toMatchObject({ ok: true, value: { status: 'already_saved', saved: true } });
  });
  it('carries the exact ordinal-student request through explanation, scoped host, atomic card confirmation and replay', async () => {
    const original = '添加第一个学生，测试生，每周日上午十到十二上课，高三学生。';
    const explanation = '刚才为什么没有直接生成确认卡，是平台限制吗';
    const history = [{ role: 'user' as const, content: original }, { role: 'assistant' as const, content: '未生成确认卡。' },
      { role: 'user' as const, content: explanation }, { role: 'assistant' as const, content: '请重试原安排。' }];
    expect(assessTeachingRequest(explanation, history.slice(0, 2)).writes).toEqual([]);
    const policy = assessTeachingRequest('建档排课', history);
    expect(policy.intakeAuthorization).toEqual(assessTeachingRequest(original).intakeAuthorization);
    expect(policy.intakeAuthorization).toBeDefined();
    const s = await setup(policy.intakeAuthorization!, true);
    const names = scopedTeachingTools(s.registry.list().map(tool => tool.name), policy);
    expect(names).toContain('students.intake.prepare'); expect(names).not.toContain('students.create');
    const host = parseHostRequest({ sessionId: 'synthetic-intake', executionId: 'synthetic-intake-execution', sessionRoot: process.cwd(), resume: false,
      message: '建档排课', history, model: 'synthetic-only', budget: { model: 'synthetic-only', version: 1, maxInputTokens: 50000, maxOutputTokens: 1000 },
      tools: s.registry.list().filter(tool => names.includes(tool.name)) });
    expect(host.tools.map(tool => tool.name)).toContain('students.intake.prepare');
    const proposal = { students: [{ key: 'first', name: '测试生', grade: '高三' }],
      weeklySchedule: { weekdays: [7], start: '10:00', end: '12:00', startDate: '2099-09-06', participants: ['first'] } };
    const input = await s.preparedInput(proposal);
    expect(await s.counts()).toEqual(Array(10).fill(0));
    const saved = await s.confirm().confirm(input); expect(saved.ok, JSON.stringify(saved)).toBe(true);
    const students = await prisma.student.findMany({ where: { teacherId: s.teacherId } });
    expect(students).toHaveLength(1); expect(students[0]).toMatchObject({ name: '测试生', grade: '高三' });
    const rules = await prisma.recurrenceRule.findMany({ where: { teacherId: s.teacherId }, include: { participants: true } });
    expect(rules).toHaveLength(1); expect(rules[0]).toMatchObject({ weekdays: [7], startTime: '10:00', endTime: '12:00', enabled: true });
    expect(rules[0]!.participants.map(row => row.studentId)).toEqual([students[0]!.id]);
    const counts = await s.counts(); expect(await s.confirm().confirm(input)).toEqual(saved); expect(await s.counts()).toEqual(counts);
    expect(await s.prepare(proposal)).toMatchObject({ ok: true, value: { status: 'already_saved', saved: true } });
  });
  it('prepares one card with zero business writes, confirms 3 shared courses/5 deductions and reads 7/13, then replays unchanged', async () => {
    const s = await setup(); const input = await s.preparedInput();
    expect(await s.counts()).toEqual(Array(10).fill(0));
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(1);
    const saved = await s.confirm().confirm(input); expect(saved.ok, JSON.stringify(saved)).toBe(true);
    expect(saved.ok && saved.value.result.summary).toContain('剩余7次'); expect(saved.ok && saved.value.result.summary).toContain('剩余13次');
    const students = await prisma.student.findMany({ where: { teacherId: s.teacherId }, orderBy: { name: 'asc' } });
    const ledger = createLessonLedgerService({ getClient: async () => prisma, cipher });
    const balances = await Promise.all(students.map(st => ledger.calculateBalance({ teacherId: s.teacherId, studentId: st.id })));
    expect(balances).toMatchObject([{ ok: true, value: { purchased: 10, attended: 3, remaining: 7 } }, { ok: true, value: { purchased: 15, attended: 2, remaining: 13 } }]);
    const counts = await s.counts(); expect(counts.slice(0, 7)).toEqual([2, 2, 1, 3, 5, 7, 5]); expect(counts[9]).toBe(1);
    expect(await prisma.lesson.count({ where: { teacherId: s.teacherId, status: 'absent' } })).toBe(0);
    const first = await prisma.schedule.findFirstOrThrow({ where: { teacherId: s.teacherId }, orderBy: { scheduledStartTs: 'asc' }, include: { participants: true } });
    expect(first.participants.map(p => p.studentId)).toEqual([students[0]!.id]);
    expect(first.classFormat).toBe('small_group');
    expect(await s.confirm().confirm(input)).toEqual(saved); expect(await s.counts()).toEqual(counts);
  });

  it.each([false, true])('carries natural dates, exclusions and price correction through one card and difference-only readback: existing=%s', async existing => {
    const original = '添加六个学生甲、乙、林黎、林梨、丙、丁，前两人是高一物理，周六10-12；其中第二人2026年9月20日缴10次，每次300元，历史上过五次：2026年9月第二、第四个周六及10月1/3/5日10-12。另四人高三物理，周日14-16。';
    const exclusions = '林黎和林梨是同一个人的两个写法，林黎和甲都不处理，继续';
    const correction = '补充，第二人每次260元，不是300元，继续';
    const conversationHistory = [{ role: 'user' as const, content: original }, { role: 'assistant' as const, content: '我猜甲才是第二人，两个同音名字是不同学生。' },
      { role: 'user' as const, content: exclusions }, ...Array.from({ length: 10 }, () => ({ role: 'user' as const, content: '继续刚才全部事项' }))];
    const policy = assessTeachingRequest(correction, conversationHistory);
    expect(policy.writes).toEqual(['students.intake.prepare']);
    expect(policy.intakeAuthorization?.students).toEqual([{ name: '乙', grade: '高一', unitPriceCents: 26_000 }, { name: '丙', grade: '高三' }, { name: '丁', grade: '高三' }]);
    const s = await setup(policy.intakeAuthorization, true);
    const names = scopedTeachingTools(s.registry.list().map(tool => tool.name), policy);
    expect(names).toContain('students.intake.prepare'); expect(names).not.toContain('students.create');
    expect(parseHostRequest({ sessionId: `synthetic-natural-${existing}`, executionId: 'synthetic-natural', sessionRoot: process.cwd(), resume: false,
      message: correction, history: conversationHistory, model: 'synthetic-only', budget: { model: 'synthetic-only', version: 1, maxInputTokens: 50000, maxOutputTokens: 1000 },
      tools: s.registry.list().filter(tool => names.includes(tool.name)) }).tools.map(tool => tool.name)).toContain('students.intake.prepare');
    let priorStudentId: string | undefined;
    if (existing) {
      const priorPolicy = assessTeachingRequest('添加学生乙，高一，乙2026年9月20日缴2600元购买10次，每次200元，乙上过两次课，2026年9月12日和26日10-12');
      const registry = createToolRegistry();
      registerStudentIntakeProposal(registry, { getClient: async () => prisma, teacherId: s.teacherId, conversationId: s.conversationId, signer, cipher,
        intakeAuthorization: priorPolicy.intakeAuthorization });
      const prepared = await registry.execute('students.intake.prepare', { students: [{ key: 'two', name: '乙', grade: '高一', unitPriceCents: 20_000,
        payment: { paidAt: '2026-09-20T00:00:00+08:00', amount: 2600, units: 10 } }], historyFormat: '小班', historySessions: ['2026-09-12', '2026-09-26'].map(day => ({ day, start: '10:00', end: '12:00',
        attendances: [{ studentKey: 'two', status: 'attended' }] })) }, { teacherId: s.teacherId });
      expect(prepared.ok, JSON.stringify(prepared)).toBe(true); if (!prepared.ok) return;
      const pendingActionId = (prepared.value as { pendingActionId: string }).pendingActionId;
      const token = signer.sign(pendingActionId); if (!token.ok) throw new Error('synthetic token');
      expect((await s.confirm().confirm({ teacherId: s.teacherId, pendingActionId, actionToken: token.value })).ok).toBe(true);
      priorStudentId = (await prisma.student.findFirstOrThrow({ where: { teacherId: s.teacherId, name: '乙' } })).id;
      policy.intakeAuthorization!.students.find(student => student.name === '乙')!.studentId = priorStudentId;
    }
    const raw = { students: [
      { key: 'two', name: '乙', grade: '高一', ...(priorStudentId ? { studentId: priorStudentId } : {}), unitPriceCents: 26_000, payment: { paidAt: '2026-09-20T00:00:00+08:00', amount: 2600, units: 10 } },
      { key: 'three', name: '丙', grade: '高三' }, { key: 'four', name: '丁', grade: '高三' },
    ], weeklySchedules: [
      { weekdays: [6], start: '10:00', end: '12:00', participants: ['two'], format: '小班' as const },
      { weekdays: [7], start: '14:00', end: '16:00', participants: ['three', 'four'], format: '小班' as const },
    ], historyFormat: '小班' as const, historySessions: ['2026-09-12', '2026-09-26', '2026-10-01', '2026-10-03', '2026-10-05'].map(day => ({
      day, start: '10:00', end: '12:00', attendances: [{ studentKey: 'two', status: 'attended' as const }],
    })) };
    const beforePrepare = await s.counts();
    const input = await s.preparedInput(raw);
    const pending = await prisma.pendingAction.findUniqueOrThrow({ where: { id: input.pendingActionId } });
    const afterSummary = decryptFieldValue(cipher, pending.afterSummary);
    expect(afterSummary).toContain('单价 ¥260/节');
    expect(afterSummary).toContain(`${existing ? '已入账' : '缴费'} 2600 元 / 10 次`);
    expect(afterSummary).toContain(`剩余 ${existing ? 8 : 0} → 5 次`);
    expect(afterSummary).not.toMatch(/甲|林黎|林梨|300|2099/);
    expect(afterSummary.match(/周课/g)).toHaveLength(2);
    expect(await s.counts()).toEqual(beforePrepare);
    const saved = await s.confirm().confirm(input); expect(saved.ok, JSON.stringify(saved)).toBe(true);
    const students = await prisma.student.findMany({ where: { teacherId: s.teacherId }, orderBy: { name: 'asc' } });
    const second = students.find(student => student.name === '乙')!;
    expect(second.unitPriceCents).toBe(26_000);
    expect(await prisma.payment.findMany({ where: { teacherId: s.teacherId } })).toMatchObject([{ studentId: second.id, amount: 2600, lessonCount: 10 }]);
    expect(await prisma.recurrenceRule.count({ where: { teacherId: s.teacherId } })).toBe(2);
    const rules = await prisma.recurrenceRule.findMany({ where: { teacherId: s.teacherId }, include: { participants: { include: { student: true } } } });
    expect(rules.map(rule => rule.participants.map(participant => participant.student.name).sort().join('|')).sort()).toEqual(['丁|丙', '乙']);
    expect(students.map(student => student.name).sort()).toEqual(['丁', '丙', '乙']);
    const history = await prisma.lesson.findMany({ where: { teacherId: s.teacherId }, orderBy: { dateTs: 'asc' },
      select: { studentId: true, status: true, dateTs: true, lessonFeeCents: true, feeSnapshotAtTs: true } });
    expect(history.map(lesson => lesson.dateTs.toISOString())).toEqual([
      '2026-09-12T02:00:00.000Z', '2026-09-26T02:00:00.000Z', '2026-10-01T02:00:00.000Z',
      '2026-10-03T02:00:00.000Z', '2026-10-05T02:00:00.000Z',
    ]);
    expect(history.every(lesson => lesson.studentId === second.id && lesson.status === 'attended')).toBe(true);
    expect(history.map(lesson => lesson.lessonFeeCents)).toEqual(existing ? [20_000, 20_000, 26_000, 26_000, 26_000] : Array(5).fill(26_000));
    expect(history.every(lesson => lesson.feeSnapshotAtTs instanceof Date)).toBe(true);
    expect(await createLessonLedgerService({ getClient: async () => prisma, cipher }).calculateBalance({ teacherId: s.teacherId, studentId: second.id }))
      .toMatchObject({ ok: true, value: { purchased: 10, attended: 5, remaining: 5 } });
    const counts = await s.counts(); expect(await s.confirm().confirm(input)).toEqual(saved); expect(await s.counts()).toEqual(counts);
  });

  it('rejects overlapping weekly groups in one intake before creating a confirmation card', async () => {
    const authorization: StudentIntakeAuthorization = { students: [
      { name: '甲', grade: '高一' }, { name: '乙', grade: '高一' }, { name: '丙', grade: '高三' }, { name: '丁', grade: '高三' },
    ], writes: ['students.create.prepare', 'scheduling.prepare'] };
    const s = await setup(authorization);
    const result = await s.prepare({ students: authorization.students.map((student, index) => ({
      key: `student-${index}`, name: student.name, grade: student.grade,
    })), weeklySchedules: [
      { weekdays: [6], start: '10:00', end: '12:00', startDate: '2099-09-05', participants: ['student-0', 'student-1'], format: '小班' },
      { weekdays: [6], start: '11:00', end: '13:00', startDate: '2099-09-05', participants: ['student-2', 'student-3'], format: '小班' },
    ] });
    expect(result.ok).toBe(false);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await s.counts()).toEqual(Array(10).fill(0));
  });

  it('rolls back an explicit unit-price update together with the intake writes after a late failure', async () => {
    const authorization: StudentIntakeAuthorization = { students: [
      { name: '小a', grade: '高二', unitPriceCents: 26_000 }, { name: '小吧', grade: '高二' },
    ], writes: ['students.create.prepare', 'students.unitPrice.prepare', 'payments.create.prepare', 'scheduling.prepare', 'lessons.backfillGroupComplete.prepare'] };
    const s = await setup(authorization);
    const existing = await prisma.student.create({ data: { teacherId: s.teacherId, name: '小a', grade: '高二' } });
    authorization.students[0]!.studentId = existing.id;
    const raw = request();
    raw.students[0] = { ...raw.students[0]!, studentId: existing.id, unitPriceCents: 26_000 };
    const input = await s.preparedInput(raw);
    const before = await s.counts();

    expect((await s.confirm(true).confirm(input)).ok).toBe(false);
    expect(await s.counts()).toEqual(before);
    expect(await prisma.student.findFirstOrThrow({ where: { id: existing.id, teacherId: s.teacherId }, select: { unitPriceCents: true } }))
      .toEqual({ unitPriceCents: null });
    expect(await prisma.pendingAction.findUnique({ where: { id: input.pendingActionId } })).toMatchObject({ status: 'pending' });

    expect((await s.confirm().confirm(input)).ok).toBe(true);
    expect(await prisma.student.findFirstOrThrow({ where: { id: existing.id, teacherId: s.teacherId }, select: { unitPriceCents: true } }))
      .toEqual({ unitPriceCents: 26_000 });
    expect((await s.counts()).slice(0, 7)).toEqual([2, 2, 1, 3, 5, 7, 5]);
  });

  it('allows confirmed historical attendance to create a negative lesson balance', async () => {
    const authorization: StudentIntakeAuthorization = { students: [{ name: '欠课测试生', grade: '高一' }], writes: ['students.create.prepare', 'lessons.backfillGroupComplete.prepare'] };
    const s = await setup(authorization);
    const input = await s.preparedInput({ students: [{ key: 's', name: '欠课测试生', grade: '高一' }], historySessions: [
      { day: '2026-09-12', start: '10:00', end: '11:00', attendances: [{ studentKey: 's', status: 'attended' }] },
    ] });
    const saved = await s.confirm().confirm(input); expect(saved.ok, JSON.stringify(saved)).toBe(true);
    const student = await prisma.student.findFirstOrThrow({ where: { teacherId: s.teacherId } });
    expect(await createLessonLedgerService({ getClient: async () => prisma, cipher }).calculateBalance({ teacherId: s.teacherId, studentId: student.id }))
      .toMatchObject({ ok: true, value: { purchased: 0, attended: 1, remaining: -1 } });
    expect(await prisma.scheduleCompletionSnapshot.findFirst({ where: { teacherId: s.teacherId } })).toMatchObject({ balanceBefore: 0, balanceAfter: -1 });
    const counts = await s.counts(); expect(await s.confirm().confirm(input)).toEqual(saved); expect(await s.counts()).toEqual(counts);
  });

  it('canonicalizes keys, ordering and discovered IDs for both pending and consumed intent replay', async () => {
    const authorization = structuredClone(grant);
    const s = await setup(authorization); const original = request(); const input = await s.preparedInput(original);
    const renamed = { ...original, students: [...original.students].reverse().map(st => ({ ...st, key: st.name })),
      weeklySchedule: { ...original.weeklySchedule, participants: ['小吧', '小a'] },
      historySessions: original.historySessions.map(row => ({ ...row, attendances: [...row.attendances].reverse().map(a => ({ ...a, studentKey: a.studentKey === 'a' ? '小a' : '小吧' })) })) };
    expect(await s.prepare(renamed)).toMatchObject({ ok: true, value: { pendingActionId: input.pendingActionId, saved: false } });
    expect((await s.confirm().confirm(input)).ok).toBe(true);
    const students = await prisma.student.findMany({ where: { teacherId: s.teacherId } });
    const withIds = { ...renamed, students: renamed.students.map(st => ({ ...st, studentId: students.find(r => r.name === st.name)!.id })) };
    const before = await s.counts();
    expect((await s.prepare(withIds)).ok).toBe(false);
    for (const entry of authorization.students) entry.studentId = students.find(student => student.name === entry.name)!.id;
    expect(await s.prepare(withIds)).toMatchObject({ ok: true, value: { status: 'already_saved', saved: true, pendingActionId: input.pendingActionId } });
    expect(await s.counts()).toEqual(before); expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(1);
  });

  it('serializes concurrent confirmations without repeated payment or attendance', async () => {
    const s = await setup(); const input = await s.preparedInput();
    const [a, b] = await Promise.all([s.confirm().confirm(input), s.confirm().confirm(input)]);
    expect(a.ok, JSON.stringify(a)).toBe(true); expect(b).toEqual(a); expect((await s.counts()).slice(0, 7)).toEqual([2, 2, 1, 3, 5, 7, 5]);
  });

  it('rolls back students, money, rules, courses, snapshots, audit and receipt on a failure after all writes', async () => {
    const s = await setup(); const input = await s.preparedInput();
    expect((await s.confirm(true).confirm(input)).ok).toBe(false); expect(await s.counts()).toEqual(Array(10).fill(0));
    expect(await prisma.pendingAction.findUnique({ where: { id: input.pendingActionId } })).toMatchObject({ status: 'pending' });
    expect((await s.confirm().confirm(input)).ok).toBe(true); expect((await s.counts()).slice(0, 7)).toEqual([2, 2, 1, 3, 5, 7, 5]);
  });

  it('rejects stale name creation and stale balances without saving other students or payments', async () => {
    const s = await setup(); const input = await s.preparedInput();
    await prisma.student.create({ data: { teacherId: s.teacherId, name: '小a', grade: '高二' } });
    expect((await s.confirm().confirm(input)).ok).toBe(false); expect((await s.counts()).slice(0, 7)).toEqual([1, 0, 0, 0, 0, 0, 0]);
    const authorization = structuredClone(grant);
    const e = await setup(authorization); const existing = await prisma.student.create({ data: { teacherId: e.teacherId, name: '小a', grade: '高二' } });
    authorization.students[0]!.studentId = existing.id;
    const req = request(); const selected = { ...req, students: req.students.map(st => st.key === 'a' ? { ...st, studentId: existing.id } : st) };
    const chosen = await e.preparedInput(selected);
    await createPaymentService({ getClient: async () => prisma, cipher }).createPayment({ teacherId: e.teacherId, studentId: existing.id, amount: 260, lessonCount: 1, paidAt: new Date('2020-01-01'), clientRequestId: randomUUID() });
    const before = await e.counts(); expect((await e.confirm().confirm(chosen)).ok).toBe(false); expect(await e.counts()).toEqual(before);
  });

  it('requires explicit selection for existing same-name students and rejects foreign or mismatched selection', async () => {
    const s = await setup(); const other = await setup();
    const own = await prisma.student.create({ data: { teacherId: s.teacherId, name: '小a', grade: '高二' } });
    const foreign = await prisma.student.create({ data: { teacherId: other.teacherId, name: '小a', grade: '高二' } });
    expect((await s.prepare()).ok).toBe(false);
    const req = request(); expect((await s.prepare({ ...req, students: req.students.map(st => st.key === 'a' ? { ...st, studentId: foreign.id } : st) })).ok).toBe(false);
    expect((await s.prepare({ ...req, students: req.students.map(st => st.key === 'b' ? { ...st, studentId: own.id } : st) })).ok).toBe(false);
  });

  it('rejects cross-teacher confirmation and forged server snapshots without business writes', async () => {
    const s = await setup(); const other = await setup(); const input = await s.preparedInput();
    expect((await s.confirm().confirm({ ...input, teacherId: other.teacherId })).ok).toBe(false);
    const row = await prisma.pendingAction.findUniqueOrThrow({ where: { id: input.pendingActionId } });
    const p = decryptJsonFieldValue(cipher, row.parameters) as { snapshot: { students: Array<{ after: { remaining: number } }> } };
    p.snapshot.students[0]!.after.remaining = 999;
    await prisma.pendingAction.update({ where: { id: input.pendingActionId }, data: { parameters: encryptJsonFieldValue(cipher, p) } });
    expect((await s.confirm().confirm(input)).ok).toBe(false); expect(await s.counts()).toEqual(Array(10).fill(0));
  });

  it('rejects overlap introduced after preview and preserves the original course', async () => {
    const s = await setup(); const input = await s.preparedInput();
    await prisma.schedule.create({ data: { teacherId: s.teacherId, type: 'lesson', title: '合成冲突', scheduledStartTs: new Date('2020-09-12T14:30:00+08:00'), scheduledEndTs: new Date('2020-09-12T15:30:00+08:00') } });
    const before = await s.counts(); expect((await s.confirm().confirm(input)).ok).toBe(false); expect(await s.counts()).toEqual(before);
  });

  it.each(['payments.create.prepare', 'scheduling.prepare', 'lessons.backfillGroupComplete.prepare'])('does not expand an absent domain grant %s', async missing => {
    const s = await setup({ ...grant, writes: grant.writes.filter(w => w !== missing) }); expect((await s.prepare()).ok).toBe(false); expect(await s.counts()).toEqual(Array(10).fill(0));
  });

  it.each(['payment', 'weeklySchedule', 'historySessions'])('requires the complete authorized intent instead of a partial card without %s', async missing => {
    const s = await setup(); const original = request();
    const candidate = missing === 'payment' ? { ...original, students: original.students.map(({ payment: _payment, ...student }) => student) }
      : { ...original, [missing]: undefined };
    expect((await s.prepare(candidate)).ok).toBe(false);
    expect(await prisma.pendingAction.count({ where: { teacherId: s.teacherId } })).toBe(0);
    expect(await s.counts()).toEqual(Array(10).fill(0));
  });

  it('requires a trusted choice for namesakes, binds separate A/B intents, and rejects an ID changed after the grant', async () => {
    const chosen: StudentIntakeAuthorization = { students: [{ name: '同名', grade: '高二' }], writes: ['students.create.prepare'] };
    const s = await setup(chosen);
    const a = await prisma.student.create({ data: { teacherId: s.teacherId, name: '同名', grade: '高二' } });
    const b = await prisma.student.create({ data: { teacherId: s.teacherId, name: '同名', grade: '高二' } });
    const raw = (id?: string) => ({ students: [{ key: 'x', name: '同名', grade: '高二', ...(id ? { studentId: id } : {}) }] });
    expect((await s.prepare(raw(a.id))).ok).toBe(false);
    chosen.students[0]!.studentId = a.id;
    const first = await s.preparedInput(raw(a.id));
    expect((await s.prepare(raw(b.id))).ok).toBe(false);
    chosen.students[0]!.studentId = b.id;
    const second = await s.preparedInput(raw(b.id));
    expect(second.pendingActionId).not.toBe(first.pendingActionId);
    expect((await s.confirm().confirm(first)).ok).toBe(true);
    expect(await s.prepare(raw(b.id))).toMatchObject({ ok: true, value: { pendingActionId: second.pendingActionId, saved: false } });
    expect((await s.confirm().confirm(second)).ok).toBe(true);
    expect(await s.prepare(raw(b.id))).toMatchObject({ ok: true, value: { pendingActionId: second.pendingActionId, saved: true } });
    expect((await s.counts()).slice(0, 7)).toEqual([2, 0, 0, 0, 0, 0, 0]);
  });

  it('does not return a newly created student receipt when an explicit different namesake is selected later', async () => {
    const chosen: StudentIntakeAuthorization = { students: [{ name: '甲', grade: '高一' }], writes: ['students.create.prepare'] };
    const s = await setup(chosen); const raw = { students: [{ key: 'a', name: '甲', grade: '高一' }] };
    const original = await s.preparedInput(raw); expect((await s.confirm().confirm(original)).ok).toBe(true);
    const b = await prisma.student.create({ data: { teacherId: s.teacherId, name: '甲', grade: '高一' } });
    chosen.students[0]!.studentId = b.id;
    const next = await s.preparedInput({ students: [{ ...raw.students[0], studentId: b.id }] });
    expect(next.pendingActionId).not.toBe(original.pendingActionId);
    expect((await s.confirm().confirm(next)).ok).toBe(true);
  });

  it('creates single-person history as one-to-one and reuses its completed attendance without a second deduction', async () => {
    const authorization: StudentIntakeAuthorization = { students: [{ name: '小a', grade: '高二' }], writes: ['students.create.prepare', 'payments.create.prepare', 'lessons.backfillGroupComplete.prepare'] };
    const s = await setup(authorization); const original = request();
    const raw = { students: [original.students[0]], historySessions: [original.historySessions[0]] };
    const first = await s.preparedInput(raw); expect((await s.confirm().confirm(first)).ok).toBe(true);
    const course = await prisma.schedule.findFirstOrThrow({ where: { teacherId: s.teacherId } }); expect(course.classFormat).toBe('one_to_one');
    const student = await prisma.student.findFirstOrThrow({ where: { teacherId: s.teacherId } });
    authorization.students[0]!.studentId = student.id;
    const conversation = await createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' }).createConversation({ teacherId: s.teacherId });
    if (!conversation.ok) throw new Error('conversation');
    const registry = createToolRegistry();
    registerStudentIntakeProposal(registry, { getClient: async () => prisma, teacherId: s.teacherId, conversationId: conversation.value.id, signer, cipher, intakeAuthorization: authorization });
    const prepared = await registry.execute('students.intake.prepare', { ...raw, students: [{ ...raw.students[0], studentId: student.id }] }, { teacherId: s.teacherId });
    expect(prepared.ok, JSON.stringify(prepared)).toBe(true); if (!prepared.ok) return;
    const pendingActionId = (prepared.value as { pendingActionId: string }).pendingActionId;
    const token = signer.sign(pendingActionId); if (!token.ok) throw new Error('token');
    const before = await s.counts();
    expect((await s.confirm().confirm({ teacherId: s.teacherId, pendingActionId, actionToken: token.value })).ok).toBe(true);
    expect((await s.counts()).slice(0, 9)).toEqual(before.slice(0, 9));
    expect(await createLessonLedgerService({ getClient: async () => prisma, cipher }).calculateBalance({ teacherId: s.teacherId, studentId: student.id })).toMatchObject({ ok: true, value: { purchased: 10, attended: 1, remaining: 9 } });
  });

  it('creates one future one-to-one course in the same transaction and does not invent a weekly rule', async () => {
    const s = await setup({ students: [{ name: '张三', grade: '高二' }], writes: ['students.create.prepare', 'scheduling.prepare'] });
    const raw = { students: [{ key: 's', name: '张三', grade: '高二' }], onceSchedule: { day: '2099-09-05', start: '14:00', end: '16:00', participants: ['s'], location: 'A教室' } };
    const input = await s.preparedInput(raw); expect(await s.counts()).toEqual(Array(10).fill(0));
    expect((await s.confirm().confirm(input)).ok).toBe(true);
    expect((await s.counts()).slice(0, 7)).toEqual([1, 0, 0, 1, 0, 0, 0]);
    const row = await prisma.schedule.findFirstOrThrow({ where: { teacherId: s.teacherId } }); expect(row.classFormat).toBe('one_to_one');
    const saved = await s.counts(); expect((await s.confirm().confirm(input)).ok).toBe(true); expect(await s.counts()).toEqual(saved);
  });

  it('preserves an explicitly small-group history even when the complete intake has only one student', async () => {
    const s = await setup({ ...grant, students: [grant.students[0]!] }); const original = request();
    const raw = { ...original, students: [original.students[0]],
      weeklySchedule: { ...original.weeklySchedule, participants: ['a'], format: '小班' },
      historySessions: [original.historySessions[0]], historyFormat: '小班' };
    const prepared = await s.prepare(raw); expect(prepared.ok, JSON.stringify(prepared)).toBe(true); if (!prepared.ok) return;
    expect((prepared.value as { summary: string }).summary).toContain('· 小班');
    const input = await s.preparedInput(raw);
    const parsed = parseStudentIntake(raw, now); const implicit = parseStudentIntake({ ...raw, historyFormat: undefined }, now);
    expect(parsed.ok && implicit.ok && studentIntakeIntent(s.teacherId, s.conversationId, parsed.value) !== studentIntakeIntent(s.teacherId, s.conversationId, implicit.value)).toBe(true);
    expect((await s.confirm().confirm(input)).ok).toBe(true);
    expect(await prisma.schedule.findFirstOrThrow({ where: { teacherId: s.teacherId } })).toMatchObject({ classFormat: 'small_group', status: 'completed' });
    expect(await prisma.recurrenceRule.findFirstOrThrow({ where: { teacherId: s.teacherId } })).toMatchObject({ classFormat: 'small_group' });
    const student = await prisma.student.findFirstOrThrow({ where: { teacherId: s.teacherId } });
    expect(await createLessonLedgerService({ getClient: async () => prisma, cipher }).calculateBalance({ teacherId: s.teacherId, studentId: student.id })).toMatchObject({ ok: true, value: { purchased: 10, attended: 1, remaining: 9 } });
    const counts = await s.counts(); expect((await s.confirm().confirm(input)).ok).toBe(true); expect(await s.counts()).toEqual(counts);
  });

  it('includes location and note in identity and refuses to promise a changed location for an unchanged stored weekly rule', async () => {
    const s = await setup(); const raw = request(); const first = await s.preparedInput(raw);
    const changed = await s.preparedInput({ ...raw, location: '历史B教室', note: '新备注' }); expect(changed.pendingActionId).not.toBe(first.pendingActionId);
    expect((await s.confirm().confirm(first)).ok).toBe(true);
    const students = await prisma.student.findMany({ where: { teacherId: s.teacherId } });
    const changedWeekly = { ...raw, students: raw.students.map(st => ({ ...st, studentId: students.find(r => r.name === st.name)!.id })), weeklySchedule: { ...raw.weeklySchedule, location: '不同的B教室' } };
    const before = await s.counts(); expect((await s.prepare(changedWeekly)).ok).toBe(false); expect(await s.counts()).toEqual(before);
    expect((await s.prepare({ ...changedWeekly, weeklySchedule: raw.weeklySchedule, note: '不同备注' })).ok).toBe(false);
  });
});

describe('intake parser and precise authorization', () => {
  it('normalizes one-unit attendance and validates the exact two-person grant', () => {
    const parsed = parseStudentIntake(request(), now); expect(parsed.ok).toBe(true); if (!parsed.ok) return;
    expect(parsed.value.historySessions.map(s => s.attendances.length)).toEqual([1, 2, 2]);
    expect(parsed.value.historySessions.flatMap(s => s.attendances).every(a => a.deductionUnits === 1)).toBe(true);
    expect(validateStudentIntakeAuthorization(parsed.value, grant).ok).toBe(true);
    expect(validateStudentIntakeAuthorization(parsed.value, undefined).ok).toBe(false);
    expect(validateStudentIntakeAuthorization(parsed.value, { ...grant, students: [grant.students[0]!] }).ok).toBe(false);
    expect(studentIntakeIntent('t', 'c', parsed.value)).not.toBe(studentIntakeIntent('other', 'c', parsed.value));
  });
  it('accepts future scheduling without invented historical sessions', () => {
    expect(parseStudentIntake({ ...request(), historySessions: [] }, now).ok).toBe(true);
  });
  it('authorizes an explicit name-last schedule but not a negated or placeholder name', () => {
    const policy = assessTeachingRequest('新增一个学生，每周日下午4-6，高三，林安');
    expect(policy.intakeAuthorization).toMatchObject({ students: [{ name: '林安', grade: '高三' }], writes: expect.arrayContaining(['students.create.prepare', 'scheduling.prepare']) });
    expect(assessTeachingRequest('不要新增一个学生，每周日下午4-6，高三，林安').intakeAuthorization).toBeUndefined();
    expect(assessTeachingRequest('新增一个学生，每周日下午4-6，高三，某某').intakeAuthorization).toBeUndefined();
    expect(assessTeachingRequest('新增一个学生，周日下午4-6，高三，林安').intakeAuthorization).toBeUndefined();
  });
  it.each([
    (r: ReturnType<typeof request>) => ({ ...r, teacherId: 'forged' }),
    (r: ReturnType<typeof request>) => ({ ...r, authorization: grant }),
    (r: ReturnType<typeof request>) => ({ ...r, students: r.students.map(s => ({ ...s, key: 'same' })) }),
    (r: ReturnType<typeof request>) => ({ ...r, students: r.students.map(s => ({ ...s, payment: { ...s.payment, units: -1 } })) }),
    (r: ReturnType<typeof request>) => ({ ...r, students: r.students.map(s => ({ ...s, payment: { ...s.payment, paidAt: '2020-02-30T00:00:00Z' } })) }),
    (r: ReturnType<typeof request>) => ({ ...r, weeklySchedule: { ...r.weeklySchedule, participants: ['foreign-key'] } }),
    (r: ReturnType<typeof request>) => ({ ...r, historyFormat: '一对一' }),
    (r: ReturnType<typeof request>) => ({ ...r, historyFormat: '其他' }),
    (r: ReturnType<typeof request>) => ({ ...r, historySessions: [r.historySessions[0], r.historySessions[0]] }),
    (r: ReturnType<typeof request>) => ({ ...r, historySessions: r.historySessions.map(s => ({ ...s, attendances: [{ studentKey: 'a', status: 'absent', deductionUnits: 1 }] })) }),
  ])('rejects malformed or authority-bearing input %#', change => expect(parseStudentIntake(change(request()), now).ok).toBe(false));
});
