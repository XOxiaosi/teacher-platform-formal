import { randomBytes } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeachingContentService } from '../../../src/features/teaching-content/index.js';
import { loadDatabaseUrl, psqlMaintenance, quoteIdentifier, runMigrateDeploy, withDatabase } from '../../../../ops/lib/pg-utils.mjs';

const base = new URL(loadDatabaseUrl()); const suffix = randomBytes(5).toString('hex');
const shared = new PrismaClient(); const owner = `content_owner_${suffix}`; const assistant = `content_helper_${suffix}`;
const dbNames = [`teacher_db_content_owner_${suffix}`, `teacher_db_content_helper_${suffix}`];
const clients = dbNames.map(name => new PrismaClient({ datasources: { db: { url: withDatabase(base, name).toString() } } }));
const routed: string[] = [];
let acquired = 0; let released = 0;
const options = (caller: string) => ({ getClient: async () => caller === owner ? clients[0] : clients[1], registryClient: shared,
  getOwnerClient: async (id: string) => {
    routed.push(id); if (id !== owner && id !== assistant) throw new Error('UNAUTHORIZED_ROUTE'); acquired++;
    return { client: id === owner ? clients[0] : clients[1], release: () => { released++; } };
  } });
const master = createTeachingContentService(options(owner)); const helper = createTeachingContentService(options(assistant));
function value<T>(result: { ok: true; value: T } | { ok: false; error: unknown }) { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; }

beforeAll(async () => {
  for (const name of dbNames) {
    if (!/^teacher_db_content_[a-z0-9_]+$/.test(name) || name === base.pathname.slice(1)) throw new Error('Unsafe synthetic DB');
    psqlMaintenance(withDatabase(base, 'postgres'), `CREATE DATABASE ${quoteIdentifier(name)}`); runMigrateDeploy(withDatabase(base, name));
  }
  for (const [index, id] of [owner, assistant].entries()) await shared.teacherRegistry.create({ data: { id, email: `${id}@example.invalid`, displayName: '分库合成教师', passwordHash: 'synthetic-only', databaseName: dbNames[index] } });
});
afterAll(async () => {
  for (const client of clients) await client.$disconnect();
  await shared.teachingContentGrant.deleteMany({ where: { ownerTeacherId: owner } });
  await shared.teachingContentReceipt.deleteMany({ where: { teacherId: { in: [owner, assistant] } } });
  await shared.teacherRegistry.deleteMany({ where: { id: { in: [owner, assistant] } } }); await shared.$disconnect();
  for (const name of dbNames) {
    psqlMaintenance(withDatabase(base, 'postgres'), `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${name}' AND pid<>pg_backend_pid()`);
    psqlMaintenance(withDatabase(base, 'postgres'), `DROP DATABASE IF EXISTS ${quoteIdentifier(name)}`);
  }
});

it('共享授权库协调两个独立教师业务库：仅授权后路由，按scope和学生过滤，备注回写主教师库且撤权立即生效', async () => {
  const studentA = await clients[0].student.create({ data: { teacherId: owner, name: '授权学生', grade: '初三' } });
  const studentB = await clients[0].student.create({ data: { teacherId: owner, name: '未授权学生', grade: '初三' } });
  const resource = value(await master.create({ teacherId: owner, requestId: 'resource', kind: 'resource', visibility: 'shared', payload: { title: '共享资料', extractedText: '电学', originalBase64: Buffer.from('original').toString('base64') } }));
  const report = value(await master.create({ teacherId: owner, requestId: 'report', kind: 'learning_report', studentId: studentA.id, payload: { title: '授权学情', markdown: '薄弱点' } }));
  const hidden = value(await master.create({ teacherId: owner, requestId: 'hidden', kind: 'learning_report', studentId: studentB.id, payload: { title: '未授权学情', markdown: '私有内容' } }));
  expect(await helper.get({ teacherId: assistant, id: resource.id, ownerTeacherId: owner })).toMatchObject({ ok: false });
  expect(await helper.list({ teacherId: assistant, ownerTeacherId: 'unknown-owner' })).toMatchObject({ ok: false });
  expect(routed).toEqual([]);
  const grant = value(await master.grant({ teacherId: owner, collaboratorEmail: `${assistant}@example.invalid`, scopes: ['resources', 'artifacts', 'annotations'], studentIds: [studentA.id], requestId: 'grant' }));
  expect(await shared.teachingContentGrant.count({ where: { ownerTeacherId: owner } })).toBe(1);
  expect(await clients[0].teachingContentGrant.count()).toBe(0);
  expect(await clients[1].teachingContentGrant.count()).toBe(0);
  expect(value(await helper.list({ teacherId: assistant, ownerTeacherId: owner })).items.map(item => item.id)).toEqual(expect.arrayContaining([resource.id, report.id]));
  expect(await helper.get({ teacherId: assistant, id: hidden.id })).toMatchObject({ ok: false });
  expect(value(await helper.getOriginal({ teacherId: assistant, id: resource.id })).base64).toBe(Buffer.from('original').toString('base64'));
  expect(value(await helper.context({ teacherId: assistant, ownerTeacherId: owner })).items.map(item => item.id)).toEqual(expect.arrayContaining([resource.id, report.id]));
  expect(await helper.update({ teacherId: assistant, id: report.id, expectedVersion: 1, requestId: 'unauthorized-update', payload: { title: '越权', markdown: '禁止' } })).toMatchObject({ ok: false });
  const noteInput = { teacherId: assistant, targetId: report.id, markdown: '建议关注计算单位', requestId: 'annotation' };
  const note = value(await helper.annotate(noteInput)); expect(note.teacherId).toBe(owner);
  expect(value(await helper.annotate(noteInput)).id).toBe(note.id);
  expect(value(await master.annotations({ teacherId: owner, targetId: report.id })).items[0].payload.authorTeacherId).toBe(assistant);
  expect(await clients[1].teachingContentDocument.count()).toBe(0);
  await shared.teacherRegistry.update({ where: { id: owner }, data: { status: 'disabled' } });
  expect(await helper.get({ teacherId: assistant, id: resource.id, ownerTeacherId: owner })).toMatchObject({ ok: false });
  await shared.teacherRegistry.update({ where: { id: owner }, data: { status: 'active' } });
  value(await master.revoke({ teacherId: owner, id: grant.id, requestId: 'revoke' }));
  routed.length = 0;
  expect(await helper.get({ teacherId: assistant, id: resource.id, ownerTeacherId: owner })).toMatchObject({ ok: false });
  expect(await helper.list({ teacherId: assistant, ownerTeacherId: owner })).toMatchObject({ ok: false });
  expect(await helper.annotate({ ...noteInput, requestId: 'after-revoke' })).toMatchObject({ ok: false });
  expect(routed).toEqual([]);
  expect(acquired).toBe(released);
});
