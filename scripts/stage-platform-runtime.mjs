// npm workspace installation can include unrelated workspaces. Stage only the
// server's locked dependency graph, plus the generated Prisma client and CLI.
import { cpSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { stageRuntime } from './stage-dsh-runtime.mjs';

const [source, destination] = process.argv.slice(2).map(path => resolve(path));
if (!source || !destination) throw new Error('Usage: node scripts/stage-platform-runtime.mjs SOURCE NEW_OUTPUT');
const manifest = stageRuntime(source, destination, [
  'packages/backend', 'packages/contracts', 'packages/api-contracts', 'packages/domain', 'packages/ops',
], { includeLoader: false });
const generated = join(source, 'node_modules/.prisma');
if (!existsSync(join(generated, 'client/package.json'))) throw new Error('Generated Prisma client is missing');
cpSync(generated, join(destination, 'node_modules/.prisma'), { recursive: true });
mkdirSync(join(destination, 'node_modules/.bin'), { recursive: true });
symlinkSync('../prisma/build/index.js', join(destination, 'node_modules/.bin/prisma'));
console.log(`Staged ${manifest.length} locked server runtime packages including Prisma migrations.`);
