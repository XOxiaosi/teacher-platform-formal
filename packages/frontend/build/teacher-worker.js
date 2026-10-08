/* The desktop shell never caches teacher data or retries a business request. */
const offlineDocument = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>教师工作室 · 连接中断</title><style>body{font-family:system-ui,sans-serif;background:#F5F1EA;color:#292723;margin:0;padding:12vh 24px}main{max-width:480px;margin:auto}h1{font-size:28px}p{line-height:1.8}a{display:inline-block;color:white;background:#B94F1D;padding:12px 24px;border-radius:8px;text-decoration:none}</style><main><h1>暂时无法连接工作室</h1><p>请检查网络后重新打开。此前已经保存的资料仍保存在工作室中；未收到保存结果的操作，请联网后先核对，再决定是否重新提交。</p><a href="/">重新连接</a></main></html>`;

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || event.request.mode !== 'navigate'
    || url.origin !== self.location.origin || !['/', '/index.html'].includes(url.pathname)) return;
  event.respondWith(fetch(event.request).catch(() => new Response(offlineDocument, {
    status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  })));
});

// Only a deliberate update action activates a waiting worker while windows are open.
self.addEventListener('message', (event) => {
  if (event.data?.type === 'APPLY_TEACHER_UPDATE' && event.source?.url
    && new URL(event.source.url).origin === self.location.origin) event.waitUntil(self.skipWaiting());
});
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
