/** Exercises the real SQL -> chunk storage -> decrypted ZIP path in a synthetic cluster. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { main } from '../scripts/export-teacher-readable.mjs';
import { main as storedMain, assertCurrentMedia, guardMediaExport } from '../scripts/export-teacher-data.mjs';

if (!process.env.TEACHER_PLATFORM_ISOLATED_TEST_HARNESS?.startsWith('teacher-platform-pg17:')) throw new Error('Synthetic PostgreSQL harness required');

test('readable export SQL and ZIP contain a complete chunked original and teacher-visible support replies', async () => {
  const prisma = new PrismaClient();
  const root = await mkdtemp(join(tmpdir(), 'ops-readable-integration-'));
  const teacherId = `readable_${randomBytes(8).toString('hex')}`;
  const key = Buffer.alloc(32, 53);
  const envKeys = ['STORAGE_BACKEND', 'STORAGE_LOCAL_ROOT', 'ENCRYPTION_KEY', 'MEDIA_ENCRYPTION_KEY'];
  const previous = Object.fromEntries(envKeys.map(name => [name, process.env[name]]));
  const chunkPaths = [`media/${teacherId}/asset/chunk-0`, `media/${teacherId}/asset/chunk-1`];
  const parts = [Buffer.from('合成文档：第一块\n'), Buffer.from('第二块，必须完整导出。')];
  const original = Buffer.concat(parts);
  try {
    process.env.STORAGE_BACKEND = 'local';
    process.env.STORAGE_LOCAL_ROOT = join(root, 'storage');
    process.env.ENCRYPTION_KEY = key.toString('hex');
    process.env.MEDIA_ENCRYPTION_KEY = key.toString('hex');
    await prisma.teacherRegistry.create({ data: { id: teacherId, email: `${teacherId}@example.invalid`, displayName: 'Synthetic', passwordHash: 'SECRET_PASSWORD', databaseName: 'teacher_platform' } });
    await prisma.userRequirement.create({ data: {
      id: `${teacherId}_support`, teacherId, submissionKey: 'SECRET_SUBMISSION', submissionFingerprint: 'SECRET_FINGERPRINT', contextSummary: '合成问题', verbatimQuote: '原始问题', category: 'bug_report', sourceType: 'support_form', occurredAtTs: new Date(),
      replies: { create: { teacherId, requestKey: 'SECRET_REQUEST', actorEmail: 'SECRET_ADMIN@example.invalid', body: '公开回复' } },
    } });
    await prisma.mediaAsset.create({ data: {
      id: `${teacherId}_asset`, teacherId, mediaType: 'document', mimeType: 'text/plain', originalPath: chunkPaths[0], chunkPaths,
      encryptionVersion: 'aes-256-gcm', sha256: createHash('sha256').update(original).digest('hex'), sizeBytes: original.length,
    } });
    const preference = { background: '合成教学背景', expression: '简洁表达' };
    const preferenceIv = randomBytes(12);
    const preferenceCipher = createCipheriv('aes-256-gcm', key, preferenceIv);
    const encryptedPreference = Buffer.concat([preferenceCipher.update(JSON.stringify(preference), 'utf8'), preferenceCipher.final()]);
    await prisma.teacherWorkspacePreference.create({ data: { teacherId, teachingRevision: 4,
      teachingPreferences: `enc:v1:${preferenceIv.toString('base64')}:${preferenceCipher.getAuthTag().toString('base64')}:${encryptedPreference.toString('base64')}` } });
    await mkdir(join(process.env.STORAGE_LOCAL_ROOT, 'media', teacherId, 'asset'), { recursive: true });
    for (const [index, plain] of parts.entries()) {
      const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
      await writeFile(join(process.env.STORAGE_LOCAL_ROOT, chunkPaths[index]), Buffer.concat([Buffer.from('TPMEDENC'), Buffer.from([1]), iv, cipher.getAuthTag(), encrypted]));
    }
    const out = join(root, 'complete');
    const result = await main(['--teacher-id', teacherId, '--out', out, '--zip']);
    assert.equal(result.complete, true);
    assert.equal(result.mediaFiles, 1);
    assert.equal(result.mediaBytes, original.length);
    assert.deepEqual(await readFile(join(out, chunkPaths[0])), original);
    const reply = await readFile(join(out, 'tables/userrequirementreply.jsonl'), 'utf8');
    assert.match(reply, /公开回复/);
    assert.doesNotMatch(reply, /SECRET_|actorEmail|requestKey/);
    assert.doesNotMatch(await readFile(join(out, 'tables/userrequirement.jsonl'), 'utf8'), /SECRET_|submissionKey|submissionFingerprint/);
    assert.equal(existsSync(`${out}.zip`), true);
    const exportedPreference = JSON.parse(await readFile(join(out, 'tables/teacherworkspacepreference.jsonl'), 'utf8'));
    assert.deepEqual(exportedPreference.teachingPreferences, preference);
    assert.equal(exportedPreference.teachingRevision, 4);

    await rm(join(process.env.STORAGE_LOCAL_ROOT, chunkPaths[1]));
    const failed = join(root, 'missing');
    await assert.rejects(() => main(['--teacher-id', teacherId, '--out', failed, '--zip']), /媒体原件缺失/);
    assert.equal(existsSync(join(failed, 'manifest.json')), false);
    assert.equal(existsSync(join(failed, chunkPaths[0])), false);
    assert.equal(existsSync(`${failed}.zip`), false);

    const check = () => assertCurrentMedia(new URL(process.env.DATABASE_URL), 'teacher_platform', teacherId, [`${teacherId}_asset`]);
    const racingOut = join(root, 'racing'); await mkdir(racingOut);
    await assert.rejects(() => guardMediaExport(check, async () => {
      await writeFile(join(racingOut, 'manifest.json'), 'synthetic staged manifest');
      await writeFile(`${racingOut}.zip`, 'synthetic staged zip');
      await prisma.mediaAsset.update({ where: { id: `${teacherId}_asset` }, data: { orphanStatus: 'redacted', originalPath: '', chunkPaths: [] } });
    }, { outDir: racingOut, paths: ['manifest.json'], getZipPath: () => `${racingOut}.zip` }), /媒体已删除/);
    assert.equal(existsSync(`${racingOut}.zip`), false);
    assert.equal(existsSync(join(racingOut, 'manifest.json')), false);
    assert.throws(check, /媒体已删除/);
    for (const [label, exportMain] of [['readable', main], ['stored', storedMain]]) {
      const deletedOut = join(root, `deleted-${label}`);
      await exportMain(['--teacher-id', teacherId, '--out', deletedOut, '--zip']);
      const manifest = JSON.parse(await readFile(join(deletedOut, 'manifest.json'), 'utf8'));
      assert.equal(manifest.media.length, 1);
      assert.deepEqual({ ...manifest.media[0], note: undefined }, { assetId: `${teacherId}_asset`, teacherId, status: 'deleted', sizeBytes: 0, note: undefined });
      assert.equal(existsSync(join(deletedOut, 'media')), false);
      assert.equal(existsSync(`${deletedOut}.zip`), true);
    }
  } finally {
    for (const name of envKeys) { if (previous[name] === undefined) delete process.env[name]; else process.env[name] = previous[name]; }
    await prisma.mediaAsset.deleteMany({ where: { teacherId } });
    await prisma.userRequirement.deleteMany({ where: { teacherId } });
    await prisma.teacherWorkspacePreference.deleteMany({ where: { teacherId } });
    await prisma.teacherRegistry.deleteMany({ where: { id: teacherId } });
    await prisma.$disconnect();
    await rm(root, { recursive: true, force: true });
  }
});
