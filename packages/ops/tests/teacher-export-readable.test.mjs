import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes, createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decryptReadableJson, decryptReadableMedia, decryptReadableText, loadReadableKeys, readableManifest, readableRow, writeReadableMediaAsset } from '../lib/teacher-export-readable.mjs';
import { guardMediaExport } from '../scripts/export-teacher-data.mjs';
import { createStoreOnlyZip } from '../lib/zip-writer.mjs';

const key = Buffer.alloc(32, 7);
function fieldCipher(plain, legacy = false) {
  const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]); const tag = cipher.getAuthTag();
  return legacy
    ? `v1:${iv.toString('base64')}:${encrypted.toString('base64')}:${tag.toString('base64')}`
    : `enc:v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}
function mediaCipher(plain) {
  const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]); const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from('TPMEDENC'), Buffer.from([1]), iv, tag, encrypted]);
}
const keys = { field: key, media: key };

test('打包中途失败清除本次半成品 ZIP，但保留并发创建的既有 ZIP', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ops-export-zip-failure-'));
  const out = join(root, 'out'); const zip = `${out}.zip`;
  let ownedZip = null;
  try {
    await mkdir(out);
    const run = () => guardMediaExport(() => {}, () => createStoreOnlyZip({ outputPath: zip, exclusive: true,
      onCreated: () => { ownedZip = zip; },
      entries: [{ name: 'private.txt', data: 'SYNTHETIC_PRIVATE_TEXT' }, { name: 'missing.txt', sourcePath: join(root, 'missing') }],
    }), { outDir: out, paths: [], getZipPath: () => ownedZip });
    await assert.rejects(run, /ENOENT/);
    assert.equal(existsSync(zip), false);
    ownedZip = null;
    await writeFile(zip, 'other exporter owns this');
    await assert.rejects(run, /EEXIST/);
    assert.equal(await readFile(zip, 'utf8'), 'other exporter owns this');
    assert.equal(ownedZip, null);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('教学背景与表达偏好可读解密并保留独立版本', () => {
  const preference = { background: '合成教师背景', expression: '简短自然' };
  const row = readableRow('TeacherWorkspacePreference', { teacherId: 'teacher_a', teachingPreferences: fieldCipher(JSON.stringify(preference)), teachingRevision: 3 }, keys);
  assert.deepEqual(row.teachingPreferences, preference);
  assert.equal(row.teachingRevision, 3);
  assert.throws(() => readableRow('TeacherWorkspacePreference', { teachingPreferences: 'enc:v1:broken' }, keys), /SAFETY_BLOCK/);
});

test('读取原件期间发生删除会撤销部分文件，完成前复查失败清理暂存包', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ops-export-delete-race-'));
  const out = join(root, 'out');
  const plain = Buffer.from('synthetic original');
  const path = 'media/teacher_a/asset/original';
  const row = { id: 'asset_a', teacherId: 'teacher_a', originalPath: path, chunkPaths: [], encryptionVersion: 'aes-256-gcm', sha256: createHash('sha256').update(plain).digest('hex'), sizeBytes: plain.length };
  let redacted = false;
  const check = () => { if (redacted) throw new Error('媒体已删除'); };
  try {
    await assert.rejects(() => writeReadableMediaAsset({ async get() { redacted = true; return mediaCipher(plain); } }, row, 'teacher_a', out, keys, check), /媒体已删除/);
    assert.equal(existsSync(join(out, path)), false);
    redacted = false;
    await mkdir(join(out, 'tables'), { recursive: true });
    const paths = ['tables/mediaasset.jsonl', 'account.json', 'manifest.json', path];
    await assert.rejects(() => guardMediaExport(check, async () => {
      for (const entry of paths) await writeFile(join(out, entry), 'synthetic');
      await writeFile(`${out}.zip`, 'synthetic zip');
      redacted = true;
    }, { outDir: out, paths, getZipPath: () => `${out}.zip` }), /媒体已删除/);
    for (const entry of paths) assert.equal(existsSync(join(out, entry)), false);
    assert.equal(existsSync(`${out}.zip`), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('readable 字段严格解密新旧格式并拒绝损坏密文', () => {
  assert.equal(decryptReadableText(fieldCipher('中文内容'), key), '中文内容');
  assert.equal(decryptReadableText(fieldCipher('legacy', true), key), 'legacy');
  assert.equal(decryptReadableText('旧系统明文', key), '旧系统明文');
  assert.throws(() => decryptReadableText('enc:v1:broken', key), /SAFETY_BLOCK/);
  assert.throws(() => decryptReadableJson(fieldCipher('not-json'), key), /SAFETY_BLOCK/);
  assert.deepEqual(decryptReadableJson(fieldCipher('{"a":1}'), key), { a: 1 });
});

test('readableRow 只按显式字段表转换，保留非加密字段', () => {
  const row = readableRow('ParentFeedback', {
    id: 'f1', title: fieldCipher('标题'), content: fieldCipher('正文'), parentName: null,
    requestFingerprint: 'a'.repeat(64), creationReceiptCiphertext: fieldCipher('{"version":1}'),
  }, keys);
  assert.deepEqual(row, {
    id: 'f1', title: '标题', content: '正文', parentName: null,
    requestFingerprint: 'a'.repeat(64), creationReceiptCiphertext: { version: 1 },
  });
});

test('readableRow 解密反馈草稿任务与尝试的全部密文 JSON 字段', () => {
  const task = readableRow('FeedbackDraftTask', {
    id: 'task-1', requestCiphertext: fieldCipher('{"studentId":"s1"}'),
    draftCiphertext: fieldCipher('{"content":"草稿"}'),
    generationCiphertext: fieldCipher('{"model":"deepseek"}'),
    errorCiphertext: fieldCipher('{"code":"TEMPORARY"}'),
  }, keys);
  assert.deepEqual(task, {
    id: 'task-1', requestCiphertext: { studentId: 's1' },
    draftCiphertext: { content: '草稿' },
    generationCiphertext: { model: 'deepseek' },
    errorCiphertext: { code: 'TEMPORARY' },
  });
  const attempt = readableRow('FeedbackDraftAttempt', {
    id: 'attempt-1', resultCiphertext: fieldCipher('{"title":"反馈"}'),
    errorCiphertext: fieldCipher('{"retryable":true}'),
  }, keys);
  assert.deepEqual(attempt, {
    id: 'attempt-1', resultCiphertext: { title: '反馈' },
    errorCiphertext: { retryable: true },
  });
});

test('readable media 解密后校验 sha256/大小，旧明文只在 encryptionVersion=null 时兼容', () => {
  const plain = Buffer.from('synthetic-media-中文');
  const row = { encryptionVersion: 'aes-256-gcm', sha256: createHash('sha256').update(plain).digest('hex'), sizeBytes: plain.length };
  assert.deepEqual(decryptReadableMedia(mediaCipher(plain), row, keys), plain);
  assert.deepEqual(decryptReadableMedia(plain, { ...row, encryptionVersion: null }, keys), plain);
  assert.throws(() => decryptReadableMedia(plain, row, keys), /SAFETY_BLOCK/);
  assert.throws(() => decryptReadableMedia(mediaCipher(plain), { ...row, sizeBytes: plain.length + 1 }, keys), /SAFETY_BLOCK/);
  assert.throws(() => decryptReadableMedia(mediaCipher(plain), { ...row, sha256: '0'.repeat(64) }, keys), /SAFETY_BLOCK/);
});

test('readable keys 和 manifest 明确要求可读表示与完整范围', () => {
  assert.deepEqual(loadReadableKeys({ ENCRYPTION_KEY: key.toString('hex') }), { field: key, media: null });
  assert.deepEqual(loadReadableKeys({ ENCRYPTION_KEY: key.toString('hex'), MEDIA_ENCRYPTION_KEY: key.toString('hex') }), { field: key, media: key });
  assert.throws(() => loadReadableKeys({}), /ENCRYPTION_KEY/);
  const manifest = readableManifest({ teacherId: 'teacher_a', databaseName: 'teacher_a', account: { email: 'a@example.invalid' }, tables: [], media: [] });
  assert.equal(manifest.version, '1.2');
  assert.equal(manifest.representation, 'readable');
  assert.equal(manifest.scope, 'records_and_media');
  assert.equal(manifest.complete, true);
});

test('chunked readable media reconstructs the complete original in metadata order', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ops-readable-chunks-'));
  try {
    const parts = [Buffer.from('完整-'), Buffer.from('原件-'), Buffer.from('中文')];
    const plain = Buffer.concat(parts);
    const chunkPaths = ['media/t1/a/chunk-2', 'media/t1/a/chunk-0', 'media/t1/a/chunk-1'];
    const stored = new Map(chunkPaths.map((path, i) => [path, mediaCipher(parts[i])]));
    const row = { teacherId: 't1', originalPath: chunkPaths[0], chunkPaths, encryptionVersion: 'aes-256-gcm', sizeBytes: plain.length, sha256: createHash('sha256').update(plain).digest('hex') };
    const reads = [];
    const result = await writeReadableMediaAsset({ async get(path) { reads.push(path); return stored.get(path); } }, row, 't1', root, keys);
    assert.deepEqual(reads, chunkPaths);
    assert.deepEqual(await readFile(join(root, row.originalPath)), plain);
    assert.equal(result.sha256, row.sha256);
    assert.equal(result.sizeBytes, plain.length);
    assert.deepEqual(result.sourcePaths, chunkPaths);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('redacted media is declared deleted without reading pending-cleanup chunks or requiring an original path', async () => {
  let reads = 0;
  for (const originalPath of ['', 'media/t1/a/chunk-0']) {
    const entry = await writeReadableMediaAsset({ async get() { reads++; throw new Error('must not read deleted media'); } },
      { id: 'a', teacherId: 't1', orphanStatus: 'redacted', originalPath, chunkPaths: ['media/t1/a/chunk-0'] }, 't1', '/unused', keys);
    assert.equal(entry.status, 'deleted');
    assert.equal(entry.assetId, 'a');
    assert.equal(entry.path, undefined);
    assert.equal(entry.sizeBytes, 0);
  }
  assert.equal(reads, 0);
});

for (const mode of ['missing', 'corrupt', 'reordered', 'truncated', 'foreign', 'duplicate', 'unencrypted']) {
  test(`chunked readable media fails closed for ${mode}`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'ops-readable-invalid-'));
    try {
      const parts = [Buffer.from('first'), Buffer.from('second')];
      const chunkPaths = ['media/t1/a/chunk-0', 'media/t1/a/chunk-1'];
      const plain = Buffer.concat(parts);
      const stored = new Map(chunkPaths.map((path, i) => [path, mediaCipher(parts[i])]));
      const row = { teacherId: 't1', originalPath: chunkPaths[0], chunkPaths: [...chunkPaths], encryptionVersion: 'aes-256-gcm', sizeBytes: plain.length, sha256: createHash('sha256').update(plain).digest('hex') };
      if (mode === 'missing') stored.delete(chunkPaths[1]);
      if (mode === 'corrupt') stored.get(chunkPaths[1])[37] ^= 1;
      if (mode === 'reordered') row.chunkPaths.reverse();
      if (mode === 'truncated') row.chunkPaths.pop();
      if (mode === 'foreign') row.chunkPaths[1] = 'media/t2/a/chunk-1';
      if (mode === 'duplicate') row.chunkPaths[1] = row.chunkPaths[0];
      if (mode === 'unencrypted') stored.set(chunkPaths[1], parts[1]);
      let reads = 0;
      const storage = { async get(path) { reads++; if (!stored.has(path)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return stored.get(path); } };
      await assert.rejects(() => writeReadableMediaAsset(storage, row, 't1', root, keys), /SAFETY_BLOCK/);
      assert.equal(existsSync(join(root, row.originalPath)), false);
      if (mode === 'foreign' || mode === 'duplicate') assert.equal(reads, 0);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
}
