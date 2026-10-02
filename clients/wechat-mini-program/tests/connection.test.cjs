const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { connectionUrl } = require('../utils/connection');
test('only an explicitly configured HTTPS origin may open the existing teacher connection page', () => {
  assert.equal(connectionUrl('https://school.acme.cn'), 'https://school.acme.cn/#/settings/wechat');
  for (const origin of ['', 'https://example.com', 'http://school.acme.cn', 'https://evil.cn@school.acme.cn', 'https://school.acme.cn/redirect', 'https://school.acme.cn?next=x', 'https://127.0.0.1', 'https://school.test']) assert.equal(connectionUrl(origin), '');
});
test('native navigation ignores incoming URL parameters and uses only reviewed configuration', () => {
  let page; const navigations = []; const clipboard = [];
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../pages/connect/index.js'), 'utf8'), {
    require: key => key.includes('config') ? { platformOrigin: 'https://school.acme.cn' } : { connectionUrl },
    Page: value => { page = value; }, wx: { navigateTo: value => navigations.push(value.url), setClipboardData: value => clipboard.push(value.data) },
  });
  page.openConnection({ url: 'https://evil.cn' }); page.copyConnection();
  assert.deepEqual(navigations, ['/pages/workspace/index']);
  assert.deepEqual(clipboard, ['https://school.acme.cn/#/settings/wechat']);
});
test('unconfigured source does not invent an AppID, disable domain checks or open a placeholder host', () => {
  const project = require('../project.config.json'); const config = require('../config');
  assert.equal(project.appid, undefined); assert.equal(project.setting.urlCheck, true); assert.equal(connectionUrl(config.platformOrigin), '');
});
