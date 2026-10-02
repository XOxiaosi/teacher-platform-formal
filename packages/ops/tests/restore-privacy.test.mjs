import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertSafeBaseUrl } from '../lib/db-safety.mjs';
import { loadDatabaseUrl, psqlMaintenance, psqlQuery, quoteIdentifier, quoteLiteral, run, runMigrateDeploy, withDatabase } from '../lib/pg-utils.mjs';
import { dumpOneDatabase } from '../scripts/db-backup.mjs';
import { loadPrivacyAuthority, replayPrivacyAuthority } from '../lib/restore-privacy.mjs';
import { compareRowCounts, readDumpRowCounts } from '../lib/restore-verification.mjs';

const { url } = assertSafeBaseUrl(loadDatabaseUrl());
const maintenance = withDatabase(url, 'postgres');
const suffix = randomBytes(5).toString('hex');
const database = `teacher_db_privacy_${suffix}`;
const teacher = `restore_teacher_${suffix}`;
const source = withDatabase(url, database);
const created = [];
let root, dumpFile, entry;
const sql = text => psqlQuery(source, database, text);
const restoreScript = fileURLToPath(new URL('../scripts/db-restore.mjs', import.meta.url));
const env = () => ({ ...process.env, BACKUP_ROOT: root, RESTORE_PRIVACY_AUTHORITY_URL: source.toString(), RESTORE_PRIVACY_REGISTRY_URL: url.toString() });
function restore(target, override = {}) {
  return run(process.execPath, [restoreScript, '--database', database, '--from', dumpFile, '--target', target], { env: { ...env(), ...override } });
}
function unlock(target) {
  psqlMaintenance(maintenance, `ALTER DATABASE ${quoteIdentifier(target)} ALLOW_CONNECTIONS true`);
}
function account(insert = true) {
  psqlQuery(url, 'teacher_platform', insert
    ? `INSERT INTO "TeacherRegistry" (id,email,"passwordHash","displayName",status,"databaseName","updatedAtTs") VALUES
      (${quoteLiteral(teacher)},${quoteLiteral(teacher + '@synthetic.invalid')},'synthetic-unusable','Synthetic','active',${quoteLiteral(database)},now())`
    : `DELETE FROM "TeacherRegistry" WHERE id=${quoteLiteral(teacher)}`);
}

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'ops-privacy-restore-'));
  await mkdir(join(root, 'daily'));
  psqlMaintenance(maintenance, `CREATE DATABASE ${quoteIdentifier(database)}`); created.push(database);
  runMigrateDeploy(source); account();
  sql(`INSERT INTO "Student" (id,"teacherId",name,grade,"createdAtTs","updatedAtTs") VALUES
    ('student',${quoteLiteral(teacher)},'Synthetic','G1',now(),now());
    INSERT INTO "CaptureEvent" (id,"teacherId","clientRequestId","sourceType","rawText","occurredAtTs","createdAtTs") VALUES
    ('event',${quoteLiteral(teacher)},'capture-request','text','synthetic private original',now(),now());
    INSERT INTO "CaptureTask" (id,"teacherId","eventId","createdAtTs","updatedAtTs") VALUES ('capture-task',${quoteLiteral(teacher)},'event',now(),now());
    INSERT INTO "CaptureCandidate" (id,"teacherId","eventId","taskId",payload,"originalPayload","createdAtTs","updatedAtTs") VALUES
    ('candidate',${quoteLiteral(teacher)},'event','capture-task','{"text":"synthetic private original"}','{"text":"synthetic private original"}',now(),now());
    INSERT INTO "StudentSourceRecord" (id,"teacherId","studentId","sourceType","sourceEntityType","sourceEntityId","occurredAtTs","rawText","updatedAtTs") VALUES
    ('source',${quoteLiteral(teacher)},'student','manual','CaptureEvent','event',now(),'synthetic private source',now());
    INSERT INTO "StudentRecord" (id,"teacherId","studentId","sourceRecordId",category,"occurredAtTs",summary,"reviewStatus","updatedAtTs") VALUES
    ('record',${quoteLiteral(teacher)},'student','source','general_note',now(),'synthetic private summary','confirmed',now()),
    ('superseded',${quoteLiteral(teacher)},'student',NULL,'general_note',now(),'old corrected fact','confirmed',now());
    INSERT INTO "Conversation" (id,"teacherId",summary,"updatedAtTs") VALUES ('conversation',${quoteLiteral(teacher)},'synthetic private summary',now());
    INSERT INTO "ConversationTurn" (id,"conversationId","teacherId",role,content,"toolResults") VALUES
    ('turn','conversation',${quoteLiteral(teacher)},'user','synthetic private turn','{"secret":"synthetic"}');`);
  sql(`UPDATE "CaptureEvent" SET "mediaAssetIds"=ARRAY['synthetic-asset'];
    UPDATE "ConversationTurn" SET "mediaAssetIds"=ARRAY['synthetic-asset'];
    INSERT INTO "CaptureEvent" (id,"teacherId","clientRequestId","sourceType","rawText","occurredAtTs","createdAtTs") VALUES
      ('active-media',${quoteLiteral(teacher)},'active-media-request','image',NULL,now(),now());`);
  dumpFile = `${database}_20261002-000000.dump`;
  entry = await dumpOneDatabase(source, database, 'restore-test', join(root, 'daily', dumpFile));
  assert.equal(entry.status, 'ok', entry.error);
  await writeFile(join(root, 'daily', 'MANIFEST-20261002T000000.json'), JSON.stringify({ databases: [{ ...entry, file: dumpFile }] }));
  // An actual post-backup deletion receipt, even still pending, hides raw data.
  sql(`INSERT INTO "CaptureDeletionReceipt" (id,"teacherId","eventId","clientRequestId",status,"createdAtTs","updatedAtTs") VALUES
    ('deletion',${quoteLiteral(teacher)},'event','delete-request','pending',now(),now());
    UPDATE "StudentSourceRecord" SET "rawText"=NULL,"captureStatus"='deleted' WHERE id='source';
    UPDATE "StudentRecord" SET "reviewStatus"='superseded',"updatedAtTs"=now() WHERE id='superseded';
    UPDATE "ConversationTurn" SET "invalidatedAtTs"=now(),"redactedAtTs"=now(),content='[removed]',"toolResults"=NULL WHERE id='turn';
    INSERT INTO "Student" (id,"teacherId",name,grade,"createdAtTs","updatedAtTs") VALUES
    ('after-backup',${quoteLiteral(teacher)},'New synthetic','G1',now(),now());`);
});

