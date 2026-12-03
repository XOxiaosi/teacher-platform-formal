/** Production web assets and API gateway, bound only to this computer. */
import express from 'express';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const forwarded = ['content-type', 'content-length', 'accept', 'accept-language', 'cookie', 'range', 'origin', 'x-material-type', 'x-client-request-id', 'x-file-name', 'x-content-student', 'x-content-folder'];

export function createDesktopWeb({ projectRoot = root, port = 7513, backendPort = 3001 } = {}) {
  const frontend = resolve(projectRoot, 'packages/frontend/dist');
  const admin = resolve(projectRoot, 'packages/admin/dist');
  if (![frontend, admin].every(path => existsSync(resolve(path, 'index.html')))) throw new Error('请先构建教师和管理网页。');
  const app = express();
  app.disable('x-powered-by');
  app.enable('strict routing');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)
      || !methods.has(req.method)
      || (req.headers.origin && ![`http://127.0.0.1:${port}`, `http://localhost:${port}`].includes(req.headers.origin))) {
      res.status(403).end(); return;
    }
    next();
  });
  app.use('/api', (req, res) => {
    const headers = Object.fromEntries(forwarded.flatMap(name => req.headers[name] === undefined ? [] : [[name, req.headers[name]]]));
    headers.host = `127.0.0.1:${backendPort}`;
    // Never trust a caller's forwarded identity or transport headers.
    headers['x-forwarded-proto'] = 'http';
    const upstream = http.request({ host: '127.0.0.1', port: backendPort, method: req.method, path: req.originalUrl, headers }, response => {
      const output = { ...response.headers };
      for (const name of ['connection', 'keep-alive', 'transfer-encoding', 'upgrade']) delete output[name];
      output['cache-control'] = 'no-store';
      res.writeHead(response.statusCode ?? 502, output);
      response.on('error', () => res.destroy());
      response.pipe(res);
    });
    upstream.setTimeout(300_000, () => upstream.destroy());
    upstream.on('error', () => { if (!res.headersSent) res.status(502).json({ detail: '本机服务暂时不可用' }); else res.destroy(); });
    req.on('aborted', () => upstream.destroy());
    res.on('close', () => { if (!res.writableFinished) upstream.destroy(); });
    req.pipe(upstream);
  });
  app.use((req, res, next) => {
    if (!['GET', 'HEAD'].includes(req.method)) { res.status(405).end(); return; }
    if (/^\/(?:preview|prototype-v009|assistant-workbench|design-review)\.html$/.test(req.path)) { res.status(404).end(); return; }
    next();
  });
  const staticOptions = { dotfiles: 'deny', index: 'index.html', maxAge: 0, redirect: false };
  app.get('/admin', (_req, res) => res.redirect(308, '/admin/'));
  app.use('/admin', express.static(admin, staticOptions));
  app.use(express.static(frontend, staticOptions));
  app.use((req, res) => {
    // Only extension-free navigation gets the SPA; missing bundles/files stay 404.
    const path = decodeURIComponent(req.path);
    if (path.includes('.') || path.includes('\\') || path.startsWith('/@')) { res.status(404).end(); return; }
    // The trusted root may live under .codex; only the relative index.html is eligible.
    res.sendFile('index.html', { root: path.startsWith('/admin/') ? admin : frontend });
  });
  app.use((_error, _req, res, _next) => { if (!res.headersSent) res.status(400).end(); else res.destroy(); });
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const octop = process.argv[2] === '--octop';
  const port = octop ? 17829 : 7513;
  const server = createDesktopWeb({ port, backendPort: octop ? 17828 : 3001 }).listen(port, '127.0.0.1',
    () => console.log(`教师工作台：http://127.0.0.1:${port}/#/agent`));
  process.once('SIGTERM', () => server.close());
  process.once('SIGINT', () => server.close());
}
