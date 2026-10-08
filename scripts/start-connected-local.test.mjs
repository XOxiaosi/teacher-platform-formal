import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { buildConnectedLocalEnvironment, validateConnectedLocalDirectory } from './start-connected-local.mjs';
import { connectedWechat } from './connected-wechat.mjs';

function fixture(run) {
  const prefix = join(tmpdir(), 'connected-local-config-');
  const base = mkdtempSync(prefix), root = join(base, 'source'), directory = join(base, 'local-data');
  mkdirSync(root); mkdirSync(directory);
  const configuration = { directory: realpathSync(directory), port: 32145, encryptionKey: 'a'.repeat(64), actionSecret: 'b'.repeat(64) };
  try { run({ base, root, configuration }); }
  finally { assert(resolve(base).startsWith(resolve(prefix))); rmSync(base, { recursive: true, force: true }); }
}

test('local upload/export/backup roots share the marker directory and keys survive restart', () => fixture(({ root, configuration }) => {
  const first = buildConnectedLocalEnvironment(configuration, {}, root);
  const restarted = buildConnectedLocalEnvironment(JSON.parse(JSON.stringify(configuration)), {}, root);
  const expected = createHmac('sha256', Buffer.from(configuration.encryptionKey, 'hex')).update('teacher-platform/media-originals/v1').digest('hex');
  assert.equal(first.MEDIA_ENCRYPTION_KEY, expected);
  assert.equal(restarted.MEDIA_ENCRYPTION_KEY, first.MEDIA_ENCRYPTION_KEY);
  assert.notEqual(first.MEDIA_ENCRYPTION_KEY, first.ENCRYPTION_KEY);
  assert.notEqual(first.MEDIA_ENCRYPTION_KEY, first.PROVIDER_KEY_ENCRYPTION_KEY);
  assert.equal(new Set(['LOCAL_SAFE_STORAGE_ROOT', 'STORAGE_LOCAL_ROOT', 'MEDIA_STORAGE_ROOT'].map(key => first[key])).size, 1);
  assert.equal(first.LOCAL_SAFE_STORAGE_ROOT, realpathSync(join(configuration.directory, 'media')));
  assert.equal(first.BACKUP_ROOT, realpathSync(join(configuration.directory, 'backups')));
  assert.notEqual(buildConnectedLocalEnvironment({ ...configuration, encryptionKey: 'c'.repeat(64) }, {}, root).MEDIA_ENCRYPTION_KEY, first.MEDIA_ENCRYPTION_KEY);
}));

test('desktop WeChat requires a persistent per-directory opt-in and preserves local safety', () => fixture(({ root, configuration }) => {
  assert.deepEqual(connectedWechat(configuration.directory), {});
  const file = join(configuration.directory, 'wechat-channel.json');
  writeFileSync(file, JSON.stringify({ kind: 'teacher-platform-wechat/v1', enabled: true }));
  const env = { ...buildConnectedLocalEnvironment(configuration, {}, root), ...connectedWechat(configuration.directory) };
  assert.equal(env.WECHAT_ILINK_ENABLED, 'true'); assert.equal(env.LOCAL_SAFE_WECHAT_ENABLED, 'true');
  assert.equal(env.LOCAL_SAFE_MODE, 'true'); assert.equal(env.PLATFORM_SERVICES_ENABLED, 'false');
  assert.equal(env.STORAGE_BACKEND, 'local'); assert.equal(env.WECHAT_ILINK_BOT_TOKEN, undefined);
  writeFileSync(file, JSON.stringify({ kind: 'teacher-platform-wechat/v1', enabled: false }));
  assert.deepEqual(connectedWechat(configuration.directory), {});
}));

test('invalid or credential-bearing WeChat config fails closed without leaking file contents', () => fixture(({ configuration }) => {
  const file = join(configuration.directory, 'wechat-channel.json');
  for (const content of ['{bad', JSON.stringify({ kind: 'teacher-platform-wechat/v1', enabled: 'true' }),
    JSON.stringify({ kind: 'teacher-platform-wechat/v1', enabled: true, botToken: 'synthetic-secret' })]) {
    writeFileSync(file, content);
    assert.throws(() => connectedWechat(configuration.directory), error => error instanceof Error && !error.message.includes('synthetic-secret'));
  }
}));