after(async () => {
  for (const name of created.reverse()) {
    psqlMaintenance(maintenance, `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=${quoteLiteral(name)} AND pid<>pg_backend_pid()`);
    psqlMaintenance(maintenance, `DROP DATABASE IF EXISTS ${quoteIdentifier(name)}`);
  }
  account(false);
  if (root) await rm(root, { recursive: true, force: true });
});

test('备份行数来自归档本身；源库备份后新增不影响独立验证', async () => {
  assert.equal(entry.verification.rows.Student, 1);
  assert.equal(sql('SELECT count(*) FROM "Student"')[0], '2');
  assert.deepEqual(await readDumpRowCounts(join(root, 'daily', dumpFile)), entry.verification.rows);
  assert.equal(compareRowCounts({ Student: 1 }, { Student: 2 }).allMatch, false);
  assert.equal(compareRowCounts({ Student: 1 }, { Student: 1, Extra: 0 }).allMatch, false);
});

test('缺少权威源、恢复库冒充权威源均拒绝，且不创建目标', () => {
  const target = `${database}_restore_missing`;
  const result = restore(target, { RESTORE_PRIVACY_AUTHORITY_URL: '' });
  assert.notEqual(result.status, 0); assert.match(result.stderr, /RESTORE_PRIVACY_AUTHORITY_URL/);
  assert.equal(psqlMaintenance(maintenance, `SELECT count(*) FROM pg_database WHERE datname=${quoteLiteral(target)}`)[0], '0');
  assert.throws(() => loadPrivacyAuthority({ database, restoredUrl: source, target: database, environment: env() }), /自身/);
});

test('备份→删除→恢复：原文/候选/来源/替代记录/轮次被清除，目标禁止接入', () => {
  const target = `${database}_restore_redacted`; created.push(target);
  const result = restore(target);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));
  assert.equal(report.rowMatch, true); assert.equal(report.privacyReplayed, true);
  assert.equal(report.readyForCutover, false); assert.equal(report.connectionsAllowed, false);
  assert.equal(psqlMaintenance(maintenance, `SELECT datallowconn FROM pg_database WHERE datname=${quoteLiteral(target)}`)[0], 'f');
  // Test inspection only. CLI never enables the restored database for callers.
  unlock(target);
  const q = text => psqlQuery(url, target, text);
  assert.equal(q('SELECT "rawText" IS NULL AND "redactedAtTs" IS NOT NULL FROM "CaptureEvent" WHERE id=\'event\'')[0], 't');
  assert.equal(q('SELECT "redactedAtTs" IS NULL FROM "CaptureEvent" WHERE id=\'active-media\'')[0], 't', '合法媒体事件没有文字不等于已删除');
  assert.equal(q('SELECT payload IS NULL AND "originalPayload" IS NULL AND "redactedAtTs" IS NOT NULL FROM "CaptureCandidate"')[0], 't');
  assert.equal(q('SELECT "rawText" IS NULL AND "captureStatus"=\'deleted\' FROM "StudentSourceRecord"')[0], 't');
  assert.deepEqual(q('SELECT "reviewStatus" FROM "StudentRecord" ORDER BY id'), ['rejected', 'superseded']);
  assert.equal(q('SELECT bool_and("redactedAtTs" IS NOT NULL) FROM "StudentRecord"')[0], 't', '来源删除与更正记录均需墓碑');
  assert.equal(q('SELECT "toolResults" IS NULL AND "redactedAtTs" IS NOT NULL AND "invalidatedAtTs" IS NOT NULL FROM "ConversationTurn"')[0], 't');
  assert.equal(q('SELECT cardinality("mediaAssetIds") FROM "CaptureEvent" WHERE id=\'event\'')[0], '0');
  assert.equal(q('SELECT cardinality("mediaAssetIds") FROM "ConversationTurn"')[0], '0');
  assert.equal(q('SELECT summary IS NULL FROM "Conversation"')[0], 't');
  assert.equal(q('SELECT count(*) FROM "Student"')[0], '1');
  assert.equal(sql('SELECT count(*) FROM "Student"')[0], '2', '权威源不被恢复修改');
});

