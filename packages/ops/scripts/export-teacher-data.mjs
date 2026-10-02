#!/usr/bin/env node
/** P6-EXPORT: teacher-scoped stored-data export. Business ciphertext remains
 * encrypted. Readable/decrypted export is a separate work package.
 * Usage: --teacher-id ID | --email EMAIL | --database-name teacher_db_ID
 *        [--out EMPTY_DIRECTORY] [--zip]
 * Every model/field requires explicit classification. No credentials, auth,
 * claim or lease tokens; no unfiltered database or directory exports.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import { resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertSafeExportBaseUrl, assertSafeTeacherDatabaseName, SHARED_DB_NAME } from '../lib/db-safety.mjs';
import { createStoreOnlyZip } from '../lib/zip-writer.mjs';
import { databaseNameFromUrl, loadDatabaseUrl, projectRoot, psqlEnvironment,
  psqlQuery, quoteIdentifier, quoteLiteral, run, withPostgresBinPath } from '../lib/pg-utils.mjs';
import { EXPORT_POLICY, BUSINESS_TABLES, SHARED_DB_TABLES, validateExportPolicy,
  assertExportTeacherId, exportModelPolicy } from '../lib/teacher-export-policy.mjs';
import { chmodPrivate, collectExportZipEntries, exportMediaKeysFromRows,
  exportTeacherMedia, prepareExportDirectory, createTeacherExportStorage, redactedMediaEntry, mediaSourceKeys } from '../lib/teacher-export-media.mjs';
export { BUSINESS_TABLES, TEACHER_DB_TABLES, SHARED_DB_TABLES } from '../lib/teacher-export-policy.mjs';
export { chmodPrivate, collectExportZipEntries, exportMediaKeysFromRows, exportTeacherMedia } from '../lib/teacher-export-media.mjs';
const SHARED_DB = SHARED_DB_NAME;
const SHARED_TABLE_SET = new Set(SHARED_DB_TABLES);
const digest = value => createHash('sha256').update(value).digest('hex');
const jsonText = value => `${JSON.stringify(value, null, 2)}\n`;
const writePrivate = (path, value) => writeFile(path, value, { encoding: 'utf8', flag: 'wx', mode: 0o600 });

export function parseArgs(argv) {
  const args = { teacherId: undefined, email: undefined, databaseName: undefined, out: undefined, zip: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--teacher-id') args.teacherId = argv[++i];
    else if (arg === '--email') args.email = argv[++i];
    else if (arg === '--database-name') args.databaseName = argv[++i];
    else if (arg === '--out') args.out = argv[++i];
    else if (arg === '--zip') args.zip = true;
    else if (arg.startsWith('--')) throw new Error(`未知参数: ${arg}`);
  }
  const identityCount = [args.teacherId, args.email, args.databaseName].filter((v) => v).length;
  if (identityCount !== 1) {
    throw new Error('用法: export-teacher-data --teacher-id <id> | --email <email> | --database-name <teacher_db_xxx> [--out <dir>] [--zip]');
  }
  return args;
}

/** Only approved public account fields are selected, never passwordHash. */
export function readTeacherAccount(sourceUrl, { teacherId, email }) {
  validateExportPolicy();
  if (!teacherId && !email) throw new Error('SAFETY_BLOCK: account identity required');
  const where = teacherId ? `"id" = ${quoteLiteral(assertExportTeacherId(teacherId))}` : `"email" = ${quoteLiteral(email)}`;
  const fields = EXPORT_POLICY.TeacherRegistry.fields.map(quoteIdentifier).join(',');
  const rows = psqlQuery(sourceUrl, SHARED_DB, `SELECT row_to_json(t) FROM (SELECT ${fields} FROM "TeacherRegistry" WHERE ${where}) t`);
  if (rows.length > 1) throw new Error('SAFETY_BLOCK: ambiguous teacher account');
  return rows.length ? JSON.parse(rows[0]) : null;
}

