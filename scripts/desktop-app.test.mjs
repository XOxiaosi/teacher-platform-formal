import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { desktopAssets } from '../packages/frontend/build/desktop-assets.mjs';

function emittedAssets(code = 'application version 1') {
  const emitted = [];
  desktopAssets().generateBundle.call({ emitFile: (item) => emitted.push(item) }, {}, {
    app: { type: 'chunk', fileName: 'assets/app.js', code },
  });
  return Object.fromEntries(emitted.map((item) => [item.fileName, item.source]));
}

test('desktop build emits install metadata, valid PNG sizes, and changes worker for a new application build', () => {
  const files = emittedAssets();
  const manifest = JSON.parse(files['manifest.webmanifest']);
  assert.equal(manifest.start_url, '/#/today');
  assert.equal(manifest.display, 'standalone');
  for (const size of [192, 512]) {
    const png = files[`app-icon-${size}.png`];
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
    assert(manifest.icons.some((icon) => icon.src === `/app-icon-${size}.png`));
  }
  assert.equal(files['teacher-worker.js'], emittedAssets()['teacher-worker.js']);
  assert.notEqual(files['teacher-worker.js'], emittedAssets('application version 2')['teacher-worker.js']);
});

function worker(fetch) {
  const handlers = {};
  let skips = 0;
  runInNewContext(readFileSync(new URL('../packages/frontend/build/teacher-worker.js', import.meta.url), 'utf8'), {
    URL, Response, fetch,
    self: { location: { origin: 'https://school.example' }, clients: { claim: async () => {} },
      skipWaiting: async () => { skips += 1; }, addEventListener: (name, handler) => { handlers[name] = handler; } },
  });
  return { handlers, skips: () => skips };
}

test('offline fallback does not intercept API, uploads, admin, invitations or foreign origins', () => {
  const { handlers } = worker(() => { throw new Error('must not fetch'); });
  for (const url of ['/api/v1/students', '/api/v1/media', '/admin/', '/accept-invitation?token=private', 'https://another.example/']) {
    handlers.fetch({ request: { url: new URL(url, 'https://school.example').href, mode: 'navigate', method: 'GET' },
      respondWith: () => assert.fail(`intercepted ${url}`) });
  }
  handlers.fetch({ request: { url: 'https://school.example/', mode: 'navigate', method: 'POST' }, respondWith: () => assert.fail('write intercepted') });
});

test('navigation is fetched fresh, offline is honest and does not cache or replay business data', async () => {
  const online = new Response('<html>current version</html>');
  let result;
  const first = worker(async () => online);
  const request = { url: 'https://school.example/', mode: 'navigate', method: 'GET' };
  first.handlers.fetch({ request, respondWith: (value) => { result = value; } });
  assert.equal(await result, online);
  const offline = worker(async () => { throw new Error('offline'); });
  offline.handlers.fetch({ request, respondWith: (value) => { result = value; } });
  const response = await result;
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match(await response.text(), /未收到保存结果/);
});

test('a waiting update requires an explicit same-origin request', async () => {
  const current = worker(async () => new Response());
  const waited = [];
  current.handlers.message({ data: { type: 'OTHER' }, source: { url: 'https://school.example/' }, waitUntil: (p) => waited.push(p) });
  current.handlers.message({ data: { type: 'APPLY_TEACHER_UPDATE' }, source: { url: 'https://another.example/' }, waitUntil: (p) => waited.push(p) });
  assert.equal(current.skips(), 0);
  current.handlers.message({ data: { type: 'APPLY_TEACHER_UPDATE' }, source: { url: 'https://school.example/' }, waitUntil: (p) => waited.push(p) });
  await Promise.all(waited);
  assert.equal(current.skips(), 1);
});

test('desktop cache directives preserve all parent security headers in nginx locations', () => {
  const nginx = readFileSync(new URL('../deploy/nginx.conf', import.meta.url), 'utf8');
  for (const path of ['/teacher-worker.js', '/manifest.webmanifest', '/index.html']) {
    const block = nginx.split(`location = ${path} {`)[1]?.split('}')[0];
    assert(block, `missing location ${path}`);
    for (const header of ['X-Content-Type-Options nosniff', 'Referrer-Policy no-referrer', 'X-Frame-Options DENY']) {
      assert(block.includes(`add_header ${header} always;`), `${path} must keep ${header}`);
    }
  }
});