test('记录权威缺失/拒绝/更正/来源删除均写稳定墓碑，真实权威删除时间优先', async () => {
  const fallbackIds = ['marker-missing', 'marker-rejected', 'marker-superseded', 'marker-corrected', 'marker-source'];
  const ids = [...fallbackIds, 'marker-authority', 'marker-receipt'];
  const idList = ids.map(quoteLiteral).join(',');
  const fallbackList = fallbackIds.map(quoteLiteral).join(',');
  const deletionTime = '2026-10-02T01:02:03.456Z';
  const file = `${database}_20261002-000006.dump`;
  const target = `${database}_restore_recordmarkers`; created.push(target);
  sql(`INSERT INTO "StudentSourceRecord" (id,"teacherId","studentId","sourceType","occurredAtTs","rawText","updatedAtTs")
    VALUES ('marker-source',${quoteLiteral(teacher)},'student','manual',now(),'synthetic source',now());
    INSERT INTO "StudentRecord" (id,"teacherId","studentId","sourceRecordId",category,"occurredAtTs",summary,"reviewStatus","updatedAtTs")
    SELECT id,${quoteLiteral(teacher)},'student',CASE WHEN id='marker-source' THEN 'marker-source' ELSE NULL END,
      'general_note',now(),'synthetic fact','confirmed',now() FROM unnest(ARRAY[${idList}]) id;`);
  try {
    const backup = await dumpOneDatabase(source, database, 'record-markers', join(root, 'daily', file));
    assert.equal(backup.status, 'ok', backup.error);
    await writeFile(join(root, 'daily', 'MANIFEST-20261002T000006.json'), JSON.stringify({ databases: [{ ...backup, file }] }));
    sql(`DELETE FROM "StudentRecord" WHERE id='marker-missing';
      UPDATE "StudentRecord" SET "reviewStatus"='rejected' WHERE id='marker-rejected';
      UPDATE "StudentRecord" SET "reviewStatus"='superseded' WHERE id='marker-superseded';
      UPDATE "StudentRecord" SET summary='corrected fact',"updatedAtTs"="updatedAtTs"+interval '1 second' WHERE id='marker-corrected';
      UPDATE "StudentSourceRecord" SET "rawText"=NULL,"captureStatus"='deleted' WHERE id='marker-source';
      UPDATE "StudentRecord" SET "redactedAtTs"=${quoteLiteral(deletionTime)}::timestamptz WHERE id='marker-authority';
      INSERT INTO "StudentRecordDeletionReceipt" (id,"teacherId","studentId","recordId","idempotencyKey","expectedUpdatedAtTs","redactedAtTs")
      SELECT 'marker-receipt',${quoteLiteral(teacher)},'student',id,'marker-request',"updatedAtTs",${quoteLiteral(deletionTime)}::timestamptz
      FROM "StudentRecord" WHERE id='marker-receipt';`);
    const startedAt = sql('SELECT clock_timestamp()::text')[0];
    const result = run(process.execPath, [restoreScript, '--database', database, '--from', file, '--target', target], { env: env() });
    assert.equal(result.status, 0, result.stderr);
    unlock(target);
    const q = text => psqlQuery(url, target, text);
    assert.equal(q(`SELECT count(*) FROM "StudentRecord" WHERE id IN (${idList}) AND "redactedAtTs" IS NOT NULL
      AND summary=U&'[\\5DF2\\79FB\\9664]' AND "structuredData" IS NULL AND "reviewStatus" IN ('rejected','superseded')`)[0], String(ids.length));
    assert.equal(q(`SELECT count(DISTINCT "redactedAtTs") FROM "StudentRecord" WHERE id IN (${fallbackList})`)[0], '1');
    assert.equal(q(`SELECT bool_and("redactedAtTs">=${quoteLiteral(startedAt)}::timestamptz AND "redactedAtTs"<="updatedAtTs")
      FROM "StudentRecord" WHERE id IN (${fallbackList})`)[0], 't');
    assert.equal(q(`SELECT bool_and("redactedAtTs"=${quoteLiteral(deletionTime)}::timestamptz)
      FROM "StudentRecord" WHERE id IN ('marker-authority','marker-receipt')`)[0], 't');
    const markers = () => q(`SELECT id||':'||"redactedAtTs"::text FROM "StudentRecord" WHERE id IN (${idList}) ORDER BY id`);
    const firstMarkers = markers();
    const authority = loadPrivacyAuthority({ database, restoredUrl: withDatabase(url, target), target, environment: env() });
    replayPrivacyAuthority(withDatabase(url, target), target, authority);
    assert.deepEqual(markers(), firstMarkers, '重复重放保留已有墓碑，不更新为下一次恢复时间');
  } finally {
    sql(`DELETE FROM "StudentRecordDeletionReceipt" WHERE id='marker-receipt';
      DELETE FROM "StudentRecord" WHERE id IN (${idList});
      DELETE FROM "StudentSourceRecord" WHERE id='marker-source';`);
  }
});

test('已注销账号没有充分证据：失败不给成功且目标继续禁止连接', () => {
  const target = `${database}_restore_deactivated`; created.push(target);
  account(false);
  try {
    const result = restore(target);
    assert.notEqual(result.status, 0); assert.match(result.stderr, /SAFETY_BLOCK.*账号/);
    assert.doesNotMatch(result.stdout, /"rowMatch":true|"privacyReplayed":true/);
    assert.equal(psqlMaintenance(maintenance, `SELECT datallowconn FROM pg_database WHERE datname=${quoteLiteral(target)}`)[0], 'f');
  } finally { account(); }
});

test('损坏归档不报告成功，且恢复前拒绝', async () => {
  const target = `${database}_restore_corrupt`;
  const path = join(root, 'daily', dumpFile), original = await readFile(path);
  try {
    await writeFile(path, 'corrupt synthetic dump');
    const result = restore(target);
    assert.notEqual(result.status, 0); assert.match(result.stderr, /sha256/);
    assert.doesNotMatch(result.stdout, /"rowMatch":true/);
  } finally { await writeFile(path, original); }
});

