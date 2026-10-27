import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadGovernance, validateGovernance } from './check-project-governance.mjs';

const baseline = loadGovernance();
function changed(file, before, after) {
  const bundle = structuredClone(baseline);
  assert.ok(bundle.files[file].includes(before), `fixture text missing: ${before}`);
  bundle.files[file] = bundle.files[file].replace(before, after);
  return bundle;
}
function rejects(bundle, expected) {
  assert.ok(validateGovernance(bundle).some((error) => expected.test(error)), expected.source);
}

test('current documents form a consistent, restorable governance baseline', () => {
  assert.deepEqual(validateGovernance(baseline), []);
});
test('historical support files retain a current-product boundary', () => {
  rejects(changed('DECISIONS.md', '> 历史状态：归档参考，非当前产品源。', '> 历史状态：归档参考。'), /DECISIONS\.md.*非当前历史状态/);
  rejects(changed('DECISIONS.md', '> 现行产品入口：[PRODUCT.md](PRODUCT.md)；', '> 历史入口：[PRODUCT.md](PRODUCT.md)；'), /DECISIONS\.md.*现行产品入口/);
  rejects(changed('DECISIONS.md', '> 历史状态：归档参考，非当前产品源。', '> 状态：持续维护'), /持续维护/);
});
test('historical QA cannot claim to be current', () => {
  rejects(changed('design-qa.md', '# V006 全站 UI 修复 · 历史设计核验', '# V006 全站 UI 修复 · 当前设计核验'), /不得冒充当前设计 QA/);
  rejects(changed('design-qa.md', '> 现行产品入口：[PRODUCT.md](PRODUCT.md)；', '> 历史入口：[PRODUCT.md](PRODUCT.md)；'), /design-qa\.md.*现行产品入口/);
});
test('T017 keeps B02 as a product decision still pending', () => {
  rejects(changed('evidence/product/T017-ledger-contract.md', '本次治理时 B02 仍为待决定', 'B02 已确认'), /T017 必须说明 B02 仍为待决定/);
  rejects(changed('evidence/product/T017-ledger-contract.md', '> 历史状态：实现时期的辅助契约，非当前产品需求或业务决定。', '> 历史状态：实现时期的辅助契约。'), /T017.*非当前历史状态/);
});
test('reject duplicate document entry points', () => {
  const bundle = structuredClone(baseline);
  bundle.names.push('agent.md', 'product log.md');
  rejects(bundle, /重复入口/);
});
test('reject product and execution version drift', () => {
  const versionRow = baseline.files['PRODUCT.md'].split('\n').find(line => line.startsWith('| 需求版本 |'));
  rejects(changed('PRODUCT.md', versionRow, '| 需求版本 | V999 |'), /版本不一致/);
});
test('reject missing requirements still referenced by tasks', () => {
  rejects(changed('PRODUCT.md', '## F13｜', '## F99｜'), /F13/);
});
test('reject implementation plans referencing unknown decisions', () => {
  rejects(changed('PROJECT_LOG.md', '| B02 | 待决定 |', '| B99 | 待决定 |'), /未知需求或决定/);
});
test('reject silent approval of pending business semantics', () => {
  rejects(changed('PRODUCT.md', '| B02 | 排课时长与计费课时如何对应，普通完课能否改数量及步长 | 待决定；',
    '| B02 | 排课时长与计费课时如何对应，普通完课能否改数量及步长 | 已确认；'), /B02.*待决定/);
});
test('reject completed tasks when delivery verification is still failing', () => {
  const bundle = structuredClone(baseline);
  const match = bundle.files['PROJECT_LOG.md'].match(/\| 当前任务 \| (GOV-\d+|CHAT-\d+|UI-\d+|DEP-\d+|C\d+-\d+|A\d{2}|P\d+)/);
  assert.ok(match, 'current task must use a supported governance task identifier');
  const currentTask = match[1];
  bundle.files['PROJECT_LOG.md'] = bundle.files['PROJECT_LOG.md']
    .replace(/\| 当前任务状态 \|[^\n]+/, '| 当前任务状态 | 已完成 |')
    .replace(new RegExp(`(\\| ${currentTask} \\|[^\\n]*\\| )(?:未开始|进行中|等待确认|被阻塞|已完成|已取消)( \\|)`), '$1已完成$2')
    .replace(/\| 交付门禁 \|[^\n]+/, '| 交付门禁 | 失败 |');
  rejects(bundle, /未通过交付门禁/);
});
test('reject broken task dependencies', () => {
  const bundle = structuredClone(baseline);
  bundle.files['PROJECT_LOG.md'] = bundle.files['PROJECT_LOG.md']
    .replace(/(\| P3 \|[^\n]+\| )A02( \| (?:进行中|已完成) \|)/, '$1A99$2');
  rejects(bundle, /依赖不存在/);
});
test('reject missing evidence and invalid document anchors', () => {
  const bundle = changed('PROJECT_LOG.md', '(PRODUCT.md)', '(PRODUCT.md#不存在)');
  rejects(bundle, /锚点不存在/);
  const missing = changed('PROJECT_LOG.md', '(docs/INDEX.md)', '(evidence/missing.md)');
  rejects(missing, /链接不存在/);
});
test('reject history rewrite and incomplete history reconstruction', () => {
  const bundle = structuredClone(baseline);
  bundle.files[bundle.manifest.logParts[0]] += '静默改写\n';
  rejects(bundle, /历史原文被改写/);
  bundle.manifest.logParts.reverse();
  rejects(bundle, /历史日志拼接不完整/);
});
test('reject uncoupled test and delivery check entry points', () => {
  const bundle = structuredClone(baseline);
  bundle.package.scripts.test = 'node scripts/run-tests-with-postgres.mjs';
  rejects(bundle, /未接入完整入口/);
});
test('reject loss of real business verification boundaries even when headings remain', () => {
  for (const rule of ['不用模拟能力代替正式交付', '确认写入、权限、幂等、失败回滚与结果回读', '健康接口、演示页和模拟输出不能替代真实业务链路证据']) {
    rejects(changed('AGENTS.md', rule, '可省略'), /缺少必要约束/);
  }
});
test('reject undeclared phases and phase self-dependencies', () => {
  const undeclared = structuredClone(baseline);
  undeclared.files['PROJECT_LOG.md'] = undeclared.files['PROJECT_LOG.md']
    .replace(/(\| A02 \|[^\n]+\| )P2( \| 已完成 \|)/, '$1P99$2');
  rejects(undeclared, /依赖不存在/);
  const self = structuredClone(baseline);
  self.files['PROJECT_LOG.md'] = self.files['PROJECT_LOG.md']
    .replace(/(\| P3 \|[^\n]+\| )A02( \| (?:进行中|已完成) \|)/, '$1P3$2');
  rejects(self, /自引用/);
  rejects(changed('PROJECT_LOG.md', '阶段编号：P0、P1、P2、P3、P4、P5、P6。', '阶段编号：P0。'), /阶段定义/);
});
test('reject a tampered manifest even if its matching content is supplied', () => {
  const bundle = structuredClone(baseline);
  bundle.manifest.files.pop();
  rejects(bundle, /原始指纹/);
  const forged = structuredClone(baseline);
  forged.manifest.files[0].sha256 = 'replacement';
  forged.manifest.logSha256 = 'replacement';
  rejects(forged, /原始指纹/);
});

