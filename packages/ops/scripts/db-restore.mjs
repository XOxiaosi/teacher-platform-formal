#!/usr/bin/env node
/**
 * Restore only into a new, quarantined database. No direct overwrite/cutover.
 * --database <original> --from <dump> --target <restore database>
 * RESTORE_PRIVACY_AUTHORITY_URL must identify the CURRENT online source;
 * dedicated teacher DBs also require RESTORE_PRIVACY_REGISTRY_URL.
 * Backup row evidence is independent of the live source. Restore uses a single
 * transaction, privacy replay is fail-closed, and ALL outcomes disable target
 * connections. --cleanup-on-failure opts into removing a failed target.
 */

import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertSafeBaseUrl,
  assertSafeRestoreDatabaseName,
  assertSafeTeacherDatabaseName,
  SHARED_DB_NAME,
} from '../lib/db-safety.mjs';
import {
  databaseNameFromUrl,
  loadDatabaseUrl,
  psqlEnvironment,
  psqlMaintenance,
  psqlQuery,
  quoteIdentifier,
  quoteLiteral,
  run,
  withDatabase,
  withPostgresBinPath,
} from '../lib/pg-utils.mjs';
import { assertDifferentDatabases, readDumpRowCounts, databaseRowCounts, compareRowCounts } from '../lib/restore-verification.mjs';
import { loadPrivacyAuthority, replayPrivacyAuthority, verifyAdminAuthorityUnchanged, verifyAccountAuthorityUnchanged } from '../lib/restore-privacy.mjs';
import { verifyI2AuthorityUnchanged } from '../lib/restore-i2.mjs';

const DEFAULT_BACKUP_ROOT = process.env.BACKUP_ROOT
  ?? (process.platform === 'win32'
    ? `${process.env.TEMP || 'C:/Windows/Temp'}/teacher-platform-backups`
    : '/var/backups/teacher-platform');

export function parseArgs(argv) {
  const args = {
    database: undefined,
    from: undefined,
    target: undefined,
    force: false,
    cleanupOnFailure: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--database') args.database = argv[++i];
    else if (arg === '--from') args.from = argv[++i];
    else if (arg === '--target') args.target = argv[++i];
    else if (arg === '--force') args.force = true;
    else if (arg === '--cleanup-on-failure') args.cleanupOnFailure = true;
    else if (arg.startsWith('--')) throw new Error(`未知参数: ${arg}`);
  }
  if (!args.database || !args.from) {
    throw new Error('用法: db-restore --database <dbName> --from <dump 文件或清单项> [--target <restore_xxx>] [--cleanup-on-failure] [--force]');
  }
  if (args.cleanupOnFailure && !args.target) {
    throw new Error('SAFETY_BLOCK: --cleanup-on-failure 仅可与 drill --target 一起使用');
  }
  return args;
}

/**
 * 解析 --from：可为 MANIFEST 里的裸文件名（在 daily/ 下）、daily/ 下相对路径或
 * BACKUP_ROOT 内相对路径。返回绝对路径 + 裸文件名。
 */
export function resolveDumpSource(root, from) {
  const rootResolved = resolve(root);
  const normalized = normalize(from);
  const candidatePaths = [normalized];
  if (!normalized.includes('/') && !normalized.includes('\\')) {
    // 裸文件名 → 先尝试 daily/ 下（备份产物落点），再尝试 root 下
    candidatePaths.push(`daily/${normalized}`);
  } else if (!normalized.startsWith('daily')) {
    candidatePaths.push(`daily/${normalized}`);
  }

  for (const candidateRaw of candidatePaths) {
    const candidate = resolve(rootResolved, candidateRaw);
    if (candidate !== rootResolved && !candidate.startsWith(`${rootResolved}${sep}`)) {
      throw new Error('SAFETY_BLOCK: --from 路径必须在 BACKUP_ROOT 内');
    }
    if (candidate.split(sep).includes('..')) {
      throw new Error('SAFETY_BLOCK: --from 路径禁止 .. 穿越');
    }
    if (existsSync(candidate)) {
      return { absolute: candidate, fileName: candidate.split(sep).pop() };
    }
  }
  throw new Error(`SAFETY_BLOCK: dump 文件不存在: ${from}`);
}

