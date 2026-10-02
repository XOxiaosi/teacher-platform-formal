import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createIsolatedPostgres, type IsolatedPostgres } from '../helpers/isolated-postgres.js';
import { createWorkspaceWebService } from '../../src/app/routes/workspace-web.service.js';
import { readDailyWorkspace } from '../../src/app/use-cases/workspace-notes.js';
import { createFieldCipher, loadEncryptionKey, encryptFieldValue, decryptFieldValue } from '../../src/shared/field-encryption/index.js';
import { createChangelogService, withChangelog } from '../../src/shared/changelog/index.js';

let database: IsolatedPostgres; let prisma: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; }, 60000);
afterAll(async () => { await database?.cleanup(); });
const service = () => createWorkspaceWebService({ getClient: async () => withChangelog(prisma, createChangelogService(prisma, cipher)) as unknown as PrismaClient });
async function setup() {
  const teacherId = randomUUID(); const student = await prisma.student.create({ data: { teacherId, name: '回顾同学', grade: '初二' } });
  const schedule = await prisma.schedule.create({ data: { teacherId, studentId: student.id, type: 'lesson', title: '', scheduledStartTs: new Date('2026-10-02T10:00:00Z'), scheduledEndTs: new Date('2026-10-02T12:00:00Z') } });
  return { teacherId, studentId: student.id, scheduleId: schedule.id };
}
const memoBody = () => ({ clientRequestId: randomUUID(), title: '继续复查', content: '复查作业订正情况', dueAt: '2026-10-03T18:00:00+08:00', studentId: null as string | null, scheduleId: null as string | null, done: false });
const reviewBody = () => ({ clientRequestId: randomUUID(), date: '2026-10-02', expectedUpdatedAt: null as string | null, reflection: '今天的课堂事实已核对', nextAction: '下次复查订正', followUpAt: '2026-10-03T18:00:00+08:00' as string | null });

