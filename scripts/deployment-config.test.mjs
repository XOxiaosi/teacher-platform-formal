import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative } from 'node:path';
import { tmpdir } from 'node:os';
import ts from 'typescript';
import { bridgeFiles, dshEntrypoints } from '../deploy/runtime-manifest.mjs';
import { runtimeGraph, stageRuntime } from './stage-dsh-runtime.mjs';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

test('I2 backup recovery has a bounded one-GiB import route through every nginx layer', () => {
  for (const file of ['deploy/nginx.conf', 'deploy/nginx.public.conf', 'deploy/nginx.edge.conf']) {
    const block = read(file).match(/location = \/api\/v1\/privacy\/import\/preview \{([^}]+)\}/u)?.[1];
    assert.ok(block, file);
    assert.match(block, /client_max_body_size 1g;/u, file);
    assert.match(block, /proxy_request_buffering off;/u, file);
    assert.match(block, /proxy_read_timeout 3600s;/u, file);
    assert.match(read(file), /client_max_body_size 25m;/u, 'Other endpoints retain their existing limit');
  }
});

test('deployment builds both production apps and runs the API behind TLS nginx', () => {
  const compose = read('compose.yaml');
  const dockerfile = read('deploy/Dockerfile');
  const nginx = read('deploy/nginx.conf');
  const frontendBuild = read('packages/frontend/vite.config.ts');

  assert.match(dockerfile, /FROM node:22\.19\.0-bookworm-slim AS build/);
  assert.match(dockerfile, /ARG VITE_SITE_ICP_NUMBER\s+ENV VITE_SITE_ICP_NUMBER=\$VITE_SITE_ICP_NUMBER/);
  assert.match(dockerfile, /ARG VITE_PUBLIC_DEPLOYMENT=false\s+ENV VITE_PUBLIC_DEPLOYMENT=\$VITE_PUBLIC_DEPLOYMENT/);
  assert.match(dockerfile, /ARG VITE_RESOURCE_LIBRARY_URL\s+ENV VITE_RESOURCE_LIBRARY_URL=\$VITE_RESOURCE_LIBRARY_URL/);
  assert.match(dockerfile, /npm install --global npm@10\.9\.2/);
  assert.match(dockerfile, /apt-get install -y --no-install-recommends ca-certificates openssl/);
  assert.match(dockerfile, /npm ci .*&& npm run build/);
  assert.match(dockerfile, /packages\/frontend\/dist/);
  assert.match(dockerfile, /packages\/admin\/dist/);
  assert.match(compose, /prisma migrate deploy/);
  assert.match(compose, /LOCAL_SAFE_MODE: "false"/);
  assert.match(compose, /WECHAT_ILINK_ENABLED: "false"/);
  assert.match(compose, /teacher-platform-db/);
  assert.match(compose, /teacher-platform-files:\/app\/\.data/);
  assert.match(compose, /\$\{WEB_PORT:-8443\}:443/);
  assert.doesNotMatch(compose, /5432:\d+/);
  assert.match(nginx, /listen 443 ssl/);
  assert.match(nginx, /proxy_pass http:\/\/backend:3001/);
  assert.match(nginx, /server_name _;\s+root \/usr\/share\/nginx\/html;/);
  assert.match(nginx, /location \/admin\//);
  assert.match(nginx, /try_files \$uri \$uri\/ \/admin\/index\.html;/);
  assert.match(frontendBuild, /main: resolve\(import\.meta\.dirname, 'index\.html'\)/);
  for (const page of ['preview', 'prototype-v009', 'assistant-workbench', 'design-review']) {
    assert.doesNotMatch(frontendBuild, new RegExp(`resolve\\(import\\.meta\\.dirname, '${page}\\.html'\\)`));
    assert.ok(nginx.includes(page), `deployment must block legacy ${page} entry`);
  }
  assert.match(nginx, /location ~ \^\/\(preview\|prototype-v009\|assistant-workbench\|design-review\)\\\.html\$ \{\s+return 404;/);
});

function runtimeFixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'teacher-deployment-runtime-'));
  t.after(() => {
    assert.ok(relative(tmpdir(), directory).startsWith('teacher-deployment-runtime-'));
    rmSync(directory, { recursive: true, force: true });
  });
  const source = join(directory, 'source');
  const output = join(directory, 'runtime');
  const write = (path, value) => { const target = join(source, path); mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, value); };
  const pkg = (path, value) => write(`${path}/package.json`, JSON.stringify({ name: path, version: '1.0.0', ...value }));
  write('package.json', '{"type":"module"}');
  write('tsconfig.base.json', '{}');
  pkg('node_modules/tsx', { name: 'tsx' });
  return { source, output, write, pkg };
}

