/** Account deletion and AI budget holds are exercised only in an owned synthetic PG17 cluster. */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { require as tsxRequire } from 'tsx/cjs/api';
import { deleteTeacherRecord, freezeTeacherForDeactivation, preflight, main } from '../scripts/deactivate-teacher.mjs';
import { psqlQuery, quoteIdentifier, quoteLiteral } from '../lib/pg-utils.mjs';

if (!process.env.TEACHER_PLATFORM_ISOLATED_TEST_HARNESS?.startsWith('teacher-platform-pg17:')) throw new Error('Synthetic PostgreSQL harness required');
const sourceUrl = new URL(process.env.DATABASE_URL);
const prisma = new PrismaClient();
const { createAiBudgetService } = tsxRequire('../../backend/src/features/provider-usage/ai-budget-service.ts', import.meta.url);
const budgetService = createAiBudgetService(prisma);
const reconciliationActor = `deact-budget-reconcile-${randomUUID()}@example.invalid`;
const teachers = [];
const ownedReservationIds = new Set();
let createdSettings = false;
const shared = 'teacher_platform';
async function ensureBudgetSettings() {
  if (!await prisma.aiBudgetSettings.findUnique({ where: { id: 'platform' } })) {
    await prisma.aiBudgetSettings.create({ data: { id: 'platform', model: 'synthetic-model', teacherDailyTokens: 10000, platformDailyTokens: 1500000, teacherDailyCostMicroCny: 1000000, platformDailyCostMicroCny: 150000000, maxInputTokens: 200, maxOutputTokens: 100, inputMicroCnyPerMillion: 1000000, outputMicroCnyPerMillion: 2000000 } });
    createdSettings = true;
  }
}
async function teacher() {
  const id = `deactbudget_${randomUUID().replaceAll('-', '')}`; teachers.push(id);
  await prisma.teacherRegistry.create({ data: { id, email: `${id}@example.invalid`, passwordHash: 'SYNTHETIC_HASH', displayName: '合成老师' } });
  await prisma.sessionStore.create({ data: { id: `${id}_session`, teacherId: id, tokenHash: `${id}_token`, expiresAtTs: new Date('2099-01-01') } });
  return id;
}
async function reservation(teacherId, state = 'reported') {
  const id = `${teacherId}:provider-attempt:${randomUUID()}`; ownedReservationIds.add(id);
  const settled = state === 'reported' || state === 'reconciled';
  return prisma.aiBudgetReservation.create({ data: {
    id, teacherId, state, dayKey: '2026-10-02', model: 'synthetic-model', settingsVersion: 1,
    taskId: `${teacherId}_task`, executionId: `${teacherId}_execution`, channel: 'web', functionCategory: 'general',
    maxInputTokens: 200, maxOutputTokens: 100, inputMicroCnyPerMillion: 1000000, outputMicroCnyPerMillion: 2000000,
    reservedTokens: 300, reservedCostMicroCny: 400, heldTokens: 120, heldCostMicroCny: 140,
    promptTokens: settled ? 100 : null, completionTokens: settled ? 20 : null,
    settledAtTs: settled ? new Date('2026-10-02T01:00:00Z') : null,
  } });
}
async function accountData(teacherId) {
  await prisma.teacherInvitation.create({ data: { id: `${teacherId}_invitation`, email: `${teacherId}@example.invalid`, tokenHash: `${teacherId}_invite_secret`, expiresAtTs: new Date('2099-01-01'), status: 'accepted' } });
  await prisma.userRequirement.create({ data: { id: `${teacherId}_requirement`, teacherId, verbatimQuote: '合成反馈', occurredAtTs: new Date(), category: 'bug_report', sourceType: 'support_form', replies: { create: { teacherId, requestKey: `${teacherId}_reply_key`, actorEmail: 'synthetic-admin@example.invalid', body: '合成回复' } } } });
  await prisma.providerConfig.create({ data: { id: `${teacherId}_provider`, teacherId, providerKind: 'openai', providerName: 'deepseek', baseUrl: 'https://example.invalid', apiKeyEnc: 'SYNTHETIC_CIPHER', model: 'synthetic-model' } });
  await prisma.providerUsage.create({ data: { id: `${teacherId}_usage`, teacherId, providerConfigId: `${teacherId}_provider`, providerName: 'deepseek', model: 'synthetic-model', requestAt: new Date() } });
  await prisma.channelIdentity.create({ data: { id: `${teacherId}_identity`, teacherId, platform: 'wechat', externalUserId: `${teacherId}_external` } });
  await prisma.channelMessage.create({ data: { id: `${teacherId}_message`, teacherId, channelIdentityId: `${teacherId}_identity`, channel: 'wechat', externalMessageId: `${teacherId}_external_message`, fromExternalUserId: `${teacherId}_external`, contentText: '合成渠道内容' } });
  await prisma.channelConversation.create({ data: { id: `${teacherId}_channel_conversation`, teacherId, channel: 'wechat', externalConversationId: `${teacherId}_external`, conversationId: `${teacherId}_conversation` } });
}
const scopedModels = ['userRequirement', 'userRequirementReply', 'providerConfig', 'providerUsage', 'channelIdentity', 'channelMessage', 'channelConversation', 'sessionStore'];
async function accountSnapshot(teacherId) {
  return { teacher: await prisma.teacherRegistry.findUnique({ where: { id: teacherId } }),
    invitations: await prisma.teacherInvitation.findMany({ where: { email: `${teacherId}@example.invalid` }, orderBy: { id: 'asc' } }),
    ...(Object.fromEntries(await Promise.all(scopedModels.map(async name => [name, await prisma[name].findMany({ where: { teacherId }, orderBy: { id: 'asc' } })])))),
    budget: await prisma.aiBudgetReservation.findMany({ where: { teacherId }, orderBy: { id: 'asc' } }),
  };
}
after(async () => {
  for (const teacherId of teachers) {
    await prisma.aiBudgetReservation.deleteMany({ where: { teacherId } });
    for (const model of scopedModels) await prisma[model].deleteMany({ where: { teacherId } });
    await prisma.teacherRegistry.deleteMany({ where: { id: teacherId } });
    await prisma.teacherInvitation.deleteMany({ where: { email: `${teacherId}@example.invalid` } });
  }
  await prisma.aiBudgetReservation.deleteMany({ where: { id: { in: [...ownedReservationIds] } } });
  await prisma.adminAuditLog.deleteMany({ where: { actorEmail: reconciliationActor } });
  if (createdSettings) await prisma.aiBudgetSettings.deleteMany({ where: { id: 'platform' } });
  await prisma.$disconnect();
});

