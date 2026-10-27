import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStoreOnlyZip } from '../lib/zip-writer.mjs';
import { readImportZip, MAX_IMPORT_BYTES } from '../lib/teacher-import.mjs';

test('a real 101 MiB stored ZIP crosses the former import cap without unbounded decompression',async () => {
  const root=await mkdtemp(join(tmpdir(),'i2-import-size-'));
  try {
    const payload=Buffer.alloc(101*1024*1024,0x5a),file=join(root,'large.zip');
    await createStoreOnlyZip({outputPath:file,entries:[{name:'tables/i2assessmentpackage.jsonl',data:payload}],exclusive:true});
    const restored=await readImportZip(await readFile(file));
    assert.deepEqual(restored.get('tables/i2assessmentpackage.jsonl'),payload);
    assert.equal(MAX_IMPORT_BYTES,1024*1024*1024);
  } finally {await rm(root,{recursive:true,force:true});}
});