test('DSH packaging preserves production peers and assets while omitting dev dependencies and optional plugins', (t) => {
  const f = runtimeFixture(t);
  f.pkg('packages/host', { dependencies: { runtime: '1' }, peerDependencies: { peer: '1', plugin: '1' },
    peerDependenciesMeta: { plugin: { optional: true } }, devDependencies: { vite: '1' } });
  for (const name of ['runtime', 'peer', 'plugin', 'vite']) f.pkg(`node_modules/${name}`, { name });
  f.write('packages/host/src/index.ts', 'export const runtime = true;');
  f.write('packages/host/src/index.test.ts', 'unneeded test');
  f.write('packages/host/tests/spec.ts', 'unneeded fixture');
  f.write('node_modules/runtime/bin/system.node', 'synthetic addon asset');
  const manifest = stageRuntime(f.source, f.output, ['packages/host']);
  assert.deepEqual(manifest.map(item => item.name).sort(), ['packages/host', 'peer', 'runtime', 'tsx']);
  assert.equal(readFileSync(join(f.output, 'node_modules/runtime/bin/system.node'), 'utf8'), 'synthetic addon asset');
  assert.ok(existsSync(join(f.output, 'packages/host/src/index.ts')));
  for (const path of ['node_modules/vite', 'node_modules/plugin', 'packages/host/tests', 'packages/host/src/index.test.ts']) {
    assert.equal(existsSync(join(f.output, path)), false, path);
  }
});

test('DSH packaging rejects development tools in the runtime graph rather than silently dropping them', (t) => {
  const f = runtimeFixture(t);
  f.pkg('packages/host', { dependencies: { vite: '1' } });
  f.pkg('node_modules/vite', { name: 'vite' });
  assert.throws(() => stageRuntime(f.source, f.output, ['packages/host']), /Development dependency in runtime graph: vite/);
  assert.equal(existsSync(f.output), false);
});

test('DSH packaging fails closed on missing required dependencies and never overwrites an output directory', (t) => {
  const f = runtimeFixture(t);
  f.pkg('packages/host', { dependencies: { missing: '1' } });
  assert.throws(() => runtimeGraph(f.source, ['packages/host']), /Missing locked runtime dependency/);
  f.pkg('packages/host', {});
  mkdirSync(f.output);
  writeFileSync(join(f.output, 'sentinel'), 'keep');
  assert.throws(() => stageRuntime(f.source, f.output, ['packages/host']), /new, separate directory/);
  assert.equal(readFileSync(join(f.output, 'sentinel'), 'utf8'), 'keep');
});

test('deployment build context excludes local data, credentials, dependencies, and generated output', () => {
  const dockerignore = read('.dockerignore');
  for (const entry of ['.data', '.local', 'certs', '.env', 'node_modules', '**/dist', 'teacher-platform-local-data']) {
    assert.ok(dockerignore.includes(entry), `missing .dockerignore rule: ${entry}`);
  }
});

test('AI deployment has a pinned runtime and bridge, with external credentials and durable sessions', () => {
  const dockerfile = read('deploy/Dockerfile');
  const overlay = read('deploy/compose.ai.yaml');
  const runtime = read('packages/backend/src/app/teaching-runtime/real-dsh-runtime.ts');
  const pin = runtime.match(/DSH_PINNED_COMMIT = '([a-f0-9]+)'/)[1];
  assert.ok(dockerfile.includes(`git fetch --depth=1 origin ${pin}`));
  assert.match(dockerfile, /pnpm install --frozen-lockfile --ignore-scripts/);
  assert.match(dockerfile, /pnpm run build:native-system/);
  assert.match(dockerfile, /await tryLockExclusive\(fd\)/);
  assert.match(dockerfile, /FROM backend AS backend-ai/);
  assert.match(dockerfile, /COPY --from=dsh-runtime \/opt\/dsh-production \/opt\/dsh/);
  assert.match(dockerfile, /COPY --from=build \/app\/scripts\/dsh-teaching-host.ts/);
  assert.doesNotMatch(dockerfile, /COPY --from=build \/app\/packages \.\/packages/);
  assert.match(overlay, /target: backend-ai/);
  assert.match(overlay, /DSH_RUNTIME_ENABLED: "true"/);
  assert.match(overlay, /DSH_SESSION_ROOT: \/app\/\.data\/dsh-sessions/);
  assert.match(overlay, /DEEPSEEK_API_KEY_FILE: \/run\/secrets\/deepseek.env/);
  assert.match(overlay, /target: deepseek.env/);
  assert.match(overlay, /DEEPSEEK_API_KEY_HOST_FILE:\?/);
  assert.doesNotMatch(overlay, /DEEPSEEK_API_KEY:/);
});

