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
test('T017 keeps its historical support label', () => {
  rejects(changed('evidence/product/T017-ledger-contract.md', '> 历史状态：实现时期的辅助契约，非当前产品需求或业务决定。', '> 历史状态：实现时期的辅助契约。'), /T017.*非当前历史状态/);
});
test('reject duplicate document entry points', () => {
  const bundle = structuredClone(baseline);
  bundle.names.push('agent.md', 'product log.md');
  rejects(bundle, /重复入口/);
});
test('reject missing requirements still referenced by tasks', () => {
  rejects(changed('PRODUCT.md', '## F13｜', '## F99｜'), /F13/);
});
test('reject implementation plans referencing unknown decisions', () => {
  rejects(changed('PROJECT_LOG.md', '| B02 | 待决定 |', '| B99 | 待决定 |'), /未知需求或决定/);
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
test('reject undeclared phases and phase self-dependencies', () => {
  const undeclared = structuredClone(baseline);
  undeclared.files['PROJECT_LOG.md'] = undeclared.files['PROJECT_LOG.md']
    .replace(/(\| A02 \|[^\n]+\| )P2( \| 已完成 \|)/, '$1P99$2');
  rejects(undeclared, /依赖不存在/);
  const self = structuredClone(baseline);
  self.files['PROJECT_LOG.md'] = self.files['PROJECT_LOG.md']
    .replace(/(\| P3 \|[^\n]+\| )A02( \| (?:进行中|已完成) \|)/, '$1P3$2');
  rejects(self, /自引用/);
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

test('product revision dates cannot outrun the document date', () => {
  const row = baseline.files['PRODUCT.md'].split('\n').find(line => line.startsWith('| 更新日期 |'));
  rejects(changed('PRODUCT.md', row, '| 更新日期 | 2026-09-01 |'), /产品日期落后/);
});


test('project navigation checks link targets and permits new wording', () => {
  assert.deepEqual(validateGovernance(changed('AGENTS.md', '[现行需求]', '[教师平台功能]')), []);
  for (const path of ['PRODUCT.md', 'PROJECT_LOG.md', 'docs/INDEX.md', 'docs/PROJECT_GUIDE.md']) {
    const bundle = changed('AGENTS.md', '(' + path + ')', '(README.md)');
    rejects(bundle, /AGENTS\.md 缺少项目入口/);
  }
});

test('the index covers current requirements without prescribing a heading', () => {
  const bundle = changed('docs/INDEX.md', '## 需求 → 模块 → 文件/接口 → 验收', '## 模块列表');
  assert.deepEqual(validateGovernance(bundle), []);
  rejects(changed('docs/INDEX.md', 'F20', 'FX0'), /项目索引缺少需求映射: F20/);
});

test('current product decisions can be updated independently of historical records', () => {
  const decision = baseline.files['PRODUCT.md'].split('\n').find((line) => line.startsWith('| B02 |'));
  const bundle = changed('PRODUCT.md', decision, '| B02 | 排课与计费 | 已确认，按产品记录的决定执行 |');
  assert.deepEqual(validateGovernance(bundle), []);
});
