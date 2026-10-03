import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAppStorageForMode } from '../../../src/app/composition/core-route-dependencies.js';

const roots: string[] = [];

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'teacher-platform-local-safe-storage-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('L0 local-safe storage assembly', () => {
  it('local-safe 忽略恶意 S3 env，强制使用受控本地存储', async () => {
    const root = await temporaryRoot();
    const storage = createAppStorageForMode(true, {
      STORAGE_BACKEND: 's3',
      STORAGE_S3_ENDPOINT: 'https://attacker.invalid',
      STORAGE_S3_BUCKET: 'attacker-bucket',
      STORAGE_S3_ACCESS_KEY_ID: 'synthetic-access',
      STORAGE_S3_SECRET_ACCESS_KEY: 'synthetic-secret',
      STORAGE_LOCAL_ROOT: '/tmp/attacker-controlled-root',
    }, root);

    const saved = await storage.save({
      exactRef: 'media/teacher-local-safe/asset/original',
      filename: 'original',
      content: 'local-only',
    });

    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.value.absolutePath).not.toMatch(/^s3:/);
    expect(await readFile(join(root, saved.value.fileRef), 'utf8')).toBe('local-only');
  });

  it('显式 opt-out 才保留 S3 env 的 fail-closed 装配语义', () => {
    expect(() => createAppStorageForMode(false, { STORAGE_BACKEND: 's3' }, '.data'))
      .toThrow(/SAFETY_BLOCK/);
  });

  it('安全模式仅采用专用绝对本地根，忽略生产存储与供应商配置', async () => {
    const root = await temporaryRoot();
    const fallback = await temporaryRoot();
    const storage = createAppStorageForMode(true, {
      LOCAL_SAFE_STORAGE_ROOT: root,
      STORAGE_BACKEND: 's3', STORAGE_LOCAL_ROOT: fallback,
      STORAGE_S3_ENDPOINT: 'https://attacker.invalid',
    }, fallback);
    const saved = await storage.save({ exactRef: 'media/teacher-safe/asset/original', filename: 'original', content: 'owned media' });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.value.absolutePath).toBe(join(root, saved.value.fileRef));
    expect(await readFile(join(root, saved.value.fileRef), 'utf8')).toBe('owned media');
    await expect(readFile(join(fallback, saved.value.fileRef))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await storage.read({ fileRef: saved.value.fileRef })).toMatchObject({ ok: true, value: Buffer.from('owned media') });
  });

  it('拒绝空白或相对安全根，不能悄悄回落到源码目录', () => {
    for (const root of ['', '  ', '../media', 'media']) {
      expect(() => createAppStorageForMode(true, { LOCAL_SAFE_STORAGE_ROOT: root })).toThrow(/绝对目录/);
    }
  });

  it('非安全模式不采用本地安全启动器的专用根', async () => {
    const normal = await temporaryRoot(); const safe = await temporaryRoot();
    const storage = createAppStorageForMode(false, { STORAGE_BACKEND: 'local', STORAGE_LOCAL_ROOT: normal, LOCAL_SAFE_STORAGE_ROOT: safe });
    const saved = await storage.save({ exactRef: 'media/teacher-normal/asset/original', filename: 'original', content: 'normal' });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(await readFile(join(normal, saved.value.fileRef), 'utf8')).toBe('normal');
    await expect(readFile(join(safe, saved.value.fileRef))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
