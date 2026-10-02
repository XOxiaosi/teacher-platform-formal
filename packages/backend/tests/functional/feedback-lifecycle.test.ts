import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createIsolatedPostgres, type IsolatedPostgres } from '../helpers/isolated-postgres.js';
import { createFeedbackLifecycle } from '../../src/app/use-cases/feedback-lifecycle.js';
import { createFeedbackService } from '../../src/features/feedback/index.js';
import { createUpdateParentFeedbackContentUseCase } from '../../src/app/use-cases/update-parent-feedback-content/index.js';
import { createFieldCipher, loadEncryptionKey } from '../../src/shared/field-encryption/index.js';
import { createCoreRouteDependencies } from '../../src/app/composition/core-route-dependencies.js';
import { createChangelogService, withChangelog } from '../../src/shared/changelog/index.js';

let database: IsolatedPostgres; let prisma: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; }, 60_000);
afterAll(async () => { await database?.cleanup(); });
const lifecycle = () => createFeedbackLifecycle({ getClient: async () => prisma, cipher });
async function setup() {
  const teacherId = randomUUID();
  const student = await prisma.student.create({ data: { teacherId, name: '合成反馈同学', grade: '初二' } });
  const created = await createFeedbackService({ prisma, cipher }).createFeedback({ teacherId, studentId: student.id,
    title: '课堂反馈', content: '主动复查了计算结果', clientRequestId: randomUUID() });
  if (!created.ok) throw new Error(created.error.message);
  return { teacherId, feedback: created.value };
}
const currentVersion = async (id: string) => (await prisma.parentFeedback.findUniqueOrThrow({ where: { id } })).updatedAtTs.toISOString();

