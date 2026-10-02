import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

test('deployment builds both production apps and runs the API behind TLS nginx', () => {
  const compose = read('compose.yaml');
  const dockerfile = read('deploy/Dockerfile');
  const nginx = read('deploy/nginx.conf');
  const frontendBuild = read('packages/frontend/vite.config.ts');

  assert.match(dockerfile, /FROM node:22\.19\.0-bookworm-slim AS build/);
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
  assert.match(dockerfile, /COPY --from=dsh-runtime \/opt\/dsh \/opt\/dsh/);
  assert.match(dockerfile, /COPY --from=build \/app\/scripts\/dsh-teaching-host.ts/);
  // The bridge imports the shared capability catalog from backend source.
  assert.match(dockerfile, /COPY --from=build \/app\/packages \.\/packages/);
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

test('AI bridge sibling runtime modules are included in the deployment image', () => {
  const dockerfile = read('deploy/Dockerfile');
  const bridge = read('scripts/dsh-teaching-host.ts');
  const siblings = [...bridge.matchAll(/from ['"]\.\/(.+)\.js['"]/g)].map(match => match[1]);
  assert.ok(siblings.length > 0);
  for (const sibling of siblings) {
    assert.ok(read(`scripts/${sibling}.ts`).length > 0);
    assert.ok(dockerfile.includes(`COPY --from=build /app/scripts/${sibling}.ts ./scripts/${sibling}.ts`),
      `AI bridge dependency is missing from the image: ${sibling}`);
  }
});
