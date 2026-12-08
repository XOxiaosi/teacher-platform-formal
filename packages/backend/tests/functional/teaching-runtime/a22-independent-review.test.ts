import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createTeachingContentService } from '../../../src/features/teaching-content/index.js';
import { createTeachingDocumentIoRouter } from '../../../src/app/routes/teaching-document-io.routes.js';
import { parseTeachingDocument } from '../../../src/features/teaching-documents/index.js';
import { createCoreRouteDependencies } from '../../../src/app/composition/core-route-dependencies.js';
import { createPaymentRouter } from '../../../src/app/routes/payments.routes.js';
import { createLessonCompletionUseCase } from '../../../src/app/use-cases/lesson-completion/index.js';
import { createLessonLedgerService } from '../../../src/features/payments/index.js';

let database: IsolatedPostgres;
const cipher = createFieldCipher(loadEncryptionKey().key);
beforeAll(async () => { database = await createIsolatedPostgres(); });
afterAll(async () => { await database?.cleanup(); });
function teacherApp() {
  const app = express();
  app.use((req, _res, next) => { const teacher = req.header('x-synthetic-teacher'); if (teacher) Object.assign(req, { teacherId: teacher }); next(); });
  return app;
}
function contentApp() {
  const service = createTeachingContentService({ getClient: async () => database.prisma, cipher });
  const app = teacherApp(); app.use(createTeachingDocumentIoRouter(service)); return { app, service };
}

