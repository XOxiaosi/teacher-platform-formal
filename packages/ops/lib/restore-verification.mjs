/** Independent evidence from a custom dump, never from a changing/live target. */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { psqlQuery, withPostgresBinPath } from './pg-utils.mjs';

export async function readDumpRowCounts(dumpPath) {
  const child = spawn('pg_restore', ['--data-only', '--no-owner', '--no-privileges', '--file=-', dumpPath], {
    env: withPostgresBinPath(process.env), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const counts = {};
  let table = null;
  let errorText = '';
  let invalid = false;
  child.stderr.on('data', chunk => { errorText = (errorText + chunk.toString()).slice(0, 4000); });
  const completion = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => resolve(code));
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  for await (const line of lines) {
    if (table !== null) {
      if (line === '\\.') table = null;
      else counts[table] += 1;
      continue;
    }
    const match = /^COPY public\."([A-Za-z_][A-Za-z0-9_]*)" \(.*\) FROM stdin;$/.exec(line)
      ?? /^COPY public\.([a-z_][a-z0-9_]*) \(.*\) FROM stdin;$/.exec(line);
    if (match) {
      table = match[1];
      if (Object.hasOwn(counts, table)) invalid = true;
      counts[table] = 0;
    } else if (/^(COPY |INSERT INTO )/.test(line)) invalid = true;
  }
  const code = await completion;
  if (code !== 0 || table !== null || invalid || Object.keys(counts).length === 0) {
    throw new Error(`SAFETY_BLOCK: dump 行数证据不可验证（pg_restore=${code}）${errorText ? ': ' + errorText.trim() : ''}`);
  }
  return counts;
}

export function databaseRowCounts(url, database) {
  const sql = `SELECT COALESCE(json_object_agg(t.table_name,
    ((xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM public.%I', t.table_name), false, true, '')))[1]::text)::bigint), '{}'::json)
    FROM information_schema.tables t WHERE t.table_schema='public' AND t.table_type='BASE TABLE'`;
  return JSON.parse(psqlQuery(url, database, sql)[0]);
}

export function compareRowCounts(expected, actual) {
  const tables = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort();
  const report = tables.map(table => ({ table, expected: expected[table], restored: actual[table],
    match: Object.hasOwn(expected, table) && Object.hasOwn(actual, table) && expected[table] === actual[table] }));
  return { report, allMatch: report.length > 0 && report.every(row => row.match) };
}

export function assertDifferentDatabases(sourceUrl, sourceName, restoredUrl, restoredName) {
  const a = new URL(sourceUrl), b = new URL(restoredUrl);
  const host = value => ['localhost', '127.0.0.1', '[::1]'].includes(value) ? 'loopback' : value;
  if (sourceName === restoredName && host(a.hostname) === host(b.hostname) && (a.port || '5432') === (b.port || '5432')) {
    throw new Error('SAFETY_BLOCK: 禁止把恢复数据库与自身比较或用恢复目标作为隐私权威源');
  }
}
