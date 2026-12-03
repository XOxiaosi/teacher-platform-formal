#!/usr/bin/env node
/** Persistent, loopback-only synthetic acceptance server. Never borrows DATABASE_URL or .env. */
import { createHmac, randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import net from 'node:net';
import { connectedPlatformAI } from './connected-platform-ai.mjs';
import { connectedWechat } from './connected-wechat.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function validateConnectedLocalDirectory(requested, projectRoot = root) {
  if (!requested || !isAbsolute(requested)) throw new Error('请指定源码树外的绝对数据目录。');
  let ancestor = resolve(requested); const missing = [];
  while (!existsSync(ancestor)) { missing.unshift(basename(ancestor)); ancestor = dirname(ancestor); }
  const directory = resolve(realpathSync(ancestor), ...missing);
  const relationship = relative(realpathSync(projectRoot), directory);
  if (!relationship || (!isAbsolute(relationship) && relationship !== '..' && !relationship.startsWith(`..${sep}`)) || directory === resolve(directory, '..') || directory.length < 20) throw new Error('拒绝不安全的数据目录。');
  return directory;
}

function localChild(directory, name) {
  const child = join(directory, name);
  if (!existsSync(child)) mkdirSync(child, { mode: 0o700 });
  if (!statSync(child).isDirectory() || realpathSync(child) !== child) throw new Error('本地媒体或备份目录不匹配，拒绝使用。');
  return child;
}

/** Only marker-owned keys and directories enter this isolated server; never ambient service config. */
export function buildConnectedLocalEnvironment(configuration, source = process.env, projectRoot = root) {
  if (!configuration || ![configuration.encryptionKey, configuration.actionSecret].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value))) throw new Error('验收加密配置无效。');
  if (!Number.isInteger(configuration.port) || configuration.port < 1024 || configuration.port > 65535 || [5432, 55432, 3000, 3001, 5173].includes(configuration.port)) throw new Error('数据库端口不安全。');
  const directory = validateConnectedLocalDirectory(configuration.directory, projectRoot);
  if (directory !== configuration.directory || !existsSync(directory)) throw new Error('验收标记目录不匹配。');
  const mediaRoot = localChild(directory, 'media');
  const derive = domain => createHmac('sha256', Buffer.from(configuration.encryptionKey, 'hex')).update(domain).digest('hex');
  return {
    ...Object.fromEntries(['SystemRoot', 'SYSTEMROOT', 'PATHEXT', 'TEMP', 'TMP', 'PATH'].flatMap(key => source[key] === undefined ? [] : [[key, source[key]]])),
    ...((source.ComSpec ?? source.COMSPEC) === undefined ? {} : { ComSpec: source.ComSpec ?? source.COMSPEC }),
    LANG: 'C', LC_ALL: 'C', NODE_ENV: 'development',
    DATABASE_URL: `postgresql://postgres@127.0.0.1:${configuration.port}/teacher_platform`,
    ENCRYPTION_KEY: configuration.encryptionKey, ACTION_TOKEN_SECRET: configuration.actionSecret,
    PROVIDER_KEY_ENCRYPTION_KEY: derive('teacher-platform/provider-config/v1'),
    MEDIA_ENCRYPTION_KEY: derive('teacher-platform/media-originals/v1'),
    LOCAL_SAFE_STORAGE_ROOT: mediaRoot, STORAGE_LOCAL_ROOT: mediaRoot, MEDIA_STORAGE_ROOT: mediaRoot,
    BACKUP_ROOT: localChild(directory, 'backups'),
    LOCAL_SAFE_MODE: 'true', PLATFORM_SERVICES_ENABLED: 'false', WECHAT_ILINK_ENABLED: 'false',
    LISTEN_HOST: '127.0.0.1', PORT: '3001', LOG_LEVEL: 'error', STORAGE_BACKEND: 'local',
  };
}