describe('independent A22 formal persistence review', () => {
  it('downloads editable PPTX from the selected report version and rejects other teachers and recycled reports', async () => {
    const { app, service } = contentApp();
    const teacherId = randomUUID();
    const payload = (bullet: string) => ({ title: '电学讲评报告', markdown: '仅供教师查看的学情正文',
      presentation: { title: '电学讲评', slides: [{ title: '量程', bullets: [bullet] }] } });
    const created = await service.create({ teacherId, kind: 'learning_report', requestId: randomUUID(), payload: payload('先检查电压表量程') });
    if (!created.ok) throw new Error(created.error.message);
    const { id, version } = created.value;
    expect(await service.update({ teacherId, id, requestId: randomUUID(), expectedVersion: version, payload: payload('再次检查接线') })).toMatchObject({ ok: true });
    const download = (teacher: string) => request(app).get(`/teaching-content/documents/${id}/download?format=pptx&version=${version}`)
      .set('x-synthetic-teacher', teacher).buffer(true).parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
        res.on('error', done);
      });
    const result = await download(teacherId);
    expect(result.status).toBe(200);
    expect(result.headers['cache-control']).toBe('private, no-store');
    const parsed = await parseTeachingDocument(result.body, '电学讲评.pptx', result.headers['content-type']);
    expect(parsed.text).toContain('先检查电压表量程');
    expect(parsed.text).not.toMatch(/再次检查接线|仅供教师查看/u);
    expect((await download(randomUUID())).status).toBe(404);
    expect(await service.remove({ teacherId, id, expectedVersion: version + 1, requestId: randomUUID() })).toMatchObject({ ok: true });
    expect((await download(teacherId)).status).toBe(404);
  });

  it('uploads and downloads original bytes through the actual I/O route, deduplicates retries and isolates teachers', async () => {
    const { app } = contentApp(); const teacher = randomUUID(); const original = '这是合成原件，不能被替换为示例。';
    const upload = (clientRequestId: string) => request(app).post('/teaching-content/upload').set('x-synthetic-teacher', teacher)
      .set('Content-Type', 'application/octet-stream').set('x-client-request-id', clientRequestId).set('x-file-name', encodeURIComponent('合成.txt')).send(Buffer.from(original));
    const first = await upload(randomUUID()); const second = await upload(randomUUID());
    expect(first.status).toBe(201); expect(second.status).toBe(201);
    expect(second.body.data.id).toBe(first.body.data.id);
    expect(await database.prisma.teachingContentDocument.count({ where: { teacherId: teacher } })).toBe(1);
    const id = first.body.data.id;
    const downloaded = await request(app).get(`/teaching-content/documents/${id}/download?format=original`).set('x-synthetic-teacher', teacher);
    expect(downloaded.status).toBe(200); expect(downloaded.text).toBe(original);
    expect(downloaded.headers['cache-control']).toBe('private, no-store');
    expect((await request(app).get(`/teaching-content/documents/${id}/download?format=original`).set('x-synthetic-teacher', randomUUID())).status).toBe(404);
    const anonymous = await request(app).get(`/teaching-content/documents/${id}/download?format=original`);
    expect(anonymous.status).toBe(400); // This isolated route uses the teacher helper; full app auth runs before it.
    expect(anonymous.body).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
  });

  it('never reports a deleted upload as newly saved while leaving it hidden in the recycle bin', async () => {
    const { app, service } = contentApp(); const teacher = randomUUID();
    const upload = () => request(app).post('/teaching-content/upload').set('x-synthetic-teacher', teacher)
      .set('Content-Type', 'application/octet-stream').set('x-client-request-id', randomUUID()).set('x-file-name', encodeURIComponent('重新上传.txt')).send(Buffer.from('合成正文'));
    const saved = await upload(); expect(saved.status).toBe(201);
    const row = saved.body.data;
    expect(await service.remove({ teacherId: teacher, id: row.id, expectedVersion: row.version, requestId: randomUUID() })).toMatchObject({ ok: true });
    const retried = await upload();
    if (retried.status < 400) {
      const stored = await database.prisma.teachingContentDocument.findUniqueOrThrow({ where: { id: retried.body.data.id } });
      expect(stored.deletedAtTs).toBeNull();
      const list = await service.list({ teacherId: teacher, kind: 'resource' });
      expect(list).toMatchObject({ ok: true, value: { items: [expect.objectContaining({ id: stored.id })] } });
    } else expect(retried.body.ok).toBe(false);
  });

  it('records real debt and offsets it using teacher-scoped formal payment HTTP commands with exactly one purchase per request', async () => {
    const db = database.prisma; const teacherId = randomUUID();
    const student = await db.student.create({ data: { teacherId, name: '合成欠课同学', grade: '初二' } });
    const schedule = await db.schedule.create({ data: { teacherId, studentId: student.id, type: 'lesson', title: '合成课',
      scheduledStartTs: new Date('2032-10-01T10:00:00Z'), scheduledEndTs: new Date('2032-10-01T11:00:00Z'), status: 'planned',
      participants: { create: [{ teacherId, studentId: student.id }] } } });
    const attendance = { teacherId, scheduleId: schedule.id, attendance: [{ studentId: student.id, status: 'attended' as const, deductionUnits: 3, expectedBalance: 0 }] };
    const lessons = createLessonCompletionUseCase({ getClient: async () => db, cipher });
    expect(await lessons.completeLesson(attendance)).toMatchObject({ ok: true });
    expect(await lessons.completeLesson(attendance)).toMatchObject({ ok: true });
    const ledger = createLessonLedgerService({ getClient: async () => db, cipher });
    expect(await ledger.calculateBalance({ teacherId, studentId: student.id })).toMatchObject({ ok: true, value: { remaining: -3 } });
    const app = teacherApp(); app.use(express.json()); app.use(createPaymentRouter(createCoreRouteDependencies(db, { localSafeMode: true }).payments));
    const pay = (clientRequestId: string) => request(app).post('/payments').set('x-synthetic-teacher', teacherId)
      .send({ clientRequestId, studentId: student.id, amount: 20000, lessonCount: 2, paidAt: '2032-10-02T10:00:00Z' });
    const key = randomUUID(); expect((await pay(key)).status).toBe(201); expect((await pay(key)).status).toBe(201);
    expect(await ledger.calculateBalance({ teacherId, studentId: student.id })).toMatchObject({ ok: true, value: { remaining: -1 } });
    expect((await pay(randomUUID())).status).toBe(201);
    expect(await ledger.calculateBalance({ teacherId, studentId: student.id })).toMatchObject({ ok: true, value: { remaining: 1 } });
    expect(await db.payment.count({ where: { teacherId } })).toBe(2);
    expect(await db.lessonLedgerEntry.count({ where: { teacherId, entryType: 'purchase' } })).toBe(2);
    expect(await db.lessonLedgerEntry.count({ where: { teacherId, entryType: 'attendance_deduction' } })).toBe(1);
  });
});
