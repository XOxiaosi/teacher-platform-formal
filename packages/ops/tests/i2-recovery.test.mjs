import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { psqlMaintenance, psqlQuery, quoteIdentifier, quoteLiteral, runMigrateDeploy, withDatabase, runRequired, withPostgresBinPath, psqlEnvironment } from '../lib/pg-utils.mjs';
import { loadPrivacyAuthority, replayPrivacyAuthority } from '../lib/restore-privacy.mjs';
import { readDumpRowCounts, databaseRowCounts, compareRowCounts } from '../lib/restore-verification.mjs';
import { verifyI2AuthorityUnchanged } from '../lib/restore-i2.mjs';

if (!process.env.TEACHER_PLATFORM_ISOLATED_TEST_HARNESS?.startsWith('teacher-platform-pg17:')) throw new Error('Synthetic PostgreSQL harness required');
const url = new URL(process.env.DATABASE_URL), suffix = randomBytes(5).toString('hex');
const database = `teacher_db_i2_${suffix}`, target = `${database}_restore_check`, owner = `i2_recovery_${suffix}`;
const source = withDatabase(url,database), restored = withDatabase(url,target), maintenance = withDatabase(url,'postgres');
const root = mkdtempSync(join(tmpdir(),'i2-recovery-')), dump = join(root,'i2.dump');
const sharedTarget = `teacher_platform_restore_i2_${suffix}`;
const sql = text => psqlQuery(source,database,text), q = text => psqlQuery(restored,target,text);
const authority = () => loadPrivacyAuthority({ database,restoredUrl:restored,target,environment: { ...process.env,RESTORE_PRIVACY_AUTHORITY_URL:source.toString(),RESTORE_PRIVACY_REGISTRY_URL:url.toString() } });
before(() => {
  psqlMaintenance(maintenance,`CREATE DATABASE ${quoteIdentifier(database)}`); runMigrateDeploy(source);
  psqlQuery(url,'teacher_platform',`INSERT INTO "TeacherRegistry" (id,email,"passwordHash","displayName","databaseName","updatedAtTs") VALUES (${quoteLiteral(owner)},${quoteLiteral(owner+'@example.invalid')},'synthetic','Synthetic',${quoteLiteral(database)},now())`);
  sql(`INSERT INTO "I2AssessmentPackage" (id,"teacherId","identityKey","payloadDigest","envelopeCiphertext","packageCiphertext","receiveReceiptCiphertext","updatedAtTs","accessState") VALUES
    ('pack',${quoteLiteral(owner)},'identity','digest','envelope-encrypted','complete-resources-encrypted','receive-encrypted',now(),'available');
    INSERT INTO "I2AssessmentAttempt" (id,"teacherId","attemptKey",fingerprint,"packageId","receiptCiphertext") VALUES ('attempt',${quoteLiteral(owner)},'transfer','fingerprint','pack','attempt-encrypted');
    INSERT INTO "I2AssessmentOperation" (id,"teacherId","requestId",fingerprint,"packageId","resultCiphertext") VALUES ('op',${quoteLiteral(owner)},'request','fingerprint','pack','result-encrypted')`);
  runRequired('pg_dump',['--format=custom','--file',dump,database],{env:withPostgresBinPath(psqlEnvironment(source,database))});
  psqlMaintenance(maintenance,`CREATE DATABASE ${quoteIdentifier(target)}`);
  runRequired('pg_restore',['--single-transaction','--exit-on-error','--no-owner','--no-privileges','-d',target,dump],{env:withPostgresBinPath(psqlEnvironment(restored,target))});
});
after(() => {
  for (const name of [target,database,sharedTarget]) {
    psqlMaintenance(maintenance,`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=${quoteLiteral(name)} AND pid<>pg_backend_pid()`);
    psqlMaintenance(maintenance,`DROP DATABASE IF EXISTS ${quoteIdentifier(name)}`);
  }
  psqlQuery(url,'teacher_platform',`DELETE FROM "I2AssessmentTransport" WHERE "teacherId"=${quoteLiteral(owner)}; DELETE FROM "I2AssessmentRevocation" WHERE "teacherId"=${quoteLiteral(owner)}; DELETE FROM "TeacherRegistry" WHERE id=${quoteLiteral(owner)}`);
  rmSync(root,{recursive:true,force:true});
});
test('actual custom dump restores every table row and SQL NULL types; full I2 bytes survive and live authorization is reset',async () => {
  assert.equal(compareRowCounts(await readDumpRowCounts(dump),databaseRowCounts(restored,target)).allMatch,true);
  const columns = '"envelopeCiphertext","packageCiphertext","receiveReceiptCiphertext","registrationReceiptCiphertext","examId","documentVersion","registeredAtTs"';
  assert.deepEqual(q(`SELECT row_to_json(t) FROM (SELECT ${columns} FROM "I2AssessmentPackage") t`),sql(`SELECT row_to_json(t) FROM (SELECT ${columns} FROM "I2AssessmentPackage") t`));
  assert.equal(q('SELECT "registrationReceiptCiphertext" IS NULL AND "examId" IS NULL AND "documentVersion" IS NULL AND "registeredAtTs" IS NULL FROM "I2AssessmentPackage"')[0],'t');
  assert.equal(replayPrivacyAuthority(restored,target,authority()).privacyReplayed,true);
  assert.equal(q('SELECT "accessState" FROM "I2AssessmentPackage"')[0],'unknown');
  assert.equal(q('SELECT "packageCiphertext" FROM "I2AssessmentPackage"')[0],'complete-resources-encrypted');
});
test('later revocation/deletion and absent online dependency reject old data without changing restored content',() => {
  sql('UPDATE "I2AssessmentPackage" SET "accessState"=\'revoked\' WHERE id=\'pack\'');
  assert.throws(() => replayPrivacyAuthority(restored,target,authority()),/I2AssessmentPackage.*变化|I2AssessmentPackage.*删除/);
  assert.equal(q('SELECT "accessState" FROM "I2AssessmentPackage"')[0],'unknown');
  sql('DELETE FROM "I2AssessmentPackage" WHERE id=\'pack\'');
  assert.throws(() => replayPrivacyAuthority(restored,target,authority()),/I2AssessmentPackage/);
  assert.throws(() => loadPrivacyAuthority({database,restoredUrl:restored,target,environment:{}}),/RESTORE_PRIVACY_AUTHORITY_URL/);
  assert.throws(() => replayPrivacyAuthority(restored,target,{version:1,accounts:[],admins:[]}),/SAFETY_BLOCK/);
});
test('a revocation first observed after the backup is replayed from the current registry; authority races fail closed',() => {
  const sharedDump = join(root,'shared.dump');
  psqlQuery(url,'teacher_platform',`INSERT INTO "I2AssessmentTransport" (id,"teacherId","attemptKey",fingerprint) VALUES ('backup-pin',${quoteLiteral(owner)},'backup-attempt','original-fingerprint');
    INSERT INTO "I2AssessmentRevocation" (id,"teacherId","publicationKey","identityFingerprint") VALUES ('backup-revocation',${quoteLiteral(owner)},'backup-publication','backup-scope')`);
  runRequired('pg_dump',['--format=custom','--file',sharedDump,'teacher_platform'],{env:withPostgresBinPath(psqlEnvironment(url,'teacher_platform'))});
  psqlQuery(url,'teacher_platform',`DELETE FROM "I2AssessmentTransport" WHERE id='backup-pin';DELETE FROM "I2AssessmentRevocation" WHERE id='backup-revocation'`);
  psqlMaintenance(maintenance,`CREATE DATABASE ${quoteIdentifier(sharedTarget)}`);
  runRequired('pg_restore',['--single-transaction','--exit-on-error','--no-owner','--no-privileges','-d',sharedTarget,sharedDump],{env:withPostgresBinPath(psqlEnvironment(url,sharedTarget))});
  psqlQuery(url,'teacher_platform',`INSERT INTO "I2AssessmentRevocation" (id,"teacherId","publicationKey","identityFingerprint") VALUES ('late-revocation',${quoteLiteral(owner)},'question/r7/p3','identity-fingerprint')`);
  const auth = loadPrivacyAuthority({database:'teacher_platform',restoredUrl:withDatabase(url,sharedTarget),target:sharedTarget,environment:{...process.env,RESTORE_PRIVACY_AUTHORITY_URL:url.toString()}});
  assert.equal(replayPrivacyAuthority(withDatabase(url,sharedTarget),sharedTarget,auth).privacyReplayed,true);
  assert.equal(psqlQuery(url,sharedTarget,'SELECT "publicationKey" FROM "I2AssessmentRevocation" WHERE id=\'late-revocation\'')[0],'question/r7/p3');
  assert.equal(psqlQuery(url,sharedTarget,'SELECT "publicationKey" FROM "I2AssessmentRevocation" WHERE id=\'backup-revocation\'')[0],'backup-publication','backup-only revocations are permanent facts');
  assert.equal(psqlQuery(url,sharedTarget,'SELECT fingerprint FROM "I2AssessmentTransport" WHERE id=\'backup-pin\'')[0],'original-fingerprint','backup-only transport pins cannot be dropped');
  assert.equal(verifyI2AuthorityUnchanged(auth,structuredClone(auth)),undefined);
  const changed = structuredClone(auth); changed.I2AssessmentRevocation = [];
  assert.throws(() => verifyI2AuthorityUnchanged(auth,changed),/I2身份\/撤销\/资料状态已变化/);
  const conflict=structuredClone(auth);conflict.I2AssessmentTransport.push({id:'current-conflict',teacherId:owner,attemptKey:'backup-attempt',fingerprint:'different-fingerprint',createdAtTs:new Date().toISOString()});
  assert.throws(()=>replayPrivacyAuthority(withDatabase(url,sharedTarget),sharedTarget,conflict),/transport pin conflict/);
  assert.equal(psqlQuery(url,sharedTarget,'SELECT fingerprint FROM "I2AssessmentTransport" WHERE id=\'backup-pin\'')[0],'original-fingerprint');
});
