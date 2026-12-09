import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const canonical = ['AGENTS.md', 'PRODUCT.md', 'PROJECT_LOG.md'];
const historicalSupport = ['DECISIONS.md', 'design-qa.md', 'evidence/product/T017-ledger-contract.md'];
const currentProductLinks = {
  'DECISIONS.md': '[PRODUCT.md](PRODUCT.md)',
  'design-qa.md': '[PRODUCT.md](PRODUCT.md)',
  'evidence/product/T017-ledger-contract.md': '[PRODUCT.md](../../PRODUCT.md)',
};
const archiveSha = '349c11c49f7b05a40b80a92fa6546972ac49bec8de80f7deb4cc2ea74b083910';
// Pinned at GOV-001 intake; editing the manifest alone cannot rewrite history.
const archiveBaseline = {
  'evidence/project-history/baseline-through-20260914.md': '2507eeabb408abf25208c816da601998543f8c439c86d192d6d271a5a6a6fdd2',
  'evidence/project-history/journal-through-20260914.md': 'a0b8ab6b285e13154bae9098c3c886c0cbc78f09eb8a7cd5c9809f8b1766ba62',
  'evidence/project-history/agent-rules-through-20260914.md': '3a2411ac51e9310efe8516fddc8d15f00260a828b3bc5013bc2161f4672c544b',
};
const archiveLogSha = '74c2df9c2484f9dcae169d7922bbb70709980e0fb53f4d0d46345c9700949ad1';
const workspaceArchiveSha = '63db68237d75343011ee9f60e56437980b1e339e8f64b4f203157443f643937c';
const workspaceArchiveEntry = {
  path: 'PROJECT_LOG-through-BUG-004.md',
  bytes: 215846,
  sha256: '35538cb0239a87fa624922d1edeecf1154ad8820a30c4aafa2570b45b5d1c9c0',
};
const digest = (text) => createHash('sha256').update(text).digest('hex');
const rows = (text) => text.split('\n').filter((line) => line.startsWith('|'))
  .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));
const section = (text, heading) => text.split(`## ${heading}\n`)[1]?.split('\n## ')[0] ?? '';
const codes = (text) => text.match(/\b(?:F\d{2}|D\d{2}|B\d{2})\b/g) ?? [];

export function loadGovernance(directory = root) {
  const files = Object.fromEntries(canonical.map((name) => [name, readFileSync(resolve(directory, name), 'utf8')]));
  Object.assign(files, Object.fromEntries(historicalSupport.map((name) => [name, readFileSync(resolve(directory, name), 'utf8')])));
  const manifest = JSON.parse(readFileSync(resolve(directory, 'evidence/project-history/manifest.json'), 'utf8'));
  const archive = readFileSync(resolve(directory, 'evidence/project-history/history-20260919.json.gz'));
  if (digest(archive) !== archiveSha) throw new Error('历史压缩档案指纹不一致');
  Object.assign(files, JSON.parse(gunzipSync(archive).toString('utf8')));
  const workspaceReceipt = JSON.parse(readFileSync(resolve(directory, 'evidence/project-history/workspace-refactor-20260930-receipt.json'), 'utf8'));
  const workspaceArchive = readFileSync(resolve(directory, workspaceReceipt.archive));
  if (workspaceReceipt.sha256 !== workspaceArchiveSha || digest(workspaceArchive) !== workspaceArchiveSha) {
    throw new Error('工作区重构历史归档指纹不一致');
  }
  const workspaceFiles = JSON.parse(gunzipSync(workspaceArchive).toString('utf8'));
  const receiptEntry = workspaceReceipt.entries.find((entry) => entry.path === workspaceArchiveEntry.path);
  const archivedLog = workspaceFiles[workspaceArchiveEntry.path];
  if (workspaceReceipt.entries.length !== 1
      || receiptEntry?.bytes !== workspaceArchiveEntry.bytes
      || receiptEntry?.sha256 !== workspaceArchiveEntry.sha256
      || typeof archivedLog !== 'string'
      || Buffer.byteLength(archivedLog) !== workspaceArchiveEntry.bytes
      || digest(archivedLog) !== workspaceArchiveEntry.sha256) {
    throw new Error('工作区重构历史原文校验失败');
  }
  Object.assign(files, workspaceFiles);
  files['docs/INDEX.md'] = readFileSync(resolve(directory, 'docs/INDEX.md'), 'utf8');
  return {
    files, manifest, names: readdirSync(directory),
    package: JSON.parse(readFileSync(resolve(directory, 'package.json'), 'utf8')),
  };
}