test('千条以上权威状态经 stdin 重放，不受 Windows argv 长度限制', () => {
  sql(`INSERT INTO "CaptureEvent" (id,"teacherId","clientRequestId","sourceType","rawText","occurredAtTs","createdAtTs")
    SELECT 'bulk-'||i,${quoteLiteral(teacher)},'bulk-request-'||i,'text','synthetic',now(),now() FROM generate_series(1,1200) i;`);
  const target = `${database}_restore_bulk`; created.push(target);
  try {
    const authority = loadPrivacyAuthority({ database, restoredUrl: withDatabase(url, target), target, environment: env() });
    assert.ok(Buffer.byteLength(JSON.stringify(authority)) > 100000);
    const result = restore(target);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /"privacyReplayed":true/);
  } finally { sql('DELETE FROM "CaptureEvent" WHERE id LIKE \'bulk-%\''); }
});

test('未知派生模块有受影响教师正文时拒绝，事务不留下部分脱敏', () => {
  const target = `${database}_restore_redacted`;
  psqlQuery(url, target, `CREATE TABLE "FutureDerivedContent" (id text, "teacherId" text, body text);
    INSERT INTO "FutureDerivedContent" VALUES ('synthetic',${quoteLiteral(teacher)},'synthetic private material');
    UPDATE "CaptureEvent" SET "rawText"='rollback-sentinel' WHERE id='event';`);
  const authority = loadPrivacyAuthority({ database, restoredUrl: withDatabase(url, target), target, environment: env() });
  try {
    assert.throws(() => replayPrivacyAuthority(withDatabase(url, target), target, authority), /SAFETY_BLOCK.*派生内容/);
    assert.equal(psqlQuery(url, target, 'SELECT "rawText" FROM "CaptureEvent" WHERE id=\'event\'')[0], 'rollback-sentinel');
  } finally { psqlQuery(url, target, 'DROP TABLE "FutureDerivedContent"'); }
});

