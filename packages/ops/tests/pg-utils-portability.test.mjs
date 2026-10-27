import { test } from 'node:test';
import assert from 'node:assert/strict';
import { delimiter } from 'node:path';
import { prependPathEntries, run } from '../lib/pg-utils.mjs';
import { MAX_TRANSFER_BYTES } from '../lib/transfer-limits.mjs';

test('prependPathEntries：PostgreSQL 候选前置且保持最高版本优先', () => {
  const bins = ['C:\\Program Files\\PostgreSQL\\17\\bin', 'C:\\Program Files\\PostgreSQL\\16\\bin'];
  const existing = ['C:\\legacy\\pgsql\\bin', 'C:\\Windows\\System32'].join(delimiter);

  assert.equal(prependPathEntries(existing, bins), [...bins, existing].join(delimiter));
});
test('bounded process output supports full encrypted backups beyond the former 1 MiB default',()=> {
  const result=run(process.execPath,['-e','process.stdout.write(Buffer.alloc(2*1024*1024,0x61))']);
  assert.equal(result.status,0);assert.equal(result.error,undefined);assert.equal(Buffer.byteLength(result.stdout),2*1024*1024);
  assert.equal(MAX_TRANSFER_BYTES,1024*1024*1024);
  const bounded=run(process.execPath,['-e','process.stdout.write(Buffer.alloc(2048,0x61))'],{spawn:{maxBuffer:1024}});
  assert.equal(bounded.error?.code,'ENOBUFS');
});

test('prependPathEntries：空候选不改变既有 PATH', () => {
  assert.equal(prependPathEntries('/usr/local/bin:/usr/bin', []), '/usr/local/bin:/usr/bin');
});
