import { randomBytes } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeachingContentService } from '../../../src/features/teaching-content/index.js';
import { createContentSourceAccess } from '../../../src/app/composition/teaching-content-access.js';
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
  const report = value(await master.create({ teacherId: owner, requestId: 'report', kind: 'learning_report', studentId: studentA.id, visibility: 'shared', payload: { title: '授权学情', markdown: '薄弱点' } }));
  const hidden = value(await master.create({ teacherId: owner, requestId: 'hidden', kind: 'learning_report', studentId: studentB.id, visibility: 'shared', payload: { title: '未授权学情', markdown: '未授权学生内容' } }));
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

it('分库私有学生资料须明确共享且scope和学生授权同时匹配，撤回共享或删除立即阻断全部读取与引用', async () => {
  const studentA = await clients[0].student.create({ data: { teacherId: owner, name: '显式共享授权学生', grade: '初三' } });
  const studentB = await clients[0].student.create({ data: { teacherId: owner, name: '显式共享未授权学生', grade: '初三' } });
  const privateReport = value(await master.create({ teacherId: owner, requestId: 'visibility-private-report', kind: 'learning_report', studentId: studentA.id,
    payload: { title: '私有学情', markdown: '私有正文' } }));
  const privateOriginal = value(await master.create({ teacherId: owner, requestId: 'visibility-private-original', kind: 'resource', studentId: studentA.id,
    payload: { title: '私有原件', extractedText: '私有提取正文', originalBase64: Buffer.from('private-original').toString('base64') } }));
  const sharedReport = value(await master.create({ teacherId: owner, requestId: 'visibility-shared-report', kind: 'learning_report', studentId: studentA.id, visibility: 'shared',
    payload: { title: '明确共享学情', markdown: '共享正文' } }));
  const unassigned = value(await master.create({ teacherId: owner, requestId: 'visibility-unassigned', kind: 'learning_report', studentId: studentB.id, visibility: 'shared',
    payload: { title: '未授权学生学情', markdown: '仍然禁止' } }));
  const excludedScope = value(await master.create({ teacherId: owner, requestId: 'visibility-excluded-scope', kind: 'exam', studentId: studentA.id, visibility: 'shared',
    payload: { title: '未授权测评范围', questions: [{ id: '1', fullScore: 10, type: '计算', knowledgePoints: ['电流'] }] } }));
  const grant = value(await master.grant({ teacherId: owner, collaboratorTeacherId: assistant, scopes: ['resources', 'artifacts', 'annotations'], studentIds: [studentA.id], requestId: 'visibility-grant' }));
  const helperOptions = options(assistant);
  const sourceAccess = createContentSourceAccess(helperOptions.getClient, helperOptions);
  let attempt = 0;
  async function denied(id: string, version: number) {
    expect(value(await helper.list({ teacherId: assistant, ownerTeacherId: owner })).items.map(row => row.id)).not.toContain(id);
    expect(value(await helper.context({ teacherId: assistant, ownerTeacherId: owner })).items.map(row => row.id)).not.toContain(id);
    expect(await helper.get({ teacherId: assistant, ownerTeacherId: owner, id })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await helper.get({ teacherId: assistant, id, version })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await sourceAccess.contentVersion(assistant, id)).toBeNull();
    expect(await helper.annotate({ teacherId: assistant, targetId: id, markdown: '不应写入的备注', requestId: `visibility-denied-note-${++attempt}` })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    for (const reference of [{ sourceDocuments: [{ id, version }] }, { sourceDocumentIds: [id] }]) {
      expect(await helper.create({ teacherId: assistant, requestId: `visibility-denied-source-${++attempt}`, kind: 'exercise',
        payload: { title: '不得引用未授权来源', markdown: '禁止保存', ...reference } })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    }
  }
  for (const document of [privateReport, privateOriginal, unassigned, excludedScope]) await denied(document.id, document.version);
  expect(await helper.getOriginal({ teacherId: assistant, id: privateOriginal.id })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  expect(value(await master.get({ teacherId: owner, id: privateReport.id })).payload.markdown).toBe('私有正文');
  expect(value(await master.getOriginal({ teacherId: owner, id: privateOriginal.id })).base64).toBe(Buffer.from('private-original').toString('base64'));
  expect(value(await helper.get({ teacherId: assistant, id: sharedReport.id })).payload.markdown).toBe('共享正文');
  expect(value(await helper.list({ teacherId: assistant, ownerTeacherId: owner })).items.map(row => row.id)).toContain(sharedReport.id);
  expect(value(await helper.context({ teacherId: assistant, ownerTeacherId: owner })).items.map(row => row.id)).toContain(sharedReport.id);
  expect(await sourceAccess.contentVersion(assistant, sharedReport.id)).toBe(sharedReport.updatedAt);
  expect(value(await helper.create({ teacherId: assistant, requestId: 'visibility-allowed-source', kind: 'exercise',
    payload: { title: '合法引用', markdown: '基于共享正文', sourceDocuments: [{ id: sharedReport.id, version: sharedReport.version }] } })).payload.sourceReferences)
    .toEqual([{ documentId: sharedReport.id, version: sharedReport.version, title: sharedReport.payload.title }]);
  const withdrawn = value(await master.update({ teacherId: owner, id: sharedReport.id, expectedVersion: sharedReport.version, visibility: 'private', requestId: 'visibility-withdraw', payload: sharedReport.payload }));
  await denied(withdrawn.id, sharedReport.version);
  expect(value(await master.get({ teacherId: owner, id: withdrawn.id })).visibility).toBe('private');
  const published = value(await master.update({ teacherId: owner, id: privateOriginal.id, expectedVersion: privateOriginal.version, visibility: 'shared', requestId: 'visibility-publish-original', payload: privateOriginal.payload }));
  expect(value(await helper.getOriginal({ teacherId: assistant, id: published.id })).base64).toBe(Buffer.from('private-original').toString('base64'));
  const note = value(await helper.annotate({ teacherId: assistant, targetId: published.id, markdown: '授权后可以备注', requestId: 'visibility-allowed-note' }));
  expect(note.parentId).toBe(published.id);
  expect(value(await helper.get({ teacherId: assistant, id: note.id })).id).toBe(note.id);
  const originalWithdrawn = value(await master.update({ teacherId: owner, id: published.id, expectedVersion: published.version, visibility: 'private', requestId: 'visibility-withdraw-original', payload: published.payload }));
  await denied(note.id, note.version);
  expect(value(await master.get({ teacherId: owner, id: note.id })).id).toBe(note.id);
  expect(value(await master.annotations({ teacherId: owner, targetId: published.id })).items.map(row => row.id)).toContain(note.id);
  expect(await helper.annotations({ teacherId: assistant, targetId: published.id })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  const republished = value(await master.update({ teacherId: owner, id: published.id, expectedVersion: originalWithdrawn.version, visibility: 'shared', requestId: 'visibility-republish-original', payload: originalWithdrawn.payload }));
  expect(value(await helper.get({ teacherId: assistant, id: note.id })).id).toBe(note.id);
  const deleted = value(await master.remove({ teacherId: owner, id: published.id, expectedVersion: republished.version, requestId: 'visibility-delete-original' }));
  await denied(published.id, republished.version);
  await denied(note.id, note.version);
  expect(await helper.getOriginal({ teacherId: assistant, id: published.id })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  expect(value(await master.list({ teacherId: owner, deleted: true })).items.map(row => row.id)).toContain(published.id);
  value(await master.restore({ teacherId: owner, id: published.id, expectedVersion: deleted.version, requestId: 'visibility-restore-original' }));
  expect(value(await helper.get({ teacherId: assistant, id: note.id })).id).toBe(note.id);
  value(await master.revoke({ teacherId: owner, id: grant.id, requestId: 'visibility-revoke' }));
  expect(await helper.get({ teacherId: assistant, id: note.id })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  expect(await helper.list({ teacherId: assistant, ownerTeacherId: owner })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  expect(value(await master.get({ teacherId: owner, id: note.id })).id).toBe(note.id);
  expect(await clients[1].teachingContentDocument.count({ where: { teacherId: assistant } })).toBe(1);
  expect(acquired).toBe(released);
});