/** Every table, including private databases, is filtered by the resolved owner. */
export function exportTable(sourceUrl, databaseName, table, teacherId) {
  const policy = exportModelPolicy(table);
  assertExportTeacherId(teacherId);
  if (policy.source === 'shared_db' && databaseName !== SHARED_DB) throw new Error('SAFETY_BLOCK: shared model source mismatch');
  const env = withPostgresBinPath({ ...psqlEnvironment(sourceUrl, databaseName), PGCLIENTENCODING: 'UTF8' });
  const fields = policy.fields.map(quoteIdentifier).join(',');
  const sql = `SELECT row_to_json(t) FROM (SELECT ${fields} FROM ${quoteIdentifier(table)} WHERE "teacherId" = ${quoteLiteral(teacherId)}) t`;
  const result = run('psql', ['-At', '-v', 'ON_ERROR_STOP=1', '-c', sql], { env });
  if (result.error || result.status !== 0) throw new Error(`导出表 ${table} 失败；导出未完成`);
  return result.stdout.split(/\r?\n/).filter(line => line.length > 0);
}

/** A private database must have exactly one registered owner. */
export function lookupTeacherIdByDatabaseName(sourceUrl, databaseName) {
  if (databaseName === SHARED_DB) throw new Error('SAFETY_BLOCK: shared database requires teacher identity');
  const rows = psqlQuery(sourceUrl, SHARED_DB,
    `SELECT "id" FROM "TeacherRegistry" WHERE "databaseName" = ${quoteLiteral(databaseName)} LIMIT 2`);
  if (rows.length > 1) throw new Error('SAFETY_BLOCK: ambiguous registered database owner');
  return rows.length ? assertExportTeacherId(rows[0]) : null;
}
export function resolveMediaRoot() {
  return process.env.MEDIA_STORAGE_ROOT ? resolve(process.env.MEDIA_STORAGE_ROOT) : resolve(projectRoot, '.data');
}

/** Check live tombstones around media IO and before reporting completion. */
export function assertCurrentMedia(sourceUrl, databaseName, teacherId, assetIds) {
  const ids = [...new Set(assetIds)];
  if (!ids.length) return;
  assertExportTeacherId(teacherId);
  for (const id of ids) assertExportTeacherId(id);
  const sql = `SELECT count(*) FROM "MediaAsset" WHERE "teacherId"=${quoteLiteral(teacherId)} AND "orphanStatus" <> 'redacted' AND "id" IN (SELECT jsonb_array_elements_text(${quoteLiteral(JSON.stringify(ids))}::jsonb));`;
  const result = run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
    env: withPostgresBinPath({ ...psqlEnvironment(sourceUrl, databaseName), PGCLIENTENCODING: 'UTF8' }), spawn: { input: sql },
  });
  if (result.error || result.status !== 0 || Number(result.stdout.trim()) !== ids.length) throw new Error('媒体已删除或当前状态无法核对，导出未完成');
}

/** Remove only enumerated files created by this export if validation fails. */
export async function guardMediaExport(check, work, { outDir, paths, getZipPath = () => null }) {
  const root = resolve(outDir);
  const targets = [...new Set(paths)].map(path => {
    const target = resolve(root, path); const rel = relative(root, target);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('SAFETY_BLOCK: invalid staged export path');
    return target;
  });
  try { await check(); const result = await work(); await check(); return result; }
  catch (error) {
    const zip = getZipPath();
    if (zip && resolve(zip) !== `${root}.zip`) throw new Error('SAFETY_BLOCK: invalid staged export zip');
    for (const target of [...targets, ...(zip ? [zip] : [])]) {
      try { await unlink(target); } catch (cleanupError) { if (cleanupError.code !== 'ENOENT') throw cleanupError; }
    }
    throw error;
  }
}

