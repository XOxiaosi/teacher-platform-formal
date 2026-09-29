import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const receiptPaths = [
  'evidence/project-history/archive-receipt.json',
  'evidence/project-history/workspace-refactor-20260930-receipt.json',
];
const files = {};
for (const receiptPath of receiptPaths) {
  const receipt = JSON.parse(readFileSync(resolve(root, receiptPath), 'utf8'));
  const archive = readFileSync(resolve(root, receipt.archive));
  if (createHash('sha256').update(archive).digest('hex') !== receipt.sha256) throw new Error(`历史归档校验失败: ${receipt.archive}`);
  const archivedFiles = JSON.parse(gunzipSync(archive).toString('utf8'));
  for (const entry of receipt.entries) {
    const content = archivedFiles[entry.path];
    if (typeof content !== 'string'
        || Buffer.byteLength(content) !== entry.bytes
        || createHash('sha256').update(content).digest('hex') !== entry.sha256) throw new Error(`历史原文校验失败: ${entry.path}`);
    if (Object.hasOwn(files, entry.path)) throw new Error(`历史路径重复: ${entry.path}`);
    files[entry.path] = content;
  }
}
const name = process.argv[2];
if (name === '--list') console.log(Object.keys(files).sort().join('\n'));
else if (Object.hasOwn(files, name)) process.stdout.write(files[name]);
else { console.error('请选择 --list 中的历史路径'); process.exitCode = 1; }