test('WeChat deployment opt-in enables authenticated teacher binding without embedding credentials', () => {
  const overlay = read('deploy/compose.wechat.yaml');
  assert.match(overlay, /WECHAT_ILINK_ENABLED: "true"/);
  assert.doesNotMatch(overlay, /(?:BOT_TOKEN|ENCRYPTION_KEY|DATABASE_URL):/);
  assert.match(read('compose.yaml'), /WECHAT_ILINK_ENABLED: "false"/);
});

test('AI bridge entire runtime source closure is included without backend source wholesale', () => {
  const dockerfile = read('deploy/Dockerfile');
  const visited = new Set();
  function walk(path) {
    if (visited.has(path)) return;
    visited.add(path);
    assert.ok(bridgeFiles.includes(path), `Unpackaged bridge runtime dependency: ${path}`);
    assert.ok(dockerfile.includes(`COPY --from=build /app/${path} ./${path}`));
    const source = ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true);
    for (const node of source.statements) {
      if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue;
      if (node.isTypeOnly || node.importClause?.isTypeOnly) continue;
      const bindings = node.importClause?.namedBindings;
      if (!node.importClause?.name && bindings && ts.isNamedImports(bindings) && bindings.elements.every(item => item.isTypeOnly)) continue;
      const specifier = node.moduleSpecifier?.text;
      if (specifier?.startsWith('.')) walk(posix.normalize(`${dirname(path).replaceAll('\\', '/')}/${specifier}`).replace(/\.js$/, '.ts'));
      else if (specifier) assert.ok(specifier.startsWith('node:'), `Unexpected package in bridge: ${specifier}`);
    }
  }
  walk('scripts/dsh-teaching-host.ts');
  assert.deepEqual([...visited].sort(), [...bridgeFiles].sort());
  for (const match of read('scripts/dsh-teaching-host.ts').matchAll(/await load\('([^']+)'\)/g)) {
    assert.ok(dshEntrypoints.some(entry => match[1].startsWith(`${entry}/src/`)), `Unpackaged DSH host entry: ${match[1]}`);
  }
});

test('production images retain Prisma and ops but exclude frontend and development dependency trees', () => {
  const dockerfile = read('deploy/Dockerfile');
  const contracts = JSON.parse(read('packages/contracts/package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(contracts.dependencies.prisma, '^6.19.3');
  assert.equal(contracts.devDependencies.prisma, undefined);
  assert.equal(lock.packages['node_modules/prisma'].version, '6.19.3');
  assert.equal(lock.packages['node_modules/prisma'].dev, undefined);
  assert.match(dockerfile, /npm ci --omit=dev --ignore-scripts/);
  assert.match(dockerfile, /--workspace=@teacher-platform\/ops --include-workspace-root=false/);
  assert.match(dockerfile, /node node_modules\/prisma\/build\/index.js generate --schema=packages\/contracts\/prisma/);
  assert.match(dockerfile, /COPY --from=production-deps \/app-production\/node_modules/);
  assert.doesNotMatch(dockerfile, /COPY --from=build \/app\/node_modules/);
  assert.match(dockerfile, /packages\/ops\/lib/);
  assert.match(dockerfile, /packages\/ops\/scripts/);
  assert.match(dockerfile, /stage-dsh-runtime.mjs \/opt\/dsh \/opt\/dsh-production/);
  assert.match(dockerfile, /stage-platform-runtime.mjs \/app \/app-production/);
  assert.match(dockerfile, /postgresql-client-17/);
  assert.match(dockerfile, /for \(const entry of entrypoints\) await import/);
  assert.match(dockerfile, /FROM nginx:alpine AS web-public[\s\S]*nginx.public.conf[\s\S]*EXPOSE 8080/);
});