test('reject loss of project deployment and channel authorization boundaries', () => {
  for (const rule of ['用户已授权将最新版部署至自有阿里云网站，以 Docker + Portainer 管理', '程序发布和真实数据/密钥迁移授权分别记录在唯一账本', 'ClawChat 不恢复', '微信最终扫码由用户在手机确认', '其他未明确恢复渠道不扩围']) {
    rejects(changed('AGENTS.md', rule, '可省略'), /缺少必要约束/);
  }
});

test('reject weakening of project repository ownership and commit boundaries', () => {
  for (const rule of ['本仓库独立 Git', '唯一维护目录为 `D:/xiaosi/teacher-platform-formal`，使用 `main`', '保留现有历史和他人修改', '[xiaosi]']) {
    rejects(changed('AGENTS.md', rule, '可省略'), /缺少必要约束/);
  }
});

test('reject loss of the global entry point, path resolution and missing-file fallback', () => {
  for (const rule of ['C:/Users/13424/.codex/AGENTS.md', '自定义 CODEX_HOME 时使用实际全局目录', '全局文件不可访问时说明缺失，按用户要求和可用项目规则继续', '不在项目内创建全局规则或偏好副本']) {
    rejects(changed('AGENTS.md', rule, '可省略'), /缺少必要约束/);
  }
});

test('reject missing or empty continuation state in the current projection', () => {
  for (const field of ['长任务目标及结束条件', '当前可执行任务', '被阻塞任务及解除条件']) {
    const row = baseline.files['PROJECT_LOG.md'].split('\n').find((line) => line.startsWith(`| ${field} |`));
    assert.ok(row);
    rejects(changed('PROJECT_LOG.md', row, ''), /缺少连续执行状态/);
    rejects(changed('PROJECT_LOG.md', row, `| ${field} |  |`), /缺少连续执行状态/);
  }
});

