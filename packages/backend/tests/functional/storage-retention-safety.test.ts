import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAppStorage, createStorage } from '../../src/shared/storage/index.js';

const temporaryRoots: string[] = [];
afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

for (const [name, assemble] of [
  ['direct local storage', (rootDir: string) => createStorage({ rootDir })],
  ['application local backend', (rootDir: string) => createAppStorage({}, rootDir)],
] as const) {
  describe(name, () => {
    for (const location of ['other-teacher', 'outside-root']) for (const linked of ['asset', 'teacher']) {
      it(`refuses a ${linked} directory redirected to ${location} and preserves its bytes`, async () => {
        const base = await mkdtemp(join(tmpdir(), 'teacher-platform-retention-safety-'));
        temporaryRoots.push(base);
        const root = join(base, 'owned');
        const foreign = location === 'other-teacher' ? join(root, 'media/teacher-b/asset-b') : join(base, 'foreign');
        const parent = join(root, 'media/teacher-a');
        await mkdir(foreign, { recursive: true });
        const target = linked === 'asset' ? foreign : join(foreign, 'asset-a');
        await mkdir(target, { recursive: true });
        await mkdir(linked === 'asset' ? parent : join(root, 'media'), { recursive: true });
        await writeFile(join(target, 'original'), 'synthetic foreign bytes');
        await symlink(foreign, linked === 'asset' ? join(parent, 'asset-a') : parent, process.platform === 'win32' ? 'junction' : 'dir');
        const storage = assemble(root);
        const prefix = 'media/teacher-a/asset-a/';

        expect(await storage.list!({ prefix })).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
        expect(await storage.delete({ fileRef: prefix + 'original' })).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
        expect(await storage.read({ fileRef: prefix + 'original' })).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
        expect(await storage.save({ exactRef: prefix + 'original', filename: 'original', content: 'overwritten' }))
          .toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
        expect(await readFile(join(target, 'original'), 'utf8')).toBe('synthetic foreign bytes');
      });
    }
    it('rechecks a directory replaced by a junction after listing', async () => {
      const root = await mkdtemp(join(tmpdir(), 'teacher-platform-retention-safety-'));
      temporaryRoots.push(root);
      const storage = assemble(root);
      const prefix = 'media/teacher-a/asset-a/';
      const foreign = join(root, 'media/teacher-b/asset-b');
      await storage.save({ exactRef: prefix + 'original', filename: 'original', content: 'own bytes' });
      await mkdir(foreign, { recursive: true });
      await writeFile(join(foreign, 'original'), 'foreign bytes');
      expect(await storage.list!({ prefix })).toEqual({ ok: true, value: [prefix + 'original'] });
      await rm(join(root, prefix), { recursive: true });
      await symlink(foreign, join(root, prefix), process.platform === 'win32' ? 'junction' : 'dir');
      expect(await storage.delete({ fileRef: prefix + 'original' })).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
      expect(await readFile(join(foreign, 'original'), 'utf8')).toBe('foreign bytes');
    });
    it('lists and deletes one asset while preserving other assets and nonmedia objects', async () => {
      const root = await mkdtemp(join(tmpdir(), 'teacher-platform-retention-safety-'));
      temporaryRoots.push(root);
      const storage = assemble(root);
      const refs = ['media/teacher-a/asset-a/original', 'media/teacher-a/asset-b/original', 'media/teacher-b/asset-c/original', 'notes/teacher-a/note'];
      for (const ref of refs) expect(await storage.save({ exactRef: ref, filename: 'original', content: ref })).toMatchObject({ ok: true });
      expect(await storage.list!({ prefix: 'media/teacher-a/asset-a/' })).toEqual({ ok: true, value: [refs[0]] });
      expect(await storage.delete({ fileRef: refs[0] })).toEqual({ ok: true, value: true });
      for (const ref of refs.slice(1)) expect(await readFile(join(root, ref), 'utf8')).toBe(ref);
      expect(await storage.list!({ prefix: 'media/teacher-a/asset-a/' })).toEqual({ ok: true, value: [] });
    });
  });
}
