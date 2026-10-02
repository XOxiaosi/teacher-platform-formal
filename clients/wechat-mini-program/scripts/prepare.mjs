import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { connectionUrl } = require('../utils/connection.js');
const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [appId, origin] = process.argv.slice(2);
if (!/^wx[0-9a-f]{16}$/i.test(appId ?? '') || !connectionUrl(origin)) {
  throw new Error('请提供真实小程序 AppID 和已获准的 HTTPS 业务域名：node clients/wechat-mini-program/scripts/prepare.mjs <AppID> <https://业务域名>');
}
const output = path.resolve(source, '../../.local/wechat-mini-program');
await mkdir(output, { recursive: true });
await cp(source, output, { recursive: true, filter: item => !['scripts', 'tests'].includes(path.basename(item)) });
const project = JSON.parse(await readFile(path.join(source, 'project.config.json'), 'utf8'));
await writeFile(path.join(output, 'project.config.json'), `${JSON.stringify({ ...project, appid: appId }, null, 2)}\n`);
await writeFile(path.join(output, 'config.js'), `module.exports = ${JSON.stringify({ platformOrigin: origin })};\n`);
console.log(`已准备本地小程序目录：${output}。尚未上传、审核或发布。`);