test('historical continuation fields cannot replace the current projection', () => {
  const row = baseline.files['PROJECT_LOG.md'].split('\n').find((line) => line.startsWith('| 当前可执行任务 |'));
  const bundle = changed('PROJECT_LOG.md', row, '');
  bundle.files['PROJECT_LOG.md'] += `\n## 旧续接快照\n${row}\n`;
  rejects(bundle, /缺少连续执行状态: 当前可执行任务/);
});

test('compressed history remains byte-verifiable and cannot be silently replaced', () => {
  const directory = mkdtempSync(join(tmpdir(), 'tpf-governance-'));
  try {
    for (const name of ['AGENTS.md', 'PRODUCT.md', 'PROJECT_LOG.md', 'README.md', 'package.json']) cpSync(name, join(directory, name));
    cpSync('DECISIONS.md', join(directory, 'DECISIONS.md'));
    cpSync('design-qa.md', join(directory, 'design-qa.md'));
    cpSync('docs/INDEX.md', join(directory, 'docs/INDEX.md'));
    cpSync('evidence/product/T017-ledger-contract.md', join(directory, 'evidence/product/T017-ledger-contract.md'));
    cpSync('evidence/project-history', join(directory, 'evidence/project-history'), { recursive: true });
    assert.deepEqual(loadGovernance(directory).files, baseline.files);
    const path = join(directory, 'evidence/project-history/history-20260919.json.gz');
    const bytes = readFileSync(path); bytes[bytes.length - 1] ^= 1; writeFileSync(path, bytes);
    assert.throws(() => loadGovernance(directory), /历史压缩档案指纹不一致/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('workspace refactor archive remains byte-verifiable', () => {
  const directory = mkdtempSync(join(tmpdir(), 'tpf-governance-workspace-'));
  try {
    for (const name of ['AGENTS.md', 'PRODUCT.md', 'PROJECT_LOG.md', 'README.md', 'package.json']) cpSync(name, join(directory, name));
    cpSync('DECISIONS.md', join(directory, 'DECISIONS.md'));
    cpSync('design-qa.md', join(directory, 'design-qa.md'));
    cpSync('docs/INDEX.md', join(directory, 'docs/INDEX.md'));
    cpSync('evidence/product/T017-ledger-contract.md', join(directory, 'evidence/product/T017-ledger-contract.md'));
    cpSync('evidence/project-history', join(directory, 'evidence/project-history'), { recursive: true });
    const path = join(directory, 'evidence/project-history/workspace-refactor-20260930.json.gz');
    const bytes = readFileSync(path); bytes[bytes.length - 1] ^= 1; writeFileSync(path, bytes);
    assert.throws(() => loadGovernance(directory), /工作区重构历史归档指纹不一致/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('current handoff and requirement-to-code index cannot disappear', () => {
  rejects(changed('PROJECT_LOG.md', '### 当前续接目标', '### 旧目标'), /当前交接缺少必要内容/);
  rejects(changed('PROJECT_LOG.md', '### 可复制续接提示词', '### 后续说明'), /当前交接缺少必要内容/);
  rejects(changed('docs/INDEX.md', '## 需求 → 模块 → 文件\/接口 → 验收', '## 模块列表'), /项目索引缺少需求到验收映射/);
  rejects(changed('docs/INDEX.md', 'F20', 'FX0'), /项目索引缺少需求映射: F20/);
});

test('latest work must be reflected in the current projection date', () => {
  const row = baseline.files['PROJECT_LOG.md'].split('\n').find(line => line.startsWith('| 更新时间 |'));
  rejects(changed('PROJECT_LOG.md', row, '| 更新时间 | 2026-09-01 |'), /投影日期落后/);
});

test('product revision dates cannot outrun the document date', () => {
  const row = baseline.files['PRODUCT.md'].split('\n').find(line => line.startsWith('| 更新日期 |'));
  rejects(changed('PRODUCT.md', row, '| 更新日期 | 2026-09-01 |'), /产品日期落后/);
});

test('independent work cannot be buried in an ever-growing paragraph', () => {
  const bundle = structuredClone(baseline);
  bundle.files['PROJECT_LOG.md'] += `\n${'合并任务'.repeat(500)}\n`;
  rejects(bundle, /超长段落/);
});

test('readme is navigation rather than a second dynamic status ledger', () => {
  const bundle = structuredClone(baseline); bundle.files['README.md'] += '\n## 当前阶段\nAI 未接入\n';
  rejects(bundle, /README 不得/);
});

test('project navigation and project-specific safeguards remain discoverable', () => {
  for (const rule of ['[现行需求](PRODUCT.md)', '[唯一状态账本](PROJECT_LOG.md)', '[项目索引](docs/INDEX.md)', '[项目专属约定](docs/PROJECT_GUIDE.md)']) {
    rejects(changed('AGENTS.md', rule, '可省略'), /缺少必要约束/);
  }
});