/** 在 MANIFEST（daily/MANIFEST-*.json）中查找 --database 对应的 sha256。 */
export function lookupManifestSha(root, databaseName, fileName) {
  const dailyDir = resolve(root, 'daily');
  if (!existsSync(dailyDir)) return undefined;
  const manifests = readdirManifests(dailyDir);
  for (const manifestPath of manifests) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const entry = manifest.databases?.find((item) => item.name === databaseName && item.file === fileName);
    if (entry?.sha256) return entry.sha256;
  }
  return undefined;
}

function readdirManifests(dailyDir) {
  return readdirSync(dailyDir)
    .filter((name) => /^MANIFEST-\d{8}T\d{6}\.json$/.test(name) || /^MANIFEST-\d{14}\.json$/.test(name))
    .map((name) => resolve(dailyDir, name));
}

/** sha256 校验文件；不匹配抛错。 */
export async function assertFileSha256(absolute, expectedSha) {
  if (!expectedSha) {
    throw new Error('SAFETY_BLOCK: dump 不属于任何受信 MANIFEST，禁止恢复');
  }
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(absolute)) hash.update(chunk);
  const actual = hash.digest('hex');
  if (actual !== expectedSha) {
    throw new Error(`SAFETY_BLOCK: sha256 不匹配（清单 ${expectedSha} vs 实际 ${actual}）`);
  }
}

/** 行数冒烟：关键表 students/payments count 一致（对比源库与恢复库）。 */
export function smokeRows(sourceUrl, sourceDatabaseName, restoredUrl, restoredName) {
  assertDifferentDatabases(sourceUrl, sourceDatabaseName, restoredUrl, restoredName);
  const tables = ['Student', 'Payment'];
  const report = [];
  for (const table of tables) {
    const sourceCount = psqlQuery(
      sourceUrl, sourceDatabaseName,
      `SELECT COUNT(*) FROM ${quoteIdentifier(table)}`,
    )[0] ?? '0';
    const restoredCount = psqlQuery(
      restoredUrl, restoredName,
      `SELECT COUNT(*) FROM ${quoteIdentifier(table)}`,
    )[0] ?? '0';
    report.push({ table, source: sourceCount, restored: restoredCount, match: sourceCount === restoredCount });
  }
  const allMatch = report.every((r) => r.match);
  return { report, allMatch };
}

function databaseExists(maintenanceUrl, databaseName) {
  const rows = psqlMaintenance(
    maintenanceUrl,
    `SELECT 1 FROM pg_database WHERE datname = ${quoteLiteral(databaseName)}`,
  );
  return rows.length > 0;
}