export async function main(argv = process.argv.slice(2)) {
  validateExportPolicy();
  const args = parseArgs(argv);
  const { url: sourceUrl } = assertSafeExportBaseUrl(loadDatabaseUrl());
  const sourceDatabaseName = databaseNameFromUrl(sourceUrl);
  let account;
  if (args.databaseName) {
    assertSafeTeacherDatabaseName(args.databaseName, sourceDatabaseName);
    const owner = lookupTeacherIdByDatabaseName(sourceUrl, args.databaseName);
    if (!owner) throw new Error('SAFETY_BLOCK: database has no registered teacher owner');
    account = readTeacherAccount(sourceUrl, { teacherId: owner });
  } else account = readTeacherAccount(sourceUrl, args);
  if (!account) throw new Error('教师不存在——请确认 TeacherRegistry 记录');
  const teacherId = assertExportTeacherId(account.id);
  const databaseName = account.databaseName;
  if (databaseName !== SHARED_DB) {
    assertSafeTeacherDatabaseName(databaseName, sourceDatabaseName);
    if (lookupTeacherIdByDatabaseName(sourceUrl, databaseName) !== teacherId) throw new Error('SAFETY_BLOCK: registered database owner mismatch');
  }
  const outDir = resolve(args.out ?? `export-${teacherId}`);
  await prepareExportDirectory(outDir, args.zip);
  const tablesDir = resolve(outDir, 'tables');
  // Exclusive creation also prevents two exporters from sharing an empty root.
  await mkdir(tablesDir, { mode: 0o700 });
  const manifest = {
    version: '1.1', exportedAt: new Date().toISOString(), teacherId, email: account.email, databaseName,
    representation: 'stored_encoding',
    note: '全部已分类教师业务表及未删除媒体副本；已删除原件仅保留删除标记。业务密文保留原格式，本包不提供解密。认证资料、凭据、claim/lease token 已排除。',
    tables: [], media: [],
  };
  let mediaKeys = [];
  let deletedMedia = [];
  let activeMedia = [];
  for (const table of BUSINESS_TABLES) {
    const shared = SHARED_TABLE_SET.has(table);
    const lines = exportTable(sourceUrl, shared ? SHARED_DB : databaseName, table, teacherId);
    if (table === 'MediaAsset') {
      mediaKeys = exportMediaKeysFromRows(lines, teacherId);
      deletedMedia = lines.map(line => redactedMediaEntry(JSON.parse(line), teacherId)).filter(Boolean);
      activeMedia = lines.map(line => JSON.parse(line)).filter(row => row.orphanStatus !== 'redacted');
    }
    const file = `tables/${table.toLowerCase()}.jsonl`;
    const content = lines.length ? `${lines.join('\n')}\n` : '';
    await writePrivate(resolve(outDir, file), content);
    manifest.tables.push({ table, source: shared ? 'shared_db' : 'teacher_db', file, rows: lines.length, sha256: digest(content) });
  }
  const check = () => assertCurrentMedia(sourceUrl, databaseName, teacherId, activeMedia.map(row => row.id));
  let ownedZip = null;
  const result = await guardMediaExport(check, async () => {
  if (mediaKeys.length) {
    const storage = createTeacherExportStorage(process.env, resolveMediaRoot(), teacherId);
    const ownersByKey = new Map();
    for (const row of activeMedia) for (const key of mediaSourceKeys(row, teacherId)) {
      ownersByKey.set(key, [...(ownersByKey.get(key) ?? []), row.id]);
    }
    manifest.media = await exportTeacherMedia({ async get(key) {
      const current = () => assertCurrentMedia(sourceUrl, databaseName, teacherId, ownersByKey.get(key));
      current(); const bytes = await storage.get(key); current(); return bytes;
    } }, mediaKeys, outDir, teacherId);
  }
  manifest.media.push(...deletedMedia);
  const accountContent = jsonText(account);
  manifest.accountSha256 = digest(accountContent);
  await writePrivate(resolve(outDir, 'account.json'), accountContent);
  await writePrivate(resolve(outDir, 'manifest.json'), jsonText(manifest));
  const entries = await collectExportZipEntries(outDir, manifest);
  let zipPath = null;
  let zipBytes = 0;
  if (args.zip) {
    zipPath = `${outDir}.zip`;
    const result = await createStoreOnlyZip({ outputPath: zipPath, entries, exclusive: true, onCreated: () => { ownedZip = zipPath; } });
    zipBytes = result.sizeBytes;
    await chmodPrivate(zipPath);
  }
  return { tool: 'export-teacher-data', teacherId, email: account.email,
    databaseName, out: outDir, zip: zipPath, zipBytes, tables: manifest.tables.length,
    totalRows: manifest.tables.reduce((sum, item) => sum + item.rows, 0),
    mediaFiles: manifest.media.filter(item => item.status !== 'deleted').length, deletedMedia: deletedMedia.length,
    mediaBytes: manifest.media.reduce((sum, item) => sum + (item.sizeBytes ?? 0), 0),
    accountSha256: manifest.accountSha256, exportedAt: manifest.exportedAt };
  }, { outDir, paths: [...manifest.tables.map(item => item.file), ...mediaKeys, 'account.json', 'manifest.json'], getZipPath: () => ownedZip });
  process.stdout.write(`${JSON.stringify(result)}\n`);
  return result;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; });
}