for (const settledState of ['reported', 'reconciled']) {
test(`A/B isolation: cleanup retains ${settledState} totals, clears task links and preserves the other owner`, async () => {
  const a = await teacher(); const b = await teacher(); await accountData(a); await accountData(b);
  const originalA = await reservation(a, settledState); await reservation(b);
  assert.equal(preflight(sourceUrl, shared, a).unresolvedBudgetReservations, 0);
  await ensureBudgetSettings();
  const settings = await prisma.aiBudgetSettings.findMany(); const bBefore = await accountSnapshot(b);
  const totals = await prisma.aiBudgetReservation.aggregate({ _sum: { heldTokens: true, heldCostMicroCny: true }, _count: true });
  const previousIds = new Set((await prisma.aiBudgetReservation.findMany({ select: { id: true } })).map(row => row.id));
  assert.equal(freezeTeacherForDeactivation(sourceUrl, a), true);
  assert.equal(deleteTeacherRecord(sourceUrl, a), true);
  assert.equal(await prisma.teacherRegistry.findUnique({ where: { id: a } }), null);
  for (const name of scopedModels) assert.equal(await prisma[name].count({ where: { teacherId: a } }), 0, name);
  assert.equal(await prisma.teacherInvitation.count({ where: { email: `${a}@example.invalid` } }), 0);
  assert.equal(await prisma.teacherInvitation.findUnique({ where: { tokenHash: `${a}_invite_secret` } }), null);
  assert.deepEqual(await accountSnapshot(b), bBefore);
  assert.deepEqual(await prisma.aiBudgetSettings.findMany(), settings);
  assert.deepEqual(await prisma.aiBudgetReservation.aggregate({ _sum: { heldTokens: true, heldCostMicroCny: true }, _count: true }), totals);
  assert.equal(await prisma.aiBudgetReservation.count({ where: { OR: [{ teacherId: a }, { id: originalA.id }] } }), 0);
  const anonymous = (await prisma.aiBudgetReservation.findMany({ where: { teacherId: 'privacy_erased' } })).find(row => !previousIds.has(row.id));
  assert.ok(anonymous); ownedReservationIds.add(anonymous.id);
  assert.match(anonymous.id, /^privacy_erased_[0-9a-f-]{36}$/);
  assert.equal(anonymous.teacherId, 'privacy_erased');
  assert.deepEqual(anonymous, { ...originalA, id: anonymous.id, teacherId: 'privacy_erased', taskId: null, executionId: null });
});
}