describe('linked memos and persisted daily reflections', () => {
  it('edits and completes a memo with owned links, due-date clearing, one audit per command, and durable retry', async () => {
    const f = await setup(); const body = { ...memoBody(), studentId: f.studentId, scheduleId: f.scheduleId }; const commands = service();
    const created = await commands.mutate(f.teacherId, 'memo-save', body); expect(created.ok).toBe(true); if (!created.ok) return;
    const first = created.value as { id: string; updatedAt: Date };
    expect((await commands.mutate(f.teacherId, 'memo-save', body)).ok).toBe(true);
    expect(await prisma.memo.count({ where: { teacherId: f.teacherId } })).toBe(1);
    expect(await prisma.changeLog.count({ where: { teacherId: f.teacherId, targetType: 'Memo' } })).toBe(1);
    const update = { ...body, clientRequestId: randomUUID(), id: first.id, expectedUpdatedAt: first.updatedAt.toISOString(), content: '已完成复查并记录结果', dueAt: null, done: true };
    expect((await commands.mutate(f.teacherId, 'memo-save', update)).ok).toBe(true);
    const memo = await prisma.memo.findUniqueOrThrow({ where: { id: first.id } }); expect(memo.status).toBe('done'); expect(memo.dueAtTs).toBeNull(); expect(memo.content).not.toContain('已完成复查');
    expect(await commands.mutate(f.teacherId, 'memo-save', { ...update, clientRequestId: randomUUID(), done: false })).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
    expect(await prisma.changeLog.count({ where: { teacherId: f.teacherId, targetType: 'Memo' } })).toBe(2);
  });
  it('saves one daily reflection, retains the next action separately, refreshes it and isolates teachers', async () => {
    const f = await setup(); const commands = service(); const body = reviewBody();
    const first = await commands.mutate(f.teacherId, 'review-save', body); expect(first.ok).toBe(true);
    expect((await commands.mutate(f.teacherId, 'review-save', body)).ok).toBe(true);
    const read = await readDailyWorkspace(prisma, f.teacherId, body.date); expect(read.ok).toBe(true); if (!read.ok || !read.value.note) throw new Error('missing note');
    expect(read.value.note).toMatchObject({ reflection: body.reflection, nextAction: body.nextAction, followUpAt: '2026-10-03T10:00:00.000Z' }); expect(read.value.savedDates).toEqual([body.date]); expect(read.value.memos).toEqual([]);
    expect((await readDailyWorkspace(prisma, 'other-teacher', body.date))).toMatchObject({ ok: true, value: { note: null, savedDates: [] } });
    const update = { ...body, clientRequestId: randomUUID(), expectedUpdatedAt: read.value.note.updatedAt, reflection: '补充当天事实', followUpAt: null };
    expect((await commands.mutate(f.teacherId, 'review-save', update)).ok).toBe(true);
    expect(await commands.mutate(f.teacherId, 'review-save', { ...body, clientRequestId: randomUUID() })).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
    expect(await prisma.memo.count({ where: { teacherId: f.teacherId } })).toBe(1);
    expect(await prisma.changeLog.count({ where: { teacherId: f.teacherId, targetType: 'Memo' } })).toBe(2);
  });
  it('does not overwrite another memo writer that commits after the version was read', async () => {
    const f = await setup(); const body = memoBody(); const first = await service().mutate(f.teacherId, 'memo-save', body);
    if (!first.ok) throw new Error('memo creation failed');
    const saved = first.value as { id: string; updatedAt: Date }; let injected = false;
    const raced = prisma.$extends({ query: { memo: { async findFirst({ args, query }) {
      const row = await query(args);
      if (!injected && row?.id === saved.id) {
        injected = true;
        await prisma.memo.update({ where: { id: saved.id }, data: { content: encryptFieldValue(cipher, '另一入口先保存的内容'), updatedAtTs: new Date(row.updatedAtTs.getTime() + 1) } });
      }
      return row;
    } } } });
    const clientRequestId = randomUUID();
    const result = await createWorkspaceWebService({ getClient: async () => raced as unknown as PrismaClient }).mutate(f.teacherId, 'memo-save', {
      ...body, clientRequestId, id: saved.id, expectedUpdatedAt: saved.updatedAt.toISOString(), content: '迟到的保存不能覆盖',
    });
    expect(injected).toBe(true); expect(result).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
    expect(decryptFieldValue(cipher, (await prisma.memo.findUniqueOrThrow({ where: { id: saved.id } })).content)).toBe('另一入口先保存的内容');
    expect(await prisma.webMutationReceipt.count({ where: { teacherId: f.teacherId, clientRequestId } })).toBe(0);
    expect(await prisma.changeLog.count({ where: { teacherId: f.teacherId, targetType: 'Memo' } })).toBe(1);
  });
  it('rejects foreign associations and invalid calendar dates without saving, and uses Beijing boundaries for current records', async () => {
    const f = await setup(); const other = await setup(); const commands = service();
    expect((await commands.mutate(f.teacherId, 'memo-save', { ...memoBody(), studentId: other.studentId })).ok).toBe(false);
    expect((await commands.mutate(f.teacherId, 'memo-save', { ...memoBody(), scheduleId: other.scheduleId })).ok).toBe(false);
    expect((await commands.mutate(f.teacherId, 'review-save', { ...reviewBody(), date: '2026-02-31' })).ok).toBe(false);
    expect((await commands.mutate(f.teacherId, 'memo-save', { ...memoBody(), dueAt: '2026-02-31T12:00:00+08:00' })).ok).toBe(false);
    expect(await prisma.memo.count({ where: { teacherId: f.teacherId } })).toBe(0);
    for (const [time, reviewStatus] of [['2026-10-01T15:59:59Z', 'confirmed'], ['2026-10-01T16:00:00Z', 'confirmed'], ['2026-10-02T15:59:59Z', 'candidate'], ['2026-10-02T16:00:00Z', 'confirmed'], ['2026-10-02T10:00:00Z', 'superseded']]) {
      await prisma.studentRecord.create({ data: { teacherId: f.teacherId, studentId: f.studentId, category: 'general_note', summary: encryptFieldValue(cipher, time), occurredAtTs: new Date(time), reviewStatus } });
    }
    const read = await readDailyWorkspace(prisma, f.teacherId, '2026-10-02'); expect(read.ok).toBe(true); if (!read.ok) return;
    expect(read.value.records.map(record => record.summary)).toEqual(['2026-10-02T15:59:59Z', '2026-10-01T16:00:00Z']);
  });
  it('rolls back memo and audit when receipt persistence fails in the composed business client', async () => {
    const f = await setup();
    await prisma.$executeRawUnsafe(`CREATE FUNCTION reject_note_receipt() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'synthetic receipt failure'; END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER reject_note_receipt BEFORE INSERT ON "WebMutationReceipt" FOR EACH ROW EXECUTE FUNCTION reject_note_receipt()`);
    try { expect((await service().mutate(f.teacherId, 'review-save', reviewBody())).ok).toBe(false); expect(await prisma.memo.count({ where: { teacherId: f.teacherId } })).toBe(0); expect(await prisma.changeLog.count({ where: { teacherId: f.teacherId } })).toBe(0); }
    finally { await prisma.$executeRawUnsafe('DROP TRIGGER reject_note_receipt ON "WebMutationReceipt"'); await prisma.$executeRawUnsafe('DROP FUNCTION reject_note_receipt()'); }
  });
});
