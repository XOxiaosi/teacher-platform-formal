import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { assertSafeBaseUrl } from '../lib/db-safety.mjs';
import { loadDatabaseUrl, psqlMaintenance, psqlQuery, quoteIdentifier, quoteLiteral, runMigrateDeploy, withDatabase } from '../lib/pg-utils.mjs';
import { loadPrivacyAuthority, replayPrivacyAuthority } from '../lib/restore-privacy.mjs';

if (!process.env.TEACHER_PLATFORM_ISOLATED_TEST_HARNESS?.startsWith('teacher-platform-pg17:')) throw new Error('Synthetic PostgreSQL harness required');
const { url } = assertSafeBaseUrl(loadDatabaseUrl()); const suffix = randomBytes(5).toString('hex');
const database = `teacher_db_content_${suffix}`; const target = `${database}_restore_check`; const owner = `restore_content_${suffix}`;
const source = withDatabase(url, database); const restored = withDatabase(url, target); const maintenance = withDatabase(url, 'postgres');
const sql = text => psqlQuery(source, database, text); const q = text => psqlQuery(restored, target, text);
const authority = () => loadPrivacyAuthority({ database, restoredUrl: restored, target,
  environment: { ...process.env, RESTORE_PRIVACY_AUTHORITY_URL: source.toString(), RESTORE_PRIVACY_REGISTRY_URL: url.toString() } });

before(() => {
  psqlMaintenance(maintenance, `CREATE DATABASE ${quoteIdentifier(database)}`); runMigrateDeploy(source);
  psqlQuery(url, 'teacher_platform', `INSERT INTO "TeacherRegistry" (id,email,"passwordHash","displayName","databaseName","updatedAtTs") VALUES
    (${quoteLiteral(owner)},${quoteLiteral(owner + '@example.invalid')},'synthetic','Synthetic',${quoteLiteral(database)},now())`);
  sql(`INSERT INTO "TeachingContentDocument" (id,"teacherId",kind,"payloadCiphertext","updatedAtTs") VALUES ('resource',${quoteLiteral(owner)},'resource','synthetic-encrypted-content',now());
    INSERT INTO "TeachingContentVersion" (id,"teacherId","documentId",version,"snapshotCiphertext") VALUES ('version',${quoteLiteral(owner)},'resource',1,'synthetic-version');
    INSERT INTO "TeachingContentOriginal" (id,"teacherId","documentId","contentCiphertext","recognitionCiphertext") VALUES ('original',${quoteLiteral(owner)},'resource','synthetic-original','synthetic-recognition');
    INSERT INTO "TeachingContentReceipt" (id,"teacherId","requestId",fingerprint,"resultCiphertext") VALUES ('receipt',${quoteLiteral(owner)},'request','fingerprint','synthetic-receipt');
    INSERT INTO "TeachingContentGrant" (id,"ownerTeacherId","collaboratorTeacherId","permissionsCiphertext","updatedAtTs") VALUES ('grant',${quoteLiteral(owner)},'old-assistant','synthetic-permissions',now());`);
  psqlMaintenance(maintenance, `CREATE DATABASE ${quoteIdentifier(target)} TEMPLATE ${quoteIdentifier(database)}`);
});
after(() => {
  for (const name of [target, database]) {
    psqlMaintenance(maintenance, `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=${quoteLiteral(name)} AND pid<>pg_backend_pid()`);
    psqlMaintenance(maintenance, `DROP DATABASE IF EXISTS ${quoteIdentifier(name)}`);
  }
  psqlQuery(url, 'teacher_platform', `DELETE FROM "TeacherRegistry" WHERE id=${quoteLiteral(owner)}`);
});

test('quarantine restore preserves exact current content/originals and discards all old collaboration consent', () => {
  assert.equal(replayPrivacyAuthority(restored, target, authority()).privacyReplayed, true);
  assert.equal(q('SELECT count(*) FROM "TeachingContentGrant"')[0], '0');
  assert.equal(q('SELECT "contentCiphertext" FROM "TeachingContentOriginal"')[0], 'synthetic-original');
  assert.equal(q('SELECT "recognitionCiphertext" FROM "TeachingContentOriginal"')[0], 'synthetic-recognition');
});
test('a later content deletion or physical purge blocks an older backup instead of resurrecting it', () => {
  sql('UPDATE "TeachingContentDocument" SET "deletedAtTs"=now(),version=version+1 WHERE id=\'resource\'');
  assert.throws(() => replayPrivacyAuthority(restored, target, authority()), /TeachingContentDocument.*(?:变化|删除)/);
  sql('DELETE FROM "TeachingContentDocument" WHERE id=\'resource\'');
  assert.throws(() => replayPrivacyAuthority(restored, target, authority()), /TeachingContentDocument.*(?:变化|删除)/);
});
