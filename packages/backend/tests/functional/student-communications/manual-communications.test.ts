import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createCommunicationService } from '../../../src/features/student-communications/index.js';
import { registerCommunicationRecordRoutes } from '../../../src/app/routes/communication-records.routes.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';

let database: IsolatedPostgres; let prisma: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; }, 60000);
afterAll(async () => { await database?.cleanup(); });
const service = () => createCommunicationService({ getClient: async () => prisma, cipher });
function app(teacherId: string) {
  const server = express(); server.use(express.json()); server.use((req, _res, next) => { Object.assign(req, { teacherId }); next(); });
  const router = express.Router(); registerCommunicationRecordRoutes(router, service()); server.use(router); return server;
}
async function fixture() {
  const teacherId = randomUUID(); const student = await prisma.student.create({ data: { teacherId, name: '沟通同学', grade: '初二' } });
  const body = { clientRequestId: randomUUID(), summary: '家长说明本周作业情况，约定下次复查', occurredAt: '2026-10-02T18:20:00+08:00', direction: 'two_way', channel: 'phone', visibility: 'internal_only', parentConcerns: ['作业订正'], teacherResponses: ['下节课复查'], agreements: ['本周保留错题'], followUps: ['复查订正'], nextContactAt: '2026-10-04T12:00:00+08:00' };
  return { teacherId, studentId: student.id, url: `/students/${student.id}/communications`, body };
}

describe('manual communication workflow', () => {
  it('persists real facts and source association, replays once, records later results separately, and rejects stale follow-up edits', async () => {
    const f = await fixture(); const server = app(f.teacherId);
    const saved = await request(server).post(f.url).send(f.body).expect(201); const first = saved.body.data;
    expect(first.record).toMatchObject({ reviewStatus: 'confirmed', visibility: 'internal_only', occurredAt: '2026-10-02T10:20:00.000Z' });
    expect((await request(server).post(f.url).send(f.body).expect(201)).body.data).toEqual(first);
    expect(await prisma.studentRecord.count({ where: { teacherId: f.teacherId } })).toBe(1);
    const next = await request(server).post(f.url).send({ ...f.body, clientRequestId: randomUUID(), summary: '已完成复查，家长确认收到说明', relatedRecordId: first.record.id, followUps: [] }).expect(201);
    expect(next.body.data.record.structuredData).toEqual({ relatedRecordId: first.record.id });
    const patch = { expectedUpdatedAt: first.detail.updatedAtTs, followUps: [], nextContactAt: null };
    const updated = await request(server).patch(`${f.url}/${first.record.id}/follow-up`).send(patch).expect(200);
    expect(updated.body.data).toMatchObject({ followUps: [], nextContactAtTs: null, parentConcerns: ['作业订正'], agreements: ['本周保留错题'] });
    await request(server).patch(`${f.url}/${first.record.id}/follow-up`).send({ ...patch, followUps: ['覆盖新安排'] }).expect(409);
    const listed = await request(server).get(f.url).expect(200);
    expect(listed.body.data.total).toBe(2); expect(listed.body.data.items.find((item: any) => item.record.id === first.record.id).record.summary).toBe(f.body.summary);
    expect(await prisma.changeLog.count({ where: { teacherId: f.teacherId, targetType: 'CommunicationDetail', action: 'update' } })).toBe(1);
    const stored = await prisma.communicationDetail.findUniqueOrThrow({ where: { id: first.detail.id } });
    expect(JSON.stringify(stored.parentConcerns)).not.toContain('作业订正');
  });
  it('rejects foreign students/record links, spoofed identity fields, invalid dates and changed replay payloads', async () => {
    const f = await fixture(); const other = await fixture(); const server = app(f.teacherId);
    const existing = await request(server).post(f.url).send(f.body).expect(201);
    await request(server).post(other.url).send(f.body).expect(404);
    await request(server).post(f.url).send({ ...f.body, teacherId: other.teacherId }).expect(400);
    await request(server).post(f.url).send({ ...f.body, occurredAt: '2026-10-02T18:20' }).expect(400);
    await request(server).post(f.url).send({ ...f.body, occurredAt: '2026-02-31T18:20:00+08:00' }).expect(400);
    await request(server).post(f.url).send({ ...f.body, summary: '请求编号不能用于别的记录' }).expect(409);
    await request(app(other.teacherId)).post(other.url).send({ ...other.body, relatedRecordId: existing.body.data.record.id }).expect(404);
    await request(app(other.teacherId)).get(f.url).expect(404);
    await request(app(other.teacherId)).patch(`${f.url}/${existing.body.data.record.id}/follow-up`).send({ expectedUpdatedAt: existing.body.data.detail.updatedAtTs, followUps: [], nextContactAt: null }).expect(404);
    expect(await prisma.studentRecord.count({ where: { teacherId: { in: [f.teacherId, other.teacherId] } } })).toBe(1);
  });
  it('rolls back facts and receipt when audit writing fails', async () => {
    const f = await fixture(); const failing = createCommunicationService({ getClient: async () => prisma, cipher,
      changelogFactory: () => ({ recordChange: async () => { throw new Error('synthetic audit outage'); } }) });
    const result = await failing.createCommunicationRecord({ teacherId: f.teacherId, studentId: f.studentId, clientRequestId: f.body.clientRequestId, summary: f.body.summary, direction: 'two_way' });
    expect(result.ok).toBe(false); expect(await prisma.studentRecord.count({ where: { teacherId: f.teacherId } })).toBe(0);
    expect(await prisma.webMutationReceipt.count({ where: { teacherId: f.teacherId } })).toBe(0);
  });
  it.each(['rejected', 'superseded'])('keeps %s communication history readable but rejects updates to it', async (reviewStatus) => {
    const f = await fixture(); const server = app(f.teacherId);
    const saved = (await request(server).post(f.url).send(f.body).expect(201)).body.data;
    await prisma.studentRecord.update({ where: { id: saved.record.id }, data: { reviewStatus } });
    const before = await prisma.changeLog.count({ where: { teacherId: f.teacherId } });
    await request(server).patch(`${f.url}/${saved.record.id}/follow-up`).send({ expectedUpdatedAt: saved.detail.updatedAtTs, followUps: [], nextContactAt: null }).expect(400);
    const records = (await request(server).get(f.url).expect(200)).body.data.items;
    expect(records[0].record.reviewStatus).toBe(reviewStatus); expect(records[0].detail.followUps).toEqual(['复查订正']);
    expect(await prisma.changeLog.count({ where: { teacherId: f.teacherId } })).toBe(before);
  });
});
