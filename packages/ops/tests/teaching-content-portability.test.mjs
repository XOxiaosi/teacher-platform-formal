import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { main as exportReadable } from '../scripts/export-teacher-readable.mjs';
import { inspectImport, restoreImport } from '../lib/teacher-import.mjs';
import { decryptReadableJson } from '../lib/teacher-export-readable.mjs';
import { EXPORT_POLICY } from '../lib/teacher-export-policy.mjs';
import { deleteTeacherRecord } from '../scripts/deactivate-teacher.mjs';

if (!process.env.TEACHER_PLATFORM_ISOLATED_TEST_HARNESS?.startsWith('teacher-platform-pg17:')) throw new Error('Synthetic PostgreSQL harness required');
function seal(value) {
  const key = Buffer.from(process.env.ENCRYPTION_KEY, 'hex'); const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return `enc:v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${data.toString('base64')}`;
}

test('teaching resources, encrypted originals, recognition manifests and versions round trip without restoring delegation or deleted feedback', async () => {
  const db = new PrismaClient(); const root = await mkdtemp(join(tmpdir(), 'teaching-content-export-'));
  const suffix = randomUUID().replaceAll('-', ''); const source = `content_src_${suffix}`; const target = `content_dst_${suffix}`; const peer = `content_peer_${suffix}`;
  const owners = [source, target, peer]; const key = Buffer.from(process.env.ENCRYPTION_KEY, 'hex');
  try {
    for (const id of owners) await db.teacherRegistry.create({ data: { id, email: `${id}@example.invalid`, displayName: '合成账号', passwordHash: 'synthetic-only', databaseName: 'teacher_platform' } });
    const student = await db.student.create({ data: { teacherId: source, name: '合成学情学生', grade: '初三' } });
    const resource = await db.teachingContentDocument.create({ data: { teacherId: source, kind: 'resource', visibility: 'shared', payloadCiphertext: seal({ title: '电学复习资料', extractedText: 'I=U/R', hasOriginal: true }) } });
    const originalBase64 = Buffer.from('synthetic word/pdf original bytes').toString('base64');
    await db.teachingContentOriginal.create({ data: { teacherId: source, documentId: resource.id, contentCiphertext: seal(originalBase64), recognitionCiphertext: seal({ pages: [], expectedPageCount: 0, warnings: [] }) } });
    const report = await db.teachingContentDocument.create({ data: { teacherId: source, kind: 'learning_report', studentId: student.id, payloadCiphertext: seal({ title: '学情报告', markdown: '真实统计', sourceDocuments: [{ id: resource.id, version: 1 }] }) } });
    const versionPayload = { id: report.id, teacherId: source, kind: 'learning_report', studentId: student.id, version: 1, payload: { title: '学情报告', markdown: '真实统计' } };
    await db.teachingContentVersion.create({ data: { teacherId: source, documentId: report.id, version: 1, snapshotCiphertext: seal(versionPayload) } });
    await db.teachingContentReceipt.create({ data: { teacherId: source, requestId: 'once', fingerprint: 'synthetic', resultCiphertext: seal(versionPayload) } });
    await db.teachingContentGrant.create({ data: { ownerTeacherId: source, collaboratorTeacherId: peer, permissionsCiphertext: seal({ scopes: ['resources'], studentIds: [] }) } });
    const deleted = await db.parentFeedback.create({ data: { teacherId: source, studentId: student.id, title: '已删除草稿', content: 'deleted synthetic', deletedAtTs: new Date() } });
    await db.feedbackDraftTask.create({ data: { teacherId: source, studentId: student.id, clientRequestId: 'revised', requestFingerprint: 'synthetic', status: 'saved', resultFeedbackId: deleted.id,
      requestCiphertext: seal({ studentId: student.id, autoSave: true }), draftCiphertext: seal({ title: '', content: '' }) } });
    const out = join(root, 'data'); await exportReadable(['--teacher-id', source, '--out', out, '--zip']);
    const bundle = await inspectImport(await readFile(`${out}.zip`));
    assert.equal(EXPORT_POLICY.TeachingContentGrant.source, 'excluded'); assert.equal(bundle.tables.TeachingContentDocument.length, 2);
    assert.equal(bundle.tables.TeachingContentOriginal[0].contentCiphertext, originalBase64);
    assert.equal(bundle.tables.ParentFeedback[0].deletedAtTs !== null, true);
    const receipt = await restoreImport(db, target, bundle); assert.equal(receipt.alreadyImported, false);
    const restoredOriginal = await db.teachingContentOriginal.findFirstOrThrow({ where: { teacherId: target } });
    assert.equal(decryptReadableJson(restoredOriginal.contentCiphertext, key), originalBase64);
    assert.deepEqual(decryptReadableJson(restoredOriginal.recognitionCiphertext, key), { pages: [], expectedPageCount: 0, warnings: [] });
    const restoredReport = await db.teachingContentDocument.findFirstOrThrow({ where: { teacherId: target, kind: 'learning_report' } });
    assert.notEqual(restoredReport.studentId, student.id);
    const snapshot = await db.teachingContentVersion.findFirstOrThrow({ where: { teacherId: target, documentId: restoredReport.id } });
    assert.equal(decryptReadableJson(snapshot.snapshotCiphertext, key).id, restoredReport.id);
    assert.equal(decryptReadableJson(snapshot.snapshotCiphertext, key).teacherId, target);
    assert.equal(await db.teachingContentGrant.count({ where: { ownerTeacherId: target } }), 0);
    const restoredDeleted = await db.parentFeedback.findFirstOrThrow({ where: { teacherId: target } }); assert.ok(restoredDeleted.deletedAtTs);
    assert.equal((await db.feedbackDraftTask.findFirstOrThrow({ where: { teacherId: target } })).resultFeedbackId, restoredDeleted.id);
  } finally {
    await db.teachingContentGrant.deleteMany({ where: { ownerTeacherId: { in: owners } } });
    await db.teachingContentReceipt.deleteMany({ where: { teacherId: { in: owners } } });
    await db.teachingContentDocument.deleteMany({ where: { teacherId: { in: owners } } });
    await db.feedbackDraftTask.deleteMany({ where: { teacherId: { in: owners } } });
    await db.parentFeedback.deleteMany({ where: { teacherId: { in: owners } } });
    await db.webMutationReceipt.deleteMany({ where: { teacherId: { in: owners } } });
    await db.student.deleteMany({ where: { teacherId: { in: owners } } });
    await db.teacherRegistry.deleteMany({ where: { id: { in: owners } } }); await db.$disconnect();
    await rm(root, { recursive: true, force: true });
  }
});

