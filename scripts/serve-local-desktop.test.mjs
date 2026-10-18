import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesktopWeb } from './serve-local-desktop.mjs';

test('desktop serves production assets, preserves API bytes and rejects foreign origins', async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'teacher-desktop-'));
  // Match the real checkout's hidden .codex parent without allowing hidden asset requests.
  const root = join(temporary, '.codex', 'worktree');
  let web;
  const calls = [];
  const backend = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      calls.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'set-cookie': 'sessionToken=synthetic; HttpOnly; SameSite=Lax' });
      res.end(Buffer.concat(chunks));
    });
  });
  const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const close = server => new Promise(resolve => server.close(resolve));
  try {
    for (const [name, content] of [['frontend', 'teacher-production'], ['admin', 'admin-production']]) {
      const directory = join(root, 'packages', name, 'dist');
      mkdirSync(join(directory, 'assets'), { recursive: true });
      writeFileSync(join(directory, 'index.html'), content);
      writeFileSync(join(directory, 'assets', 'main.js'), `${name}-bundle`);
      writeFileSync(join(directory, '.env'), 'synthetic-private-file');
      mkdirSync(join(directory, '.private'));
      writeFileSync(join(directory, '.private', 'secret'), 'synthetic-private-file');
    }
    await listen(backend);
    const reservation = http.createServer(); await listen(reservation);
    const port = reservation.address().port; await close(reservation);
    web = http.createServer(createDesktopWeb({ projectRoot: root, port, backendPort: backend.address().port }));
    await new Promise(resolve => web.listen(port, '127.0.0.1', resolve));
    const request = (path, options = {}) => new Promise((resolve, reject) => {
      const client = http.request({ host: '127.0.0.1', port, path, ...options }, response => {
        const chunks = []; response.on('data', chunk => chunks.push(chunk));
        response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
      });
      client.on('error', reject); client.end(options.body);
    });
    assert.equal((await request('/')).body.toString(), 'teacher-production');
    assert.equal((await request('/admin/')).body.toString(), 'admin-production');
    assert.equal((await request('/assets/main.js')).body.toString(), 'frontend-bundle');
    assert.equal((await request('/admin/assets/main.js')).body.toString(), 'admin-bundle');
    for (const [path, content] of [['/register', 'teacher-production'], ['/admin/deep', 'admin-production']]) {
      const response = await request(path);
      assert.equal(response.status, 200);
      assert.equal(response.body.toString(), content);
      const head = await request(path, { method: 'HEAD' });
      assert.equal(head.status, 200);
      assert.equal(head.body.length, 0);
    }
    for (const path of ['/.env', '/admin/.env', '/.private/secret', '/admin/.private/secret', '/%2eenv', '/admin/%2eenv', '/%2eprivate/secret', '/admin/%2eprivate/secret']) {
      const response = await request(path);
      assert.equal(response.status, 404);
      assert.notEqual(response.body.toString(), 'synthetic-private-file');
    }
    for (const path of ['/preview.html', '/@vite/client', '/assets/missing.js', '/package.json', '/%2e%2e/package.json']) assert.equal((await request(path)).status, 404);
    assert.equal((await request('/', { method: 'HEAD' })).body.length, 0);
    const body = Buffer.from([0, 255, 1, 128]);
    const response = await request('/api/v1/materials?synthetic=true', { method: 'POST', body,
      headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/octet-stream', 'x-material-type': 'image', 'x-client-request-id': 'synthetic-material', 'x-file-name': encodeURIComponent('合成原件.pdf'), 'x-content-student': 'synthetic-student', 'x-content-folder': 'synthetic-folder', 'x-forwarded-proto': 'https', 'x-teacher-id': 'forged', authorization: 'secret', cookie: 'sessionToken=synthetic' } });
    assert.deepEqual(response.body, body);
    assert.match(response.headers['set-cookie'][0], /sessionToken=synthetic/);
    assert.equal(calls[0].url, '/api/v1/materials?synthetic=true');
    assert.equal(calls[0].headers['x-forwarded-proto'], 'http');
    assert.equal(calls[0].headers['x-teacher-id'], undefined);
    assert.equal(calls[0].headers.authorization, undefined);
    assert.equal(calls[0].headers.cookie, 'sessionToken=synthetic');
    assert.equal(calls[0].headers['x-material-type'], 'image');
    assert.equal(calls[0].headers['x-client-request-id'], 'synthetic-material');
    assert.equal(calls[0].headers['x-file-name'], encodeURIComponent('合成原件.pdf'));
    assert.equal(calls[0].headers['x-content-student'], 'synthetic-student');
    assert.equal(calls[0].headers['x-content-folder'], 'synthetic-folder');
    for (const headers of [{ host: 'evil.example' }, { origin: 'https://evil.example' }]) assert.equal((await request('/api/v1/students', { method: 'POST', headers })).status, 403);
    assert.equal(calls.length, 1);
  } finally {
    if (web?.listening) await close(web);
    if (backend.listening) await close(backend);
    rmSync(temporary, { recursive: true, force: true });
  }
});