export async function startConnectedLocal(requested = process.argv[2]) {
  const directory = validateConnectedLocalDirectory(requested);
  const marker = join(directory, 'connected-local.json');
  const octop = process.argv[3] === '--octop';
  const octopConfig = join(dirname(directory), 'octop-local.json');
  if (octop && !existsSync(octopConfig)) throw new Error('缺少本地 Octop 配置。');
  const platformAI = octop ? { TEACHER_OCTOP_LOCAL_CONFIG: octopConfig } : connectedPlatformAI(directory, root);
  const backendPort = octop ? 17828 : 3001;
  const run = (command, args, env) => {
    const result = spawnSync(command, args, { cwd: root, env, stdio: 'inherit', windowsHide: true });
    if (result.error || result.status !== 0) throw new Error(`${command} 执行失败，数据目录保留供排查。`);
  };
  const freePort = () => new Promise((resolvePort, reject) => {
    const server = net.createServer(); server.on('error', reject);
    server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolvePort(port)); });
  });
  const listening = (port) => new Promise((resolveListening) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.once('connect', () => { socket.destroy(); resolveListening(true); });
    socket.once('error', () => { socket.destroy(); resolveListening(false); });
  });
  const version = spawnSync('initdb', ['--version'], { encoding: 'utf8' });
  if (version.status !== 0 || !/PostgreSQL\) 17\./.test(version.stdout)) throw new Error('本地验收需要 PostgreSQL 17。');
  if (await listening(backendPort)) throw new Error(`端口 ${backendPort} 已占用，未停止或覆盖现有服务。`);
  let configuration;
  if (existsSync(directory)) {
    if (!existsSync(marker)) throw new Error('已有目录没有本项目验收标记，拒绝使用。');
    configuration = JSON.parse(readFileSync(marker, 'utf8'));
    if (configuration.kind !== 'teacher-platform-connected-local/v1' || configuration.directory !== realpathSync(directory)) throw new Error('验收标记不匹配。');
  } else {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    configuration = { kind: 'teacher-platform-connected-local/v1', directory: realpathSync(directory), port: await freePort(), encryptionKey: randomBytes(32).toString('hex'), actionSecret: randomBytes(32).toString('hex') };
    writeFileSync(marker, JSON.stringify(configuration), { flag: 'wx', mode: 0o600 });
  }
  const env = { ...buildConnectedLocalEnvironment(configuration), ...(octop ? {} : connectedWechat(directory)), PORT: String(backendPort) };
  const pgEnv = { ...env, PGHOST: '127.0.0.1', PGPORT: String(configuration.port), PGUSER: 'postgres', PGDATABASE: 'postgres' };
  const pgdata = join(directory, 'postgres');
  const fresh = !existsSync(join(pgdata, 'PG_VERSION'));
  if (fresh) run('initdb', ['--no-locale', '--encoding=UTF8', '--auth=trust', '--username=postgres', '--pgdata', pgdata], env);
  if (await listening(configuration.port)) throw new Error('验收数据库端口仍在运行；请从原启动终端停止后再启动，未强制结束。');
  run('pg_ctl', ['start', '--wait', '--timeout', '30', '--pgdata', pgdata, '--log', join(directory, 'postgres.log'), '--options', `-h 127.0.0.1 -p ${configuration.port}`, '--silent'], env);
  let child;
  let stopping = false;
  function stop() { if (!stopping) { stopping = true; child?.kill('SIGTERM'); } }
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  try {
    if (fresh) run('createdb', ['teacher_platform'], pgEnv);
    run(process.execPath, [join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy', '--schema', join(root, 'packages/contracts/prisma')], env);
    run(process.execPath, [join(root, 'scripts/seed-connected-local.mjs')], env);
    if (octop) run(process.execPath, [join(root, 'scripts/seed-octop-local-budget.mjs')], env);
    child = spawn(process.execPath, [join(root, 'packages/backend/dist/index.js')], { cwd: root, env: { ...env, ...platformAI }, stdio: 'inherit', windowsHide: true });
    console.log(`本地实测后端：http://127.0.0.1:${backendPort}；持久数据：${directory}。${octop ? '已配置 Octop，发送消息可能产生模型费用。' : platformAI.DSH_RUNTIME_ENABLED ? '已加载平台 AI 配置，发送消息可能产生模型费用。' : '平台 AI 未启用。'}${env.WECHAT_ILINK_ENABLED === 'true' ? '微信扫码连接已启用，须教师在手机确认。' : '微信关闭。'}`);
    const code = await new Promise((resolveExit, reject) => { child.once('error', reject); child.once('exit', (value) => resolveExit(value ?? 0)); });
    process.exitCode = code;
  } finally {
    run('pg_ctl', ['stop', '--wait', '--timeout', '30', '--pgdata', pgdata, '--mode', 'fast', '--silent'], env);
    console.log('验收服务已停止；数据和加密配置保留，使用相同目录可以恢复。');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await startConnectedLocal();