describe('formal feedback lifecycle', () => {
  it('uses the raw request-routed transaction in production composition and rolls back one audit with its status', async () => {
    const { teacherId, feedback } = await setup();
    const business = withChangelog(prisma, createChangelogService(prisma, cipher)) as unknown as PrismaClient;
    const service = createCoreRouteDependencies(business, { rawPrisma: prisma, localSafeMode: true }).feedback.feedbackLifecycle!;
    const before = await prisma.changeLog.count({ where: { teacherId, targetId: feedback.id } });
    const command = { clientRequestId: randomUUID(), expectedUpdatedAt: feedback.updatedAt.toISOString(), status: 'reviewed' as const };
    expect((await service.changeStatus(teacherId, feedback.id, command)).ok).toBe(true);
    expect(await prisma.changeLog.count({ where: { teacherId, targetId: feedback.id } })).toBe(before + 1);
    expect((await service.changeStatus(teacherId, feedback.id, command)).ok).toBe(true);
    expect(await prisma.changeLog.count({ where: { teacherId, targetId: feedback.id } })).toBe(before + 1);
    await prisma.$executeRawUnsafe(`CREATE FUNCTION reject_composed_feedback_receipt() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'synthetic receipt outage'; END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER reject_composed_feedback_receipt BEFORE INSERT ON "WebMutationReceipt" FOR EACH ROW EXECUTE FUNCTION reject_composed_feedback_receipt()`);
    try {
      expect((await service.changeStatus(teacherId, feedback.id, { clientRequestId: randomUUID(), expectedUpdatedAt: await currentVersion(feedback.id), status: 'archived' })).ok).toBe(false);
      expect((await prisma.parentFeedback.findUniqueOrThrow({ where: { id: feedback.id } })).status).toBe('reviewed');
      expect(await prisma.changeLog.count({ where: { teacherId, targetId: feedback.id } })).toBe(before + 1);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER reject_composed_feedback_receipt ON "WebMutationReceipt"');
      await prisma.$executeRawUnsafe('DROP FUNCTION reject_composed_feedback_receipt()');
    }
  });
  it('reviews, edits back to draft, freezes the sent version and retains it after archive and receipt replay', async () => {
    const { teacherId, feedback } = await setup(); const service = lifecycle();
    const review = { clientRequestId: randomUUID(), expectedUpdatedAt: feedback.updatedAt.toISOString(), status: 'reviewed' as const };
    const reviewed = await service.changeStatus(teacherId, feedback.id, review); expect(reviewed.ok).toBe(true);
    const auditCount = await prisma.changeLog.count({ where: { teacherId } });
    expect(await service.changeStatus(teacherId, feedback.id, review)).toEqual(reviewed);
    expect(await prisma.changeLog.count({ where: { teacherId } })).toBe(auditCount);
    const editor = createUpdateParentFeedbackContentUseCase({ rawPrisma: prisma, cipher });
    expect((await editor.updateParentFeedbackContent({ teacherId, feedbackId: feedback.id,
      expectedUpdatedAt: await currentVersion(feedback.id), source: 'manual-web', changes: { content: '再次核对后的正文' } })).ok).toBe(true);
    expect((await prisma.parentFeedback.findUniqueOrThrow({ where: { id: feedback.id } })).status).toBe('draft');
    expect((await service.changeStatus(teacherId, feedback.id, { ...review, clientRequestId: randomUUID(), expectedUpdatedAt: await currentVersion(feedback.id), status: 'sent' })).ok).toBe(false);
    expect((await service.changeStatus(teacherId, feedback.id, { ...review, clientRequestId: randomUUID(), expectedUpdatedAt: await currentVersion(feedback.id) })).ok).toBe(true);
    const sent = { clientRequestId: randomUUID(), expectedUpdatedAt: await currentVersion(feedback.id), status: 'sent' as const, sentAt: '2026-10-01T18:20:00+08:00' };
    const sentReceipt = await service.changeStatus(teacherId, feedback.id, sent); expect(sentReceipt.ok).toBe(true);
    expect((await editor.updateParentFeedbackContent({ teacherId, feedbackId: feedback.id, expectedUpdatedAt: await currentVersion(feedback.id), source: 'manual-web', changes: { content: '不允许改写' } })).ok).toBe(false);
    expect((await service.changeStatus(teacherId, feedback.id, { clientRequestId: randomUUID(), expectedUpdatedAt: await currentVersion(feedback.id), status: 'archived' })).ok).toBe(true);
    expect(await service.changeStatus(teacherId, feedback.id, sent)).toEqual(sentReceipt);
    const history = await service.history(teacherId, feedback.id); expect(history.ok).toBe(true);
    if (!history.ok) return;
    expect(history.value.current.status).toBe('archived');
    expect(history.value.items).toEqual(expect.arrayContaining([expect.objectContaining({ after: expect.objectContaining({ status: 'sent', content: '再次核对后的正文', sentAt: '2026-10-01T10:20:00.000Z' }) }), expect.objectContaining({ before: expect.objectContaining({ status: 'reviewed', content: '主动复查了计算结果' }), after: expect.objectContaining({ status: 'draft', content: '再次核对后的正文' }) })]));
  });

  it('rejects stale versions, altered receipt payloads, and foreign ownership without new writes', async () => {
    const { teacherId, feedback } = await setup(); const service = lifecycle();
    const command = { clientRequestId: randomUUID(), expectedUpdatedAt: feedback.updatedAt.toISOString(), status: 'reviewed' as const };
    expect((await service.changeStatus(teacherId, feedback.id, command)).ok).toBe(true);
    const counts = async () => [await prisma.changeLog.count({ where: { teacherId } }), await prisma.webMutationReceipt.count({ where: { teacherId } })];
    const before = await counts();
    expect(await service.changeStatus(teacherId, feedback.id, { ...command, clientRequestId: randomUUID(), status: 'archived' })).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
    expect(await service.changeStatus(teacherId, feedback.id, { ...command, status: 'archived' })).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
    expect(await service.changeStatus('other-teacher', feedback.id, command)).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await service.history('other-teacher', feedback.id)).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await counts()).toEqual(before);
  });

  it('rolls status and receipt back when the audit cannot be saved', async () => {
    const { teacherId, feedback } = await setup();
    await prisma.$executeRawUnsafe(`CREATE FUNCTION reject_feedback_lifecycle_audit() RETURNS trigger AS $$ BEGIN IF NEW.source = 'manual-web' THEN RAISE EXCEPTION 'synthetic audit outage'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER reject_feedback_lifecycle_audit BEFORE INSERT ON "ChangeLog" FOR EACH ROW EXECUTE FUNCTION reject_feedback_lifecycle_audit()`);
    try {
      expect((await lifecycle().changeStatus(teacherId, feedback.id, { clientRequestId: randomUUID(), expectedUpdatedAt: feedback.updatedAt.toISOString(), status: 'reviewed' })).ok).toBe(false);
      expect((await prisma.parentFeedback.findUniqueOrThrow({ where: { id: feedback.id } })).status).toBe('draft');
      expect(await prisma.webMutationReceipt.count({ where: { teacherId } })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER reject_feedback_lifecycle_audit ON "ChangeLog"');
      await prisma.$executeRawUnsafe('DROP FUNCTION reject_feedback_lifecycle_audit()');
    }
  });
});