test('共享库可恢复仍有效的独立教师账户及共享反馈表，账号归属不误判', async () => {
  const id = `support_${suffix}`;
  const target = `teacher_platform_restore_${suffix}`; created.push(target);
  const sharedFile = 'teacher_platform_20261002-000001.dump';
  psqlQuery(url, 'teacher_platform', `INSERT INTO "UserRequirement" (id,"teacherId","verbatimQuote","occurredAtTs",category,"updatedAtTs")
    VALUES (${quoteLiteral(id)},${quoteLiteral(teacher)},'synthetic support',now(),'general',now());
    INSERT INTO "AiBudgetReservation" (id,"teacherId","dayKey",model,"settingsVersion","maxInputTokens","maxOutputTokens",
      "inputMicroCnyPerMillion","outputMicroCnyPerMillion","reservedTokens","reservedCostMicroCny","heldTokens","heldCostMicroCny")
    VALUES (${quoteLiteral(id)},${quoteLiteral(teacher)},'2026-10-02','synthetic',1,10,10,1,1,20,1,20,1);`);
  try {
    const shared = await dumpOneDatabase(url, 'teacher_platform', 'shared-test', join(root, 'daily', sharedFile));
    assert.equal(shared.status, 'ok', shared.error);
    await writeFile(join(root, 'daily', 'MANIFEST-20261002T000001.json'), JSON.stringify({ databases: [{ ...shared, file: sharedFile }] }));
    const result = run(process.execPath, [restoreScript, '--database', 'teacher_platform', '--from', sharedFile, '--target', target], {
      env: { ...env(), RESTORE_PRIVACY_AUTHORITY_URL: url.toString() },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /"privacyReplayed":true/);
  } finally { psqlQuery(url, 'teacher_platform', `DELETE FROM "UserRequirement" WHERE id=${quoteLiteral(id)};
    DELETE FROM "AiBudgetReservation" WHERE id=${quoteLiteral(id)}`); }
});

test('pg_restore COPY 失败整批回滚，返回失败并保持隔离', async () => {
  // A historical check function changed after its original row was accepted.
  // This produces a valid archive whose COPY must fail during actual restore.
  sql(`CREATE FUNCTION restore_check(integer) RETURNS boolean LANGUAGE sql IMMUTABLE AS 'SELECT $1 > 0';
    CREATE TABLE "RestoreCheckFailure" (id integer CHECK (restore_check(id)));
    INSERT INTO "RestoreCheckFailure" VALUES (1);
    CREATE OR REPLACE FUNCTION restore_check(integer) RETURNS boolean LANGUAGE sql IMMUTABLE AS 'SELECT false';`);
  const failureFile = `${database}_20261002-000002.dump`;
  const target = `${database}_restore_copyfailure`; created.push(target);
  try {
    const broken = await dumpOneDatabase(source, database, 'copy-failure', join(root, 'daily', failureFile));
    assert.equal(broken.status, 'ok', broken.error);
    await writeFile(join(root, 'daily', 'MANIFEST-20261002T000002.json'), JSON.stringify({ databases: [{ ...broken, file: failureFile }] }));
    const result = run(process.execPath, [restoreScript, '--database', database, '--from', failureFile, '--target', target], { env: env() });
    assert.notEqual(result.status, 0); assert.match(result.stderr, /pg_restore failed/);
    assert.doesNotMatch(result.stdout, /"rowMatch":true|"privacyReplayed":true/);
    assert.equal(psqlMaintenance(maintenance, `SELECT datallowconn FROM pg_database WHERE datname=${quoteLiteral(target)}`)[0], 'f');
    unlock(target);
    assert.equal(psqlQuery(url, target, `SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name='CaptureEvent'`)[0], '0');
  } finally { sql('DROP TABLE "RestoreCheckFailure"; DROP FUNCTION restore_check(integer);'); }
});

test('A 的外教师媒体引用只清 A，B 的素材、正文、原路径与引用保持完整', async () => {
  const teacherB = `teacher_b_${suffix}`;
  psqlQuery(url, 'teacher_platform', `INSERT INTO "TeacherRegistry" (id,email,"passwordHash","displayName",status,"databaseName","updatedAtTs") VALUES
    (${quoteLiteral(teacherB)},${quoteLiteral(teacherB + '@synthetic.invalid')},'unusable','Synthetic B','active',${quoteLiteral(database)},now())`);
  const target = `${database}_restore_foreign`; created.push(target);
  try {
    sql(`INSERT INTO "MediaAsset" (id,"teacherId","mediaType",sha256,"mimeType","sizeBytes","originalPath","chunkPaths","ocrText") VALUES
      ('owned-by-b',${quoteLiteral(teacherB)},'image','synthetic-b','image/png',12,'media/b/original',ARRAY['media/b/chunk'],'B OCR retained'),
      ('duplicate-by-b',${quoteLiteral(teacherB)},'image','synthetic-b2','image/png',10,'media/b/duplicate',ARRAY['media/b/duplicate-chunk'],NULL);
      UPDATE "MediaAsset" SET "duplicateOf"='synthetic-asset' WHERE id='duplicate-by-b';
      INSERT INTO "CaptureEvent" (id,"teacherId","clientRequestId","sourceType","rawText","mediaAssetIds","occurredAtTs","createdAtTs") VALUES
      ('event-b',${quoteLiteral(teacherB)},'request-b','image','B text retained',ARRAY['owned-by-b'],now(),now());
      UPDATE "CaptureEvent" SET "mediaAssetIds"=ARRAY['owned-by-b'] WHERE id='active-media';`);
    const file = `${database}_20261002-000004.dump`;
    const backup = await dumpOneDatabase(source, database, 'foreign-ref', join(root, 'daily', file));
    assert.equal(backup.status, 'ok', backup.error);
    await writeFile(join(root, 'daily', 'MANIFEST-20261002T000004.json'), JSON.stringify({ databases: [{ ...backup, file }] }));
    const result = run(process.execPath, [restoreScript, '--database', database, '--from', file, '--target', target], { env: env() });
    assert.equal(result.status, 0, result.stderr);
    unlock(target);
    const q = text => psqlQuery(url, target, text);
    assert.equal(q(`SELECT cardinality("mediaAssetIds")=0 AND "redactedAtTs" IS NOT NULL FROM "CaptureEvent" WHERE id='active-media'`)[0], 't');
    assert.equal(q(`SELECT "orphanStatus"='active' AND "originalPath"='media/b/original' AND "chunkPaths"=ARRAY['media/b/chunk'] AND "ocrText"='B OCR retained'
      FROM "MediaAsset" WHERE id='owned-by-b'`)[0], 't');
    assert.equal(q(`SELECT "orphanStatus"='active' AND "originalPath"='media/b/duplicate' FROM "MediaAsset" WHERE id='duplicate-by-b'`)[0], 't');
    assert.equal(q(`SELECT "rawText"='B text retained' AND "mediaAssetIds"=ARRAY['owned-by-b'] AND "redactedAtTs" IS NULL FROM "CaptureEvent" WHERE id='event-b'`)[0], 't');
  } finally {
    sql(`DELETE FROM "CaptureEvent" WHERE "teacherId"=${quoteLiteral(teacherB)};
      DELETE FROM "MediaAsset" WHERE "teacherId"=${quoteLiteral(teacherB)};
      UPDATE "CaptureEvent" SET "mediaAssetIds"=ARRAY[]::text[] WHERE id='active-media';`);
    psqlQuery(url, 'teacher_platform', `DELETE FROM "TeacherRegistry" WHERE id=${quoteLiteral(teacherB)}`);
  }
});

test('媒体删除墓碑/权威源缺失/重复副本恢复后均不可复活，清原件路径及引用', async () => {
  sql(`INSERT INTO "MediaAsset" (id,"teacherId","mediaType",sha256,"mimeType","sizeBytes","originalPath","chunkPaths","transcriptionText","ocrText","ocrLayoutBlocks","duplicateOf") VALUES
    ('media-deleted',${quoteLiteral(teacher)},'image','synthetic1','image/png',12,'media/deleted/original',ARRAY['media/deleted/chunk-1'],'private transcript','private ocr','{"text":"private"}',NULL),
    ('media-missing',${quoteLiteral(teacher)},'audio','synthetic2','audio/mpeg',15,'media/missing/original',ARRAY['media/missing/chunk-1'],NULL,NULL,NULL,NULL),
    ('media-duplicate',${quoteLiteral(teacher)},'image','synthetic1','image/png',12,'media/duplicate/original',ARRAY['media/duplicate/chunk-1'],NULL,NULL,NULL,'media-deleted'),
    ('media-active',${quoteLiteral(teacher)},'image','synthetic3','image/png',14,'media/active/original',ARRAY['media/active/chunk-1'],NULL,NULL,NULL,NULL);
    UPDATE "CaptureEvent" SET "mediaAssetIds"=ARRAY['media-deleted','media-missing'],"rawText"='private OCR' WHERE id='active-media';
    INSERT INTO "StudentSourceRecord" (id,"teacherId","studentId","sourceType","sourceEntityType","sourceEntityId","occurredAtTs","rawText","updatedAtTs") VALUES
    ('media-source',${quoteLiteral(teacher)},'student','image','MediaAsset','media-deleted',now(),'private source',now());
    INSERT INTO "StudentRecord" (id,"teacherId","studentId","sourceRecordId",category,"occurredAtTs",summary,"reviewStatus","updatedAtTs") VALUES
    ('media-record',${quoteLiteral(teacher)},'student','media-source','general_note',now(),'private summary','confirmed',now());
    INSERT INTO "ConversationTurn" (id,"conversationId","teacherId",role,content,"toolResults","mediaAssetIds","audioFileRef") VALUES
    ('media-turn','conversation',${quoteLiteral(teacher)},'user','private material','{"secret":"private"}',ARRAY['media-deleted'],NULL),
    ('audio-turn','conversation',${quoteLiteral(teacher)},'user','private audio',NULL,ARRAY[]::text[],'media/missing/chunk-1');`);
  const mediaFile = `${database}_20261002-000003.dump`;
  const target = `${database}_restore_media`; created.push(target);
  const mediaEntry = await dumpOneDatabase(source, database, 'media-deletion', join(root, 'daily', mediaFile));
  assert.equal(mediaEntry.status, 'ok', mediaEntry.error);
  await writeFile(join(root, 'daily', 'MANIFEST-20261002T000003.json'), JSON.stringify({ databases: [{ ...mediaEntry, file: mediaFile }] }));
  sql(`UPDATE "MediaAsset" SET "orphanStatus"='redacted',"originalPath"='',"chunkPaths"=ARRAY[]::text[] WHERE id='media-deleted';
    DELETE FROM "MediaAsset" WHERE id='media-missing';`);
  const result = run(process.execPath, [restoreScript, '--database', database, '--from', mediaFile, '--target', target], { env: env() });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));
  assert.equal(report.mediaRedacted, 3); assert.equal(report.readyForCutover, false);
  assert.equal(psqlMaintenance(maintenance, `SELECT datallowconn FROM pg_database WHERE datname=${quoteLiteral(target)}`)[0], 'f');
  unlock(target);
  const q = text => psqlQuery(url, target, text);
  assert.equal(q(`SELECT count(*) FROM "MediaAsset" WHERE id<>'media-active' AND "orphanStatus"='redacted'
    AND "originalPath"='' AND cardinality("chunkPaths")=0 AND "transcriptionText" IS NULL AND "ocrText" IS NULL
    AND "ocrLayoutBlocks" IS NULL AND "duplicateOf" IS NULL
    AND "originalRetentionStatus"='deleting' AND "originalDeletedAtTs" IS NULL`)[0], '3');
  assert.equal(q(`SELECT "originalPath" FROM "MediaAsset" WHERE id='media-active'`)[0], 'media/active/original');
  assert.equal(q(`SELECT cardinality("mediaAssetIds")=0 AND "rawText" IS NULL AND "redactedAtTs" IS NOT NULL FROM "CaptureEvent" WHERE id='active-media'`)[0], 't');
  assert.equal(q(`SELECT count(*) FROM "ConversationTurn" WHERE id IN ('media-turn','audio-turn') AND cardinality("mediaAssetIds")=0
    AND "audioFileRef" IS NULL AND "toolResults" IS NULL AND "redactedAtTs" IS NOT NULL`)[0], '2');
  assert.equal(q(`SELECT "sourceEntityId" IS NULL AND "rawText" IS NULL AND "captureStatus"='deleted' FROM "StudentSourceRecord" WHERE id='media-source'`)[0], 't');
  assert.equal(q(`SELECT "reviewStatus" FROM "StudentRecord" WHERE id='media-record'`)[0], 'rejected');
  const authority = loadPrivacyAuthority({ database, restoredUrl: withDatabase(url, target), target, environment: env() });
  q(`UPDATE "MediaAsset" SET "transcriptionText"='unproven derived text' WHERE id='media-active'`);
  assert.throws(() => replayPrivacyAuthority(withDatabase(url, target), target, authority), /SAFETY_BLOCK.*媒体派生内容/);
});

