import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createIsolatedPostgres, type IsolatedPostgres } from '../helpers/isolated-postgres.js';
import { createWorkspaceWebService } from '../../src/app/routes/workspace-web.service.js';
import { createFieldCipher, decryptFieldValue, loadEncryptionKey } from '../../src/shared/field-encryption/index.js';
import { createChangelogService, withChangelog } from '../../src/shared/changelog/index.js';

let database: IsolatedPostgres; let prisma: PrismaClient;
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; }, 60000);
afterAll(async () => { await database?.cleanup(); });
describe('学生 Excel 批量导入', () => {
  it('教师隔离、同名不覆盖、请求重放不重复写入', async () => {
    const a = randomUUID(), b = randomUUID();
    await prisma.student.createMany({ data: [{ teacherId: a, name: '已有', grade: '高一' }, { teacherId: b, name: '其他老师', grade: '高二' }] });
    const cipher = createFieldCipher(loadEncryptionKey().key);
    const service = createWorkspaceWebService({ getClient: async () => withChangelog(prisma, createChangelogService(prisma, cipher)) as unknown as PrismaClient });
    const body = { clientRequestId: randomUUID(), expectedTeacherId: a, rows: [
      { row: 2, name: '已有', grade: '高二' }, { row: 3, name: '其他老师', grade: '' },
      { row: 4, name: '新学生', grade: '高一', source: '介绍', unitPrice: 200.25, payment: { amount: 2000, lessonCount: 10, paidAt: '2026-01-02' }, lesson: { day: '2026-01-03', start: '09:00', end: '10:00', format: '一对一', status: '已出勤', deduction: 1 }, balance: 8, extra: '家长联系方式：假号码' }, { row: 5, name: '', grade: '' },
      { row: 6, name: '期初学生', grade: '', balance: -2 },
      { row: 7, name: '缺勤学生', grade: '', lesson: { day: '2026-01-03', start: '10:00', end: '11:00', format: '一对一', status: '缺勤', deduction: 0 } },
    ] };
    const first = await service.mutate(a, 'student-excel-import', body);
    expect(first).toMatchObject({ ok: true, value: [ { status: 'duplicate' }, { status: 'created' }, { status: 'created', unitPrice: 'created', payment: 'created', lesson: 'created', balance: 'mismatch', extra: 'created' }, { status: 'invalid' }, { status: 'created', balance: 'created' }, { status: 'created', lesson: 'created' } ] });
    expect(await service.mutate(a, 'student-excel-import', body)).toEqual(first);
    expect(await prisma.student.count({ where: { teacherId: a } })).toBe(5);
    expect(await prisma.student.findFirst({ where: { teacherId: a, name: '已有' } })).toMatchObject({ grade: '高一' });
    expect(await prisma.student.findFirst({ where: { teacherId: a, name: '新学生' } })).toMatchObject({ grade: '高一', source: '介绍', unitPriceCents: 20025 });
    expect(await prisma.student.count({ where: { teacherId: b } })).toBe(1);
    expect(await service.mutate(b, 'student-excel-import', { ...body, clientRequestId: randomUUID() })).toMatchObject({ ok: false });
    const student = await prisma.student.findFirstOrThrow({ where: { teacherId: a, name: '新学生' } });
    expect(await prisma.payment.findMany({ where: { teacherId: a, studentId: student.id } })).toMatchObject([{ amountCents: 200000, lessonCount: 10 }]);
    expect(await prisma.lessonLedgerEntry.findMany({ where: { teacherId: a, studentId: student.id }, orderBy: { createdAtTs: 'asc' } })).toMatchObject([{ entryType: 'purchase', lessonDelta: 10 }, { entryType: 'attendance_deduction', lessonDelta: -1 }]);
    expect(await prisma.lesson.count({ where: { teacherId: a, studentId: student.id, status: 'attended' } })).toBe(1);
    const record = await prisma.studentRecord.findFirstOrThrow({ where: { teacherId: a, studentId: student.id } });
    expect(record.summary).not.toContain('假号码'); expect(decryptFieldValue(cipher, record.summary)).toContain('家长联系方式：假号码');
    expect(record.reviewStatus).toBe('candidate');
    const opening = await prisma.student.findFirstOrThrow({ where: { teacherId: a, name: '期初学生' } });
    expect(await prisma.lessonLedgerEntry.findMany({ where: { teacherId: a, studentId: opening.id } })).toMatchObject([{ entryType: 'manual_adjustment', lessonDelta: -2 }]);
    const absent = await prisma.student.findFirstOrThrow({ where: { teacherId: a, name: '缺勤学生' } });
    expect(await prisma.lesson.count({ where: { teacherId: a, studentId: absent.id, status: 'absent' } })).toBe(1);
    expect(await prisma.lessonLedgerEntry.count({ where: { teacherId: a, studentId: absent.id } })).toBe(0);
    expect(await service.mutate(a, 'student-excel-import', { ...body, rows: [{ row: 2, name: '不同', grade: '' }] })).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
  });
  it('回执写入失败时回滚学生、缴费和购课账本', async () => {
    const teacherId = randomUUID();
    const cipher = createFieldCipher(loadEncryptionKey().key);
    const service = createWorkspaceWebService({ getClient: async () => withChangelog(prisma, createChangelogService(prisma, cipher)) as unknown as PrismaClient });
    await prisma.$executeRawUnsafe(`CREATE FUNCTION reject_excel_receipt() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'synthetic receipt failure'; END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe('CREATE TRIGGER reject_excel_receipt BEFORE INSERT ON "WebMutationReceipt" FOR EACH ROW EXECUTE FUNCTION reject_excel_receipt()');
    try {
      const result = await service.mutate(teacherId, 'student-excel-import', { clientRequestId: randomUUID(), expectedTeacherId: teacherId, rows: [{ row: 2, name: '合成学生', grade: '', payment: { amount: 2000, lessonCount: 10, paidAt: '2026-01-02' } }] });
      expect(result.ok).toBe(false);
      expect(await prisma.student.count({ where: { teacherId } })).toBe(0);
      expect(await prisma.payment.count({ where: { teacherId } })).toBe(0);
      expect(await prisma.lessonLedgerEntry.count({ where: { teacherId } })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER reject_excel_receipt ON "WebMutationReceipt"');
      await prisma.$executeRawUnsafe('DROP FUNCTION reject_excel_receipt()');
    }
  });
  it('把同一小班的出勤和缺勤写入一堂课并分别结算，重试不重复', async () => {
    const teacherId = randomUUID(), cipher = createFieldCipher(loadEncryptionKey().key);
    const service = createWorkspaceWebService({ getClient: async () => withChangelog(prisma, createChangelogService(prisma, cipher)) as unknown as PrismaClient });
    const body = { clientRequestId: randomUUID(), expectedTeacherId: teacherId, rows: [
      { row: 2, name: '小班甲', grade: '', lesson: { day: '2026-01-03', start: '14:00', end: '15:00', format: '小班', status: '出勤', deduction: 1 } },
      { row: 3, name: '小班乙', grade: '', lesson: { day: '2026-01-03', start: '14:00', end: '15:00', format: '小班', status: '缺勤', deduction: 0 } },
    ] };
    const result = await service.mutate(teacherId, 'student-excel-import', body);
    expect(result).toMatchObject({ ok: true, value: [{ status: 'created', lesson: 'created' }, { status: 'created', lesson: 'created' }] });
    expect(await service.mutate(teacherId, 'student-excel-import', body)).toEqual(result);
    const schedules = await prisma.schedule.findMany({ where: { teacherId }, include: { lessons: true } });
    expect(schedules).toHaveLength(1); expect(schedules[0].classFormat).toBe('small_group');
    expect(schedules[0].lessons.map(lesson => lesson.status).sort()).toEqual(['absent', 'attended']);
    expect(await prisma.lessonLedgerEntry.findMany({ where: { teacherId } })).toMatchObject([{ entryType: 'attendance_deduction', lessonDelta: -1 }]);
  });
  it('小班有同名学生无法归属时，不写入不完整的课程', async () => {
    const teacherId = randomUUID(), cipher = createFieldCipher(loadEncryptionKey().key);
    const service = createWorkspaceWebService({ getClient: async () => withChangelog(prisma, createChangelogService(prisma, cipher)) as unknown as PrismaClient });
    await prisma.student.create({ data: { teacherId, name: '已存在', grade: '' } });
    const lesson = { day: '2026-01-03', start: '16:00', end: '17:00', format: '小班', status: '出勤', deduction: 1 };
    const result = await service.mutate(teacherId, 'student-excel-import', { clientRequestId: randomUUID(), expectedTeacherId: teacherId, rows: [
      { row: 2, name: '新学生甲', grade: '', lesson }, { row: 3, name: '新学生乙', grade: '', lesson }, { row: 4, name: '已存在', grade: '', lesson },
    ] });
    expect(result).toMatchObject({ ok: true, value: [{ lesson: 'invalid' }, { lesson: 'invalid' }, { status: 'duplicate' }] });
    expect(await prisma.schedule.count({ where: { teacherId } })).toBe(0);
  });
});