export function validateGovernance(bundle, options = {}) {
  const { files, manifest, names } = bundle;
  const errors = [];
  const product = files['PRODUCT.md'] ?? '';
  const log = files['PROJECT_LOG.md'] ?? '';
  const exists = options.exists ?? ((path) => existsSync(resolve(root, path)));
  for (const name of canonical) if (!files[name]) errors.push(`缺少唯一入口 ${name}`);
  const historicalMetadata = Object.fromEntries(historicalSupport.map((name) => [name, (files[name] ?? '').split('\n').slice(0, 8).join('\n')]));
  for (const name of historicalSupport) if (!files[name]) errors.push(`缺少历史辅助文件 ${name}`);
  for (const [name, metadata] of Object.entries(historicalMetadata)) {
    if (!/^> 历史状态：.*非当前/m.test(metadata)) errors.push(`${name} 缺少非当前历史状态`);
    if (!metadata.includes(`> 现行产品入口：${currentProductLinks[name]}`)) errors.push(`${name} 缺少现行产品入口`);
  }
  if (/^> 状态：持续维护/m.test(historicalMetadata['DECISIONS.md'] ?? '')) {
    errors.push('DECISIONS.md 不得在元信息中宣称持续维护');
  }
  if (/^# .*当前设计核验/m.test(historicalMetadata['design-qa.md'] ?? '')) {
    errors.push('design-qa.md 不得冒充当前设计 QA');
  }
  const aliases = new Set(['agent.md', 'agents.md', 'product.md', 'productlog.md']);
  for (const name of names) {
    if (!canonical.includes(name) && aliases.has(name.toLowerCase().replace(/[ _-]/g, ''))) {
      errors.push(`存在重复入口 ${name}`);
    }
  }
  const requiredAgentLinks = new Set(['PRODUCT.md', 'PROJECT_LOG.md', 'docs/INDEX.md', 'docs/PROJECT_GUIDE.md']);
  for (const [name, text] of canonical.map((name) => [name, files[name] ?? ''])) {
    for (const match of text.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      const target = match[1];
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
      const [rawPath, anchor] = target.split('#');
      const path = decodeURIComponent(rawPath || name);
      if (name === 'AGENTS.md') requiredAgentLinks.delete(path);
      if (!(path in files) && !exists(path)) errors.push(`${name} 链接不存在: ${path}`);
      if (anchor && path in files) {
        const headings = [...files[path].matchAll(/^#+ (.+)$/gm)].map((m) => m[1].toLowerCase().replace(/ /g, '-'));
        if (!headings.includes(decodeURIComponent(anchor))) errors.push(`${name} 锚点不存在: ${target}`);
      }
    }
  }
  for (const path of requiredAgentLinks) errors.push(`AGENTS.md 缺少项目入口: ${path}`);
  const requirements = [...product.matchAll(/^## (F\d{2})｜/gm)].map((m) => m[1]);
  for (const code of new Set(requirements)) {
    if (requirements.filter((value) => value === code).length !== 1) errors.push(`需求编号重复: ${code}`);
  }
  const decisions = rows(section(product, '待你决定与修改的内容'))
    .filter(([id]) => /^[DB]\d{2}$/.test(id));
  const known = new Set([...requirements, ...decisions.map(([id]) => id)]);
  for (const id of new Set(decisions.map(([id]) => id))) {
    if (decisions.filter(([code]) => code === id).length !== 1) errors.push(`决定编号重复: ${id}`);
  }
  const plan = section(log, '当前执行计划');
  for (const id of codes(plan)) if (!known.has(id)) errors.push(`执行计划引用未知需求或决定: ${id}`);
  const phases = new Set((plan.match(/阶段编号：([^。]+)/)?.[1] ?? '').match(/P\d+/g) ?? []);
  const tasks = rows(plan).filter(([id]) => /^(?:GOV-\d+|CHAT-\d+|UI-\d+|DEP-\d+|C\d+-\d+|A\d{2}|P\d+)$/.test(id));
  const ids = tasks.map(([id]) => id);
  for (const id of new Set(ids)) if (ids.filter((value) => value === id).length !== 1) errors.push(`任务重复: ${id}`);
  for (const [id, refs, , dependencies, status] of tasks) {
    if (!codes(refs).length && !refs.includes('治理')) errors.push(`${id} 缺少需求关联`);
    if (!['未开始', '进行中', '等待确认', '被阻塞', '已完成', '已取消'].includes(status)) errors.push(`${id} 状态无效`);
    for (const dep of dependencies.match(/\b(?:GOV-\d+|CHAT-\d+|UI-\d+|DEP-\d+|C\d+-\d+|A\d{2}|P\d+)\b/g) ?? []) {
      if ((!ids.includes(dep) && !phases.has(dep)) || dep === id) errors.push(`${id} 依赖不存在或自引用: ${dep}`);
    }
  }
  const productDate = rows(product).find(([key]) => key === '更新日期')?.[1]?.match(/\d{4}-\d{2}-\d{2}/)?.[0];
  const revisionDates = [...section(product, '版本记录').matchAll(/\d{4}-\d{2}-\d{2}/g)].map(match => match[0]);
  if (!productDate || revisionDates.some(date => date > productDate)) errors.push('产品日期落后于版本记录');
  const indexedRequirements = new Set(codes(files['docs/INDEX.md'] ?? ''));
  for (const requirement of requirements) {
    if (!indexedRequirements.has(requirement)) errors.push(`项目索引缺少需求映射: ${requirement}`);
  }
  for (const name of ['check:governance', 'test:governance']) {
    if (!bundle.package.scripts[name]) errors.push(`缺少脚本 ${name}`);
  }
  if (!bundle.package.scripts.check?.includes('check:governance')
      || !bundle.package.scripts.test?.includes('test:governance')) errors.push('治理检查未接入完整入口');
  if (manifest.logSha256 !== archiveLogSha || manifest.files.length !== Object.keys(archiveBaseline).length
      || manifest.files.some((entry) => archiveBaseline[entry.path] !== entry.sha256 || entry.prefixLines !== 4)
      || new Set(manifest.files.map((entry) => entry.path)).size !== manifest.files.length) {
    errors.push('历史清单偏离 GOV-001 原始指纹');
  }
  const bodies = {};
  for (const entry of manifest.files) {
    const content = files[entry.path];
    if (content === undefined) { errors.push(`历史附件缺失: ${entry.path}`); continue; }
    bodies[entry.path] = content.split('\n').slice(entry.prefixLines).join('\n');
    if (digest(bodies[entry.path]) !== entry.sha256) errors.push(`历史原文被改写: ${entry.path}`);
  }
  if (digest(manifest.logParts.map((path) => bodies[path] ?? '').join('')) !== manifest.logSha256) {
    errors.push('历史日志拼接不完整');
  }
  const workspaceLog = files[workspaceArchiveEntry.path];
  if (typeof workspaceLog !== 'string'
      || Buffer.byteLength(workspaceLog) !== workspaceArchiveEntry.bytes
      || digest(workspaceLog) !== workspaceArchiveEntry.sha256) {
    errors.push('工作区重构历史原文被改写');
  }
  return [...new Set(errors)];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = validateGovernance(loadGovernance());
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  } else console.log('Project governance check passed: canonical documents, references, test entry points and history integrity.');
}