test('unresolved and future reservations block preflight, freezing and deletion without changing account or session', async () => {
  for (const state of ['reserved', 'unknown', 'overrun', 'future_state']) {
    const id = await teacher(); await reservation(id, state); const before = await accountSnapshot(id);
    assert.equal(preflight(sourceUrl, shared, id).unresolvedBudgetReservations, 1);
    assert.throws(() => freezeTeacherForDeactivation(sourceUrl, id), /SAFETY_BLOCK_unsettled_AI_budget/);
    assert.throws(() => deleteTeacherRecord(sourceUrl, id), /SAFETY_BLOCK_unsettled_AI_budget/);
    const originalArgv = process.argv;
    process.argv = ['node', 'deactivate-teacher.mjs', '--teacher-id', id, '--confirm','--maintenance-window'];
    try { await assert.rejects(main, /SAFETY_BLOCK:.*AI/); } finally { process.argv = originalArgv; }
    assert.deepEqual(await accountSnapshot(id), before);
  }
});

test('freeze marks active account deactivating, survives retry, revokes sessions and rechecks new reservations', async () => {
  const id = await teacher(); const other = await teacher(); const otherBefore = await accountSnapshot(other);
  assert.equal(preflight(sourceUrl, shared, id).unresolvedBudgetReservations, 0);
  const pending = await reservation(id, 'reserved');
  assert.throws(() => freezeTeacherForDeactivation(sourceUrl, id), /SAFETY_BLOCK_unsettled_AI_budget/);
  assert.equal((await prisma.teacherRegistry.findUniqueOrThrow({ where: { id } })).status, 'active');
  assert.equal(await prisma.sessionStore.count({ where: { teacherId: id } }), 1);
  await prisma.aiBudgetReservation.update({ where: { id: pending.id }, data: { state: 'reported', promptTokens: 100, completionTokens: 20 } });
  assert.equal(freezeTeacherForDeactivation(sourceUrl, id), true);
  assert.equal((await prisma.teacherRegistry.findUniqueOrThrow({ where: { id } })).status, 'deactivating');
  assert.equal(freezeTeacherForDeactivation(sourceUrl, id), true);
  assert.equal((await prisma.teacherRegistry.findUniqueOrThrow({ where: { id } })).status, 'deactivating');
  assert.equal(await prisma.sessionStore.count({ where: { teacherId: id } }), 0);
  assert.deepEqual(await accountSnapshot(other), otherBefore);
});

test('late database failure rolls back shared deletions, account and budget anonymization together', async () => {
  const id = await teacher(); await accountData(id); await reservation(id); await reservation(id, 'reconciled'); const before = await accountSnapshot(id);
  const table = `deact_budget_fk_${randomUUID().replaceAll('-', '')}`;
  psqlQuery(sourceUrl, shared, `CREATE TABLE ${quoteIdentifier(table)} ("teacherId" TEXT REFERENCES "TeacherRegistry"("id")); INSERT INTO ${quoteIdentifier(table)} VALUES (${quoteLiteral(id)});`);
  try {
    assert.throws(() => deleteTeacherRecord(sourceUrl, id), /foreign key constraint/);
    assert.deepEqual(await accountSnapshot(id), before);
  } finally { psqlQuery(sourceUrl, shared, `DROP TABLE ${quoteIdentifier(table)}`); }
});