test('仅原件到期：备份恢复移除文件入口，确认事实、识别结果与会话继续保留', async () => {
  // A fresh tenant DB isolates original-only retention from the earlier full
  // deletion/corruption scenarios, whose ambiguous chains must remain blocked.
  const database = `teacher_db_original_${suffix}`;
  const source = withDatabase(url, database);
  const sql = text => psqlQuery(source, database, text);
  const env = () => ({ ...process.env, BACKUP_ROOT: root, RESTORE_PRIVACY_AUTHORITY_URL: source.toString(), RESTORE_PRIVACY_REGISTRY_URL: url.toString() });
  psqlMaintenance(maintenance, `CREATE DATABASE ${quoteIdentifier(database)}`); created.push(database);
  runMigrateDeploy(source);
  const owner = `original_only_${suffix}`;
  const quoteOwner = quoteLiteral(owner);
  psqlQuery(url, 'teacher_platform', `INSERT INTO "TeacherRegistry" (id,email,"passwordHash","displayName",status,"databaseName","updatedAtTs")
    VALUES (${quoteOwner},${quoteLiteral(owner + '@synthetic.invalid')},'unusable','Synthetic original-only','active',${quoteLiteral(database)},now())`);
  try {
    sql(`INSERT INTO "Student" (id,"teacherId",name,grade,"createdAtTs","updatedAtTs") VALUES ('original-student',${quoteOwner},'Synthetic','G1',now(),now());
      INSERT INTO "MediaAsset" (id,"teacherId","mediaType",sha256,"mimeType","sizeBytes","originalPath","chunkPaths","ocrText","duplicateOf") VALUES
      ('original-only',${quoteOwner},'image','original-hash','image/png',10,'media/original-only/original',ARRAY['media/original-only/chunk'],'confirmed OCR',NULL),
      ('original-copy',${quoteOwner},'image','original-hash','image/png',10,'media/original-copy/original',ARRAY[]::text[],'copy OCR','original-only'),
      ('original-kept',${quoteOwner},'image','kept-hash','image/png',12,'media/original-kept/original',ARRAY[]::text[],'keep OCR',NULL);
      INSERT INTO "CaptureEvent" (id,"teacherId","clientRequestId","sourceType","rawText","mediaAssetIds","occurredAtTs","createdAtTs") VALUES
      ('original-event',${quoteOwner},'original-request','image','confirmed OCR',ARRAY['original-only'],now(),now());
      INSERT INTO "StudentSourceRecord" (id,"teacherId","studentId","sourceType","sourceEntityType","sourceEntityId","occurredAtTs","rawText","updatedAtTs") VALUES
      ('original-source',${quoteOwner},'original-student','image','MediaAsset','original-only',now(),'confirmed source',now());
      INSERT INTO "StudentRecord" (id,"teacherId","studentId","sourceRecordId",category,"occurredAtTs",summary,"reviewStatus","updatedAtTs") VALUES
      ('original-record',${quoteOwner},'original-student','original-source','assessment',now(),'confirmed teaching fact','confirmed',now());
      INSERT INTO "AssessmentDetail" (id,"teacherId","studentRecordId",score,"updatedAtTs") VALUES ('original-assessment',${quoteOwner},'original-record',86,now());
      INSERT INTO "Conversation" (id,"teacherId",summary,"updatedAtTs") VALUES ('original-conversation',${quoteOwner},'retained summary',now());
      INSERT INTO "ConversationTurn" (id,"conversationId","teacherId",role,content,"mediaAssetIds","audioFileRef") VALUES
      ('original-turn','original-conversation',${quoteOwner},'user','retained discussion',ARRAY['original-only'],'media/original-only/chunk');`);
    const file = `${database}_20261002-000004.dump`;
    const originalEntry = await dumpOneDatabase(source, database, 'original-only', join(root, 'daily', file));
    assert.equal(originalEntry.status, 'ok', originalEntry.error);
    await writeFile(join(root, 'daily', 'MANIFEST-20261002T000004.json'), JSON.stringify({ databases: [{ ...originalEntry, file }] }));
    for (const state of ['deleting', 'deleted']) {
      sql(`UPDATE "MediaAsset" SET "originalRetentionStatus"=${quoteLiteral(state)},"originalDeletedAtTs"=now(),
        "originalPath"='',"chunkPaths"=ARRAY[]::text[] WHERE id='original-only'`);
      const target = `${database}_restore_original${state}`; created.push(target);
      const result = run(process.execPath, [restoreScript, '--database', database, '--from', file, '--target', target], { env: env() });
      assert.equal(result.status, 0, result.stderr);
      const report = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));
      assert.equal(report.originalsHidden, 2); assert.equal(report.readyForCutover, false);
      unlock(target);
      const q = text => psqlQuery(url, target, text);
      assert.equal(q(`SELECT count(*) FROM "MediaAsset" WHERE id IN ('original-only','original-copy') AND "orphanStatus"='active'
        AND "originalRetentionStatus"='deleting' AND "originalDeletedAtTs" IS NULL AND "originalPath"='' AND cardinality("chunkPaths")=0 AND "ocrText" IS NOT NULL`)[0], '2');
      assert.equal(q(`SELECT "originalPath"='media/original-kept/original' AND "ocrText"='keep OCR' FROM "MediaAsset" WHERE id='original-kept'`)[0], 't');
      assert.equal(q(`SELECT "rawText"='confirmed OCR' AND "redactedAtTs" IS NULL AND "mediaAssetIds"=ARRAY['original-only'] FROM "CaptureEvent" WHERE id='original-event'`)[0], 't');
      assert.equal(q(`SELECT "rawText"='confirmed source' AND "captureStatus"='captured' AND "sourceEntityId"='original-only' FROM "StudentSourceRecord" WHERE id='original-source'`)[0], 't');
      assert.equal(q(`SELECT summary='confirmed teaching fact' AND "reviewStatus"='confirmed' AND "redactedAtTs" IS NULL FROM "StudentRecord" WHERE id='original-record'`)[0], 't');
      assert.equal(q(`SELECT score FROM "AssessmentDetail" WHERE id='original-assessment'`)[0], '86');
      assert.equal(q(`SELECT summary FROM "Conversation" WHERE id='original-conversation'`)[0], 'retained summary');
      assert.equal(q(`SELECT content='retained discussion' AND "invalidatedAtTs" IS NULL AND "redactedAtTs" IS NULL AND "audioFileRef" IS NULL
        AND "mediaAssetIds"=ARRAY['original-only'] FROM "ConversationTurn" WHERE id='original-turn'`)[0], 't');
    }
  } finally {
    sql(`DELETE FROM "AssessmentDetail" WHERE "teacherId"=${quoteOwner}; DELETE FROM "StudentRecord" WHERE "teacherId"=${quoteOwner};
      DELETE FROM "StudentSourceRecord" WHERE "teacherId"=${quoteOwner}; DELETE FROM "CaptureEvent" WHERE "teacherId"=${quoteOwner};
      DELETE FROM "ConversationTurn" WHERE "teacherId"=${quoteOwner}; DELETE FROM "Conversation" WHERE "teacherId"=${quoteOwner};
      DELETE FROM "MediaAsset" WHERE "teacherId"=${quoteOwner}; DELETE FROM "Student" WHERE "teacherId"=${quoteOwner};`);
    psqlQuery(url, 'teacher_platform', `DELETE FROM "TeacherRegistry" WHERE id=${quoteOwner}`);
  }
});