function terminateAndDrop(maintenanceUrl, databaseName) {
  psqlMaintenance(
    maintenanceUrl,
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ${quoteLiteral(databaseName)} AND pid <> pg_backend_pid()`,
  );
  psqlMaintenance(maintenanceUrl, `DROP DATABASE IF EXISTS ${quoteIdentifier(databaseName)}`);
}

/** drill 失败时默认保留目标库；只有显式 opt-in 才清理。 */
export function cleanupFailedDrill({
  cleanupOnFailure,
  maintenanceUrl,
  target,
  terminateAndDropImpl = terminateAndDrop,
}) {
  if (!cleanupOnFailure) return { cleaned: false, retained: true };
  terminateAndDropImpl(maintenanceUrl, target);
  return { cleaned: true, retained: false };
}

function createDatabase(maintenanceUrl, databaseName) {
  psqlMaintenance(maintenanceUrl, `CREATE DATABASE ${quoteIdentifier(databaseName)} TEMPLATE template0 CONNECTION LIMIT 0`);
}

function quarantineDatabase(maintenanceUrl, databaseName) {
  psqlMaintenance(maintenanceUrl, `ALTER DATABASE ${quoteIdentifier(databaseName)} ALLOW_CONNECTIONS false`);
  psqlMaintenance(maintenanceUrl, `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
    WHERE datname=${quoteLiteral(databaseName)} AND pid<>pg_backend_pid()`);
}

function pgRestore(dumpPath, restoredUrl, restoredName) {
  const env = withPostgresBinPath(psqlEnvironment(restoredUrl, restoredName));
  // Credentials stay in the client environment, not the process argument list.
  const result = run('pg_restore', ['-Fc', '--single-transaction', '--exit-on-error', '--no-owner', '--no-privileges', '-d', restoredName, dumpPath], { env });
  if (result.error || result.status !== 0) {
    // COPY diagnostics can include the original business row. Do not echo it.
    throw new Error(`pg_restore failed (exit ${result.status ?? 'unavailable'}): 目标恢复未完成，未批准接入`);
  }
}

export async function main() {
  const { database, from, target, force, cleanupOnFailure } = parseArgs(process.argv.slice(2));
  if (!target || force) {
    throw new Error('SAFETY_BLOCK: 禁止直接 --force 覆盖；必须使用新建 --target 隔离恢复，生产切换尚未支持');
  }
  const { url: sourceUrl } = assertSafeBaseUrl(loadDatabaseUrl());
  const sourceDatabaseName = databaseNameFromUrl(sourceUrl);
  const maintenanceUrl = withDatabase(sourceUrl, 'postgres');
  const root = resolve(DEFAULT_BACKUP_ROOT);
  if (database !== SHARED_DB_NAME) assertSafeTeacherDatabaseName(database, sourceDatabaseName);
  assertSafeRestoreDatabaseName(target);
  assertDifferentDatabases(sourceUrl, database, sourceUrl, target);
  if (databaseExists(maintenanceUrl, target)) throw new Error(`SAFETY_BLOCK: 演练目标库已存在: ${target}`);
  const restoredUrl = withDatabase(sourceUrl, target);
  // Before creating any database, prove the explicit current authority is reachable.
  loadPrivacyAuthority({ database, restoredUrl, target });
  const { absolute: dumpPath, fileName } = resolveDumpSource(root, from);
  await assertFileSha256(dumpPath, lookupManifestSha(root, database, fileName));
  // Read the actual hashed archive, also supporting older manifests lacking counts.
  const expectedRows = await readDumpRowCounts(dumpPath);
  process.stdout.write(`quarantined restore: ${database} → ${target}\n`);
  let created = false;
  try {
    createDatabase(maintenanceUrl, target);
    created = true;
    psqlMaintenance(maintenanceUrl, `REVOKE CONNECT ON DATABASE ${quoteIdentifier(target)} FROM PUBLIC`);
    pgRestore(dumpPath, restoredUrl, target);
    const { report, allMatch } = compareRowCounts(expectedRows, databaseRowCounts(restoredUrl, target));
    if (!allMatch) {
      const failedTables = report.filter(row => !row.match).map(row => row.table).join(',');
      throw new Error(`SAFETY_BLOCK: 独立备份行数校验失败 (${failedTables})`);
    }
    // Re-read AFTER restore; never apply a snapshot captured before a long restore.
    const authority = loadPrivacyAuthority({ database, restoredUrl, target });
    const privacy = replayPrivacyAuthority(restoredUrl, target, authority);
    const latestAuthority = loadPrivacyAuthority({ database, restoredUrl, target });
    verifyAccountAuthorityUnchanged(authority, latestAuthority);
    verifyAdminAuthorityUnchanged(authority, latestAuthority);
    verifyI2AuthorityUnchanged(authority, latestAuthority);
    quarantineDatabase(maintenanceUrl, target);
    process.stdout.write(JSON.stringify({ tool: 'db-restore', mode: 'quarantined', database, target,
      rowMatch: true, verification: 'hashed-dump-row-counts-before-privacy', ...privacy,
      connectionsAllowed: false, readyForCutover: false,
      limitation: '仅完成隔离恢复；上线需独立完整删除账本、最新重放和受控切换。未恢复媒体文件/DSH会话文件。',
    }) + '\n');
  } catch (error) {
    // Even a failed/partially restored database must never become an app source.
    if (created) {
      quarantineDatabase(maintenanceUrl, target);
      const cleanup = cleanupFailedDrill({ cleanupOnFailure, maintenanceUrl, target });
      process.stderr.write(cleanup.cleaned ? `failed target removed: ${target}\n` : `failed target quarantined (connections disabled): ${target}\n`);
    }
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