test('ambient production storage, media keys and providers never enter the local launcher', () => fixture(({ root, configuration }) => {
  const env = buildConnectedLocalEnvironment(configuration, {
    PATH: 'synthetic-bin', DATABASE_URL: 'postgresql://production', ENCRYPTION_KEY: 'ambient-secret', MEDIA_ENCRYPTION_KEY: 'ambient-secret',
    STORAGE_BACKEND: 's3', STORAGE_LOCAL_ROOT: '/production/media', MEDIA_STORAGE_ROOT: '/production/media', BACKUP_ROOT: '/production/backup',
    LOCAL_SAFE_STORAGE_ROOT: '/unrelated/local', STORAGE_S3_ACCESS_KEY_ID: 'ambient-secret', DEEPSEEK_API_KEY: 'ambient-secret',
    LOCAL_SAFE_MODE: 'false', DSH_RUNTIME_ENABLED: 'true', PLATFORM_SERVICES_ENABLED: 'true', WECHAT_ILINK_ENABLED: 'true', LOCAL_SAFE_WECHAT_ENABLED: 'true', NODE_OPTIONS: '--require=untrusted',
  }, root);
  assert.equal(env.PATH, 'synthetic-bin'); assert.equal(env.STORAGE_BACKEND, 'local');
  assert.equal(env.LOCAL_SAFE_MODE, 'true'); assert.equal(env.PLATFORM_SERVICES_ENABLED, 'false'); assert.equal(env.WECHAT_ILINK_ENABLED, 'false');
  assert.equal(env.DATABASE_URL, 'postgresql://postgres@127.0.0.1:32145/teacher_platform');
  for (const key of ['STORAGE_S3_ACCESS_KEY_ID', 'DEEPSEEK_API_KEY', 'DSH_RUNTIME_ENABLED', 'LOCAL_SAFE_WECHAT_ENABLED', 'NODE_OPTIONS']) assert.equal(env[key], undefined);
  assert(!JSON.stringify(env).includes('ambient-secret')); assert(!JSON.stringify(env).includes('/production/'));
}));

test('invalid marker secrets and database ports fail before constructing an environment', () => fixture(({ root, configuration }) => {
  for (const patch of [{ encryptionKey: '' }, { encryptionKey: 'bad-secret' }, { actionSecret: null }, { port: 65536 }, { port: 3001 }]) {
    assert.throws(() => buildConnectedLocalEnvironment({ ...configuration, ...patch }, {}, root), error => !error.message.includes('bad-secret'));
  }
}));

test('preserves the Windows command shell needed by npm export workers without importing other environment values', () => fixture(({ root, configuration }) => {
  for (const key of ['ComSpec', 'COMSPEC']) {
    const env = buildConnectedLocalEnvironment(configuration, { [key]: 'C:\\Windows\\System32\\cmd.exe', NODE_OPTIONS: '--require=untrusted' }, root);
    assert.equal(env.ComSpec, 'C:\\Windows\\System32\\cmd.exe');
    assert.equal(env.NODE_OPTIONS, undefined);
  }
}));

test('resolves ancestors and rejects a source-tree alias or escaping media/backup directory', () => fixture(({ base, root, configuration }) => {
  const alias = join(base, 'source-alias'); symlinkSync(root, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => validateConnectedLocalDirectory(join(alias, 'new-data'), root), /不安全/);
  assert.throws(() => validateConnectedLocalDirectory('relative', root), /绝对/);
  const foreign = join(base, 'foreign'); mkdirSync(foreign);
  symlinkSync(foreign, join(configuration.directory, 'media'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => buildConnectedLocalEnvironment(configuration, {}, root), /目录不匹配/);
}));

test('a regular file cannot stand in for the local backup directory', () => fixture(({ root, configuration }) => {
  writeFileSync(join(configuration.directory, 'backups'), 'synthetic');
  assert.throws(() => buildConnectedLocalEnvironment(configuration, {}, root), /目录不匹配/);
}));

test('backup junctions cannot redirect local exports outside the marker directory', () => fixture(({ base, root, configuration }) => {
  const foreign = join(base, 'foreign-backups'); mkdirSync(foreign);
  symlinkSync(foreign, join(configuration.directory, 'backups'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => buildConnectedLocalEnvironment(configuration, {}, root), /目录不匹配/);
}));