test('去标识预算仅放行精确 sentinel + UUID 前缀 + reported/reconciled，其他状态/表仍拒绝', () => {
  const target = `teacher_platform_restore_${suffix}`;
  unlock(target);
  const targetUrl = withDatabase(url, target);
  const q = text => psqlQuery(url, target, text);
  const id = `privacy_erased_${randomUUID()}`;
  q(`INSERT INTO "AiBudgetReservation" (id,"teacherId","dayKey",model,"settingsVersion","state","maxInputTokens","maxOutputTokens",
    "inputMicroCnyPerMillion","outputMicroCnyPerMillion","reservedTokens","reservedCostMicroCny","heldTokens","heldCostMicroCny")
    VALUES (${quoteLiteral(id)},'privacy_erased','2026-10-02','synthetic',1,'reported',10,10,1,1,20,1,20,1);`);
  const authority = loadPrivacyAuthority({ database: 'teacher_platform', restoredUrl: targetUrl, target,
    environment: { ...env(), RESTORE_PRIVACY_AUTHORITY_URL: url.toString() } });
  assert.equal(replayPrivacyAuthority(targetUrl, target, authority).privacyReplayed, true);
  assert.equal(q(`SELECT "teacherId" FROM "AiBudgetReservation" WHERE id=${quoteLiteral(id)}`)[0], 'privacy_erased');
  q(`UPDATE "AiBudgetReservation" SET state='reconciled' WHERE id=${quoteLiteral(id)}`);
  assert.equal(replayPrivacyAuthority(targetUrl, target, authority).privacyReplayed, true);
  assert.equal(q(`SELECT state FROM "AiBudgetReservation" WHERE id=${quoteLiteral(id)}`)[0], 'reconciled');
  for (const field of ['taskId', 'executionId']) {
    q(`UPDATE "AiBudgetReservation" SET ${quoteIdentifier(field)}='deleted-teacher-link' WHERE id=${quoteLiteral(id)}`);
    assert.throws(() => replayPrivacyAuthority(targetUrl, target, authority), /SAFETY_BLOCK.*账号/, field);
    assert.equal(q(`SELECT ${quoteIdentifier(field)} FROM "AiBudgetReservation" WHERE id=${quoteLiteral(id)}`)[0], 'deleted-teacher-link');
    q(`UPDATE "AiBudgetReservation" SET ${quoteIdentifier(field)}=NULL WHERE id=${quoteLiteral(id)}`);
  }
  for (const state of ['reserved', 'unknown', 'overrun', 'unrecognized']) {
    q(`UPDATE "AiBudgetReservation" SET state=${quoteLiteral(state)} WHERE id=${quoteLiteral(id)}`);
    assert.throws(() => replayPrivacyAuthority(targetUrl, target, authority), /SAFETY_BLOCK.*账号/, state);
  }
  // Restored input can violate today's schema. SQL UNKNOWN must never grant
  // the anonymized-record exception, and a rejected replay must change nothing.
  q(`ALTER TABLE "AiBudgetReservation" ALTER COLUMN state DROP NOT NULL;
    UPDATE "AiBudgetReservation" SET state=NULL,"heldTokens"=37,"heldCostMicroCny"=29 WHERE id=${quoteLiteral(id)}`);
  try {
    assert.throws(() => replayPrivacyAuthority(targetUrl, target, authority), /SAFETY_BLOCK.*账号/, 'NULL state');
    assert.equal(q(`SELECT state IS NULL AND "heldTokens"=37 AND "heldCostMicroCny"=29
      FROM "AiBudgetReservation" WHERE id=${quoteLiteral(id)}`)[0], 't');
  } finally {
    q(`UPDATE "AiBudgetReservation" SET state='reported',"heldTokens"=20,"heldCostMicroCny"=1 WHERE id=${quoteLiteral(id)};
      ALTER TABLE "AiBudgetReservation" ALTER COLUMN state SET NOT NULL;`);
  }
  q(`UPDATE "AiBudgetReservation" SET state='reported',id='privacy_erased_bad' WHERE id=${quoteLiteral(id)}`);
  assert.throws(() => replayPrivacyAuthority(targetUrl, target, authority), /SAFETY_BLOCK.*账号/);
  q(`UPDATE "AiBudgetReservation" SET id=${quoteLiteral(id)},"teacherId"='missing-account' WHERE id='privacy_erased_bad'`);
  assert.throws(() => replayPrivacyAuthority(targetUrl, target, authority), /SAFETY_BLOCK.*账号/);
  q(`UPDATE "AiBudgetReservation" SET "teacherId"='privacy_erased' WHERE id=${quoteLiteral(id)};
    INSERT INTO "Student" (id,"teacherId",name,grade,"createdAtTs","updatedAtTs") VALUES
    ('forbidden-sentinel','privacy_erased','Synthetic','G1',now(),now());`);
  assert.throws(() => replayPrivacyAuthority(targetUrl, target, authority), /SAFETY_BLOCK.*账号/);
});