for (const initialState of ['unknown', 'overrun']) {
test(`real budget service reconciles ${initialState} with evidence; deletion retains platform snapshot and audit`, async () => {
  await ensureBudgetSettings();
  const id = await teacher(); const attempt = await reservation(id, initialState);
  // Match the real service's current Beijing budget day, rather than a fixture date.
  const [{ day }] = await prisma.$queryRaw`SELECT to_char(clock_timestamp() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS day`;
  await prisma.aiBudgetReservation.update({ where: { id: attempt.id }, data: { dayKey: day } });
  const unresolved = await budgetService.unresolved();
  assert.ok(unresolved.items.some(row => row.id === attempt.id && row.teacherId === id && row.state === initialState));
  const reconcileInput = { id: attempt.id, expectedState: initialState, promptTokens: 125, completionTokens: 35, reference: `synthetic-receipt-${id}` };
  await assert.rejects(() => budgetService.reconcile(reconcileInput, reconciliationActor), /至少等待十五分钟/);
  assert.equal(await prisma.adminAuditLog.count({ where: { actorEmail: reconciliationActor, objectId: attempt.id } }), 0);
  assert.equal((await prisma.aiBudgetReservation.findUniqueOrThrow({ where: { id: attempt.id } })).state, initialState);
  await prisma.$executeRaw`UPDATE "AiBudgetReservation" SET "createdAtTs" = clock_timestamp() - interval '16 minutes' WHERE "id" = ${attempt.id}`;
  assert.deepEqual(await budgetService.reconcile(reconcileInput, reconciliationActor), { id: attempt.id, state: 'reconciled' });
  const settled = await prisma.aiBudgetReservation.findUniqueOrThrow({ where: { id: attempt.id } });
  assert.equal(settled.heldTokens, 160); assert.equal(settled.heldCostMicroCny, 195);
  const audit = await prisma.adminAuditLog.findMany({ where: { actorEmail: reconciliationActor, objectId: attempt.id } });
  assert.equal(audit.length, 1); assert.equal(audit[0].action, 'ai-budget.reconcile');
  assert.equal(audit[0].detail.reference, reconcileInput.reference);
  assert.equal(audit[0].detail.before.state, initialState); assert.equal(audit[0].detail.after.state, 'reconciled');
  assert.equal((await budgetService.unresolved()).items.some(row => row.id === attempt.id), false);
  const before = await budgetService.snapshot();
  assert.equal(before.configured, true); assert.equal(before.day, day); assert.ok(before.heldTokens >= 160); assert.ok(before.heldCostMicroCny >= 195);
  const previousIds = new Set((await prisma.aiBudgetReservation.findMany({ select: { id: true } })).map(row => row.id));
  assert.equal(preflight(sourceUrl, shared, id).unresolvedBudgetReservations, 0);
  assert.equal(freezeTeacherForDeactivation(sourceUrl, id), true);
  assert.equal(deleteTeacherRecord(sourceUrl, id), true);
  assert.deepEqual(await budgetService.snapshot(), before);
  assert.equal(await prisma.aiBudgetReservation.findUnique({ where: { id: attempt.id } }), null);
  assert.equal(await prisma.aiBudgetReservation.count({ where: { teacherId: id } }), 0);
  const anonymized = (await prisma.aiBudgetReservation.findMany({ where: { teacherId: 'privacy_erased' } })).find(row => !previousIds.has(row.id));
  assert.ok(anonymized); ownedReservationIds.add(anonymized.id); assert.equal(anonymized.state, 'reconciled');
  assert.deepEqual(anonymized, { ...settled, id: anonymized.id, teacherId: 'privacy_erased', taskId: null, executionId: null });
  assert.deepEqual(await prisma.adminAuditLog.findMany({ where: { actorEmail: reconciliationActor, objectId: attempt.id } }), audit);
});
}