test('account deactivation removes owned teaching originals and both directions of delegated consent while preserving another owner', async () => {
  const db = new PrismaClient(); const suffix = randomUUID().replaceAll('-', ''); const owner = `deact_content_${suffix}`; const peer = `deact_peer_${suffix}`;
  try {
    for (const id of [owner, peer]) await db.teacherRegistry.create({ data: { id, email: `${id}@example.invalid`, displayName: 'Synthetic', passwordHash: 'synthetic', databaseName: 'teacher_platform' } });
    const source = await db.teachingContentDocument.create({ data: { teacherId: owner, kind: 'resource', payloadCiphertext: seal({ title: 'owner' }) } });
    await db.teachingContentOriginal.create({ data: { teacherId: owner, documentId: source.id, contentCiphertext: seal('original') } });
    await db.teachingContentReceipt.create({ data: { teacherId: owner, requestId: 'once', fingerprint: 'synthetic', resultCiphertext: seal({ id: source.id }) } });
    const other = await db.teachingContentDocument.create({ data: { teacherId: peer, kind: 'resource', payloadCiphertext: seal({ title: 'peer' }) } });
    for (const [a, b] of [[owner, peer], [peer, owner]]) await db.teachingContentGrant.create({ data: { ownerTeacherId: a, collaboratorTeacherId: b, permissionsCiphertext: seal({ scopes: ['resources'], studentIds: [] }) } });
    assert.equal(deleteTeacherRecord(new URL(process.env.DATABASE_URL), owner), true);
    assert.equal(await db.teachingContentDocument.count({ where: { teacherId: owner } }), 0);
    assert.equal(await db.teachingContentOriginal.count({ where: { teacherId: owner } }), 0);
    assert.equal(await db.teachingContentReceipt.count({ where: { teacherId: owner } }), 0);
    assert.equal(await db.teachingContentGrant.count({ where: { OR: [{ ownerTeacherId: owner }, { collaboratorTeacherId: owner }] } }), 0);
    assert.equal((await db.teachingContentDocument.findUniqueOrThrow({ where: { id: other.id } })).teacherId, peer);
  } finally {
    await db.teachingContentGrant.deleteMany({ where: { ownerTeacherId: { in: [owner, peer] } } });
    await db.teachingContentReceipt.deleteMany({ where: { teacherId: { in: [owner, peer] } } });
    await db.teachingContentDocument.deleteMany({ where: { teacherId: { in: [owner, peer] } } });
    await db.teacherRegistry.deleteMany({ where: { id: { in: [owner, peer] } } }); await db.$disconnect();
  }
});
