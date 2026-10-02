import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createCipheriv } from 'node:crypto';
import { assertSafeBaseUrl } from '../lib/db-safety.mjs';
import { loadDatabaseUrl, psqlMaintenance, psqlQuery, quoteIdentifier, quoteLiteral, runMigrateDeploy, withDatabase } from '../lib/pg-utils.mjs';
import { loadPrivacyAuthority, replayPrivacyAuthority } from '../lib/restore-privacy.mjs';
import { decryptReadableJson } from '../lib/teacher-export-readable.mjs';

const { url } = assertSafeBaseUrl(loadDatabaseUrl());
const suffix = randomBytes(5).toString('hex');
const database = `teacher_db_derived_${suffix}`;
const target = `${database}_restore_copies`;
const teacher = `derived_teacher_${suffix}`;
const source = withDatabase(url, database);
const restored = withDatabase(url, target);
const maintenance = withDatabase(url, 'postgres');
const key = randomBytes(32);
const owned = quoteLiteral(teacher);
const sql = text => psqlQuery(source, database, text);
const q = text => psqlQuery(restored, target, text);
function seal(value) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return `enc:v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${ciphertext.toString('base64')}`;
}
const old = seal({ secret: 'old deleted evidence', recordIds: ['record'] });
const tombstone = seal({ invalidated: true, reason: 'evidence_deleted' });
const receipt = seal({ __receipt: { operation: 'communication-create', targetRecordId: 'record', redacted: true } });
const historical = seal({ content: 'Historical saved report retains its original evidence' });
const authority = () => loadPrivacyAuthority({ database, restoredUrl: restored, target, environment: {
  ...process.env, RESTORE_PRIVACY_AUTHORITY_URL: source.toString(), RESTORE_PRIVACY_REGISTRY_URL: url.toString(),
} });

before(() => {
  psqlMaintenance(maintenance, `CREATE DATABASE ${quoteIdentifier(database)}`);
  runMigrateDeploy(source);
  psqlQuery(url, 'teacher_platform', `INSERT INTO "TeacherRegistry" (id,email,"passwordHash","displayName",status,"databaseName","updatedAtTs")
    VALUES (${owned},${quoteLiteral(teacher + '@synthetic.invalid')},'synthetic-unusable','Synthetic','active',${quoteLiteral(database)},now())`);
  sql(`INSERT INTO "Student" (id,"teacherId",name,grade,"updatedAtTs") VALUES ('student',${owned},'Synthetic','G1',now());
    INSERT INTO "CaptureEvent" (id,"teacherId","clientRequestId","sourceType","rawText","occurredAtTs","createdAtTs")
      VALUES ('partial-event',${owned},'partial-capture','text','old source transcript',now(),now());
    INSERT INTO "CaptureTask" (id,"teacherId","eventId","taskType","processorVersion",status,"attemptCount",retryable,"createdAtTs","updatedAtTs")
      VALUES ('partial-task',${owned},'partial-event','text_verbatim_candidate','text-verbatim-v1','completed',1,false,now(),now());
    INSERT INTO "CaptureCandidate" (id,"teacherId","eventId","taskId",payload,"originalPayload",position,"reviewStatus","createdAtTs","updatedAtTs") VALUES
      ('deleted-candidate',${owned},'partial-event','partial-task','{"text":"deleted candidate body"}'::jsonb,'{"text":"deleted candidate body"}'::jsonb,0,'confirmed',now(),now()),
      ('retained-candidate',${owned},'partial-event','partial-task','{"text":"retained sibling candidate"}'::jsonb,'{"text":"retained sibling candidate"}'::jsonb,1,'pending',now(),now());
    INSERT INTO "StudentSourceRecord" (id,"teacherId","studentId","sourceType","sourceEntityType","sourceEntityId","occurredAtTs","rawText","contentHash","captureStatus","createdAtTs","updatedAtTs")
      VALUES ('candidate-source',${owned},'student','manual','CaptureCandidate','deleted-candidate',now(),'old source transcript','synthetic-hash','captured',now(),now());
    INSERT INTO "StudentRecord" (id,"teacherId","studentId","sourceRecordId",category,"occurredAtTs",summary,"reviewStatus","updatedAtTs")
      VALUES ('record',${owned},'student','candidate-source','general_note',now(),'old fact','confirmed',now());
    INSERT INTO "ParentFeedback" (id,"teacherId","studentId",title,content,"updatedAtTs")
      VALUES ('saved',${owned},'student','Historical',${quoteLiteral(historical)},now());
    INSERT INTO "FeedbackContextSnapshot" (id,"teacherId","feedbackId","assembledAtTs","updatedAtTs")
      VALUES ('snapshot',${owned},'saved',now(),now());
    INSERT INTO "FeedbackEvidence" (id,"teacherId","snapshotId","recordId",type,"occurredAtTs",summary,"sortOrder")
      VALUES ('evidence',${owned},'snapshot','record','record',now(),${quoteLiteral(historical)},0);
    INSERT INTO "FeedbackDraftTask" (id,"teacherId","studentId","clientRequestId","requestFingerprint",status,
      "requestCiphertext","generationCiphertext","draftCiphertext","savedFeedbackId","updatedAtTs") VALUES
      ('draft',${owned},'student','draft-key','draft-hash','succeeded',${quoteLiteral(old)},${quoteLiteral(old)},${quoteLiteral(old)},NULL,now()),
      ('saved-task',${owned},'student','saved-key','saved-hash','saved',${quoteLiteral(old)},${quoteLiteral(old)},NULL,'saved',now());
    INSERT INTO "FeedbackDraftAttempt" (id,"teacherId","taskId","clientRequestId","requestFingerprint",status,"resultCiphertext","updatedAtTs")
      VALUES ('attempt',${owned},'draft','attempt-key','attempt-hash','succeeded',${quoteLiteral(old)},now());
    INSERT INTO "WebMutationReceipt" (id,"teacherId","clientRequestId",fingerprint,ciphertext)
      VALUES ('receipt',${owned},'request-key','request-hash',${quoteLiteral(old)});
    INSERT INTO "ChangeLog" (id,"teacherId",module,action,"targetType","targetId",before,after,diff,source)
      VALUES ('audit',${owned},'records','create','StudentRecord','record',NULL,${quoteLiteral(JSON.stringify(old))}::jsonb,NULL,'manual'),
      ('missing-audit',${owned},'records','update','StudentRecord','record',NULL,${quoteLiteral(JSON.stringify(old))}::jsonb,NULL,'manual');`);
  // Physical database clone models the pre-deletion snapshot, with all rows and FKs.
  psqlMaintenance(maintenance, `CREATE DATABASE ${quoteIdentifier(target)} TEMPLATE ${quoteIdentifier(database)}`);
  sql(`UPDATE "StudentRecord" SET summary='[removed]',"redactedAtTs"=now(),"updatedAtTs"=now() WHERE id='record';
    UPDATE "FeedbackDraftTask" SET "requestCiphertext"=${quoteLiteral(tombstone)},"draftCiphertext"=NULL,
      "generationCiphertext"=NULL,"errorCiphertext"=NULL,status=CASE WHEN "savedFeedbackId" IS NULL THEN 'evidence_changed' ELSE 'saved' END,
      version=version+1,retryable=false,"updatedAtTs"=now();
    UPDATE "FeedbackDraftAttempt" SET "resultCiphertext"=NULL,"errorCiphertext"=NULL,status='evidence_changed',"updatedAtTs"=now();
    UPDATE "WebMutationReceipt" SET ciphertext=${quoteLiteral(receipt)};
    UPDATE "CaptureEvent" SET "rawText"=NULL WHERE id='partial-event';
    UPDATE "CaptureCandidate" SET payload=NULL,"originalPayload"=NULL,"redactedAtTs"=now(),"reviewStatus"='rejected',"confirmedRecordId"=NULL,"updatedAtTs"=now() WHERE id='deleted-candidate';
    UPDATE "StudentSourceRecord" SET "rawText"=NULL,"contentHash"=NULL,"captureStatus"='deleted',"updatedAtTs"=now() WHERE id='candidate-source';
    UPDATE "ChangeLog" SET before=NULL,after=NULL,diff=NULL;
    DELETE FROM "ChangeLog" WHERE id='missing-audit';`);
});

after(() => {
  for (const name of [target, database]) {
    psqlMaintenance(maintenance, `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=${quoteLiteral(name)} AND pid<>pg_backend_pid()`);
    psqlMaintenance(maintenance, `DROP DATABASE IF EXISTS ${quoteIdentifier(name)}`);
  }
  psqlQuery(url, 'teacher_platform', `DELETE FROM "TeacherRegistry" WHERE id=${owned}`);
});

test('deleted draft, audit and encrypted receipt copies replay current tombstones; saved historical evidence remains', () => {
  const result = replayPrivacyAuthority(restored, target, authority());
  assert.equal(result.privacyReplayed, true);
  const currentRequest = q('SELECT "requestCiphertext" FROM "FeedbackDraftTask" WHERE id=\'draft\'')[0];
  assert.deepEqual(decryptReadableJson(currentRequest, key), { invalidated: true, reason: 'evidence_deleted' });
  assert.deepEqual(q('SELECT status FROM "FeedbackDraftTask" ORDER BY id'), ['evidence_changed', 'saved']);
  assert.equal(q('SELECT count(*) FROM "FeedbackDraftTask" WHERE "draftCiphertext" IS NOT NULL OR "generationCiphertext" IS NOT NULL')[0], '0');
  assert.equal(q('SELECT count(*) FROM "FeedbackDraftAttempt" WHERE "resultCiphertext" IS NOT NULL OR "errorCiphertext" IS NOT NULL')[0], '0');
  assert.equal(q('SELECT count(*) FROM "ChangeLog" WHERE before IS NOT NULL OR after IS NOT NULL OR diff IS NOT NULL')[0], '0');
  assert.deepEqual(decryptReadableJson(q('SELECT ciphertext FROM "WebMutationReceipt"')[0], key), {
    __receipt: { operation: 'communication-create', targetRecordId: 'record', redacted: true },
  });
  assert.equal(q('SELECT "rawText" IS NULL AND "redactedAtTs" IS NULL FROM "CaptureEvent" WHERE id=\'partial-event\'')[0], 't');
  assert.equal(q('SELECT payload IS NULL AND "originalPayload" IS NULL AND "redactedAtTs" IS NOT NULL FROM "CaptureCandidate" WHERE id=\'deleted-candidate\'')[0], 't');
  assert.equal(q('SELECT payload->>\'text\' FROM "CaptureCandidate" WHERE id=\'retained-candidate\'')[0], 'retained sibling candidate');
  assert.equal(q('SELECT "rawText" IS NULL AND "contentHash" IS NULL AND "captureStatus"=\'deleted\' FROM "StudentSourceRecord" WHERE id=\'candidate-source\'')[0], 't');
  assert.equal(q('SELECT content FROM "ParentFeedback" WHERE id=\'saved\'')[0], historical);
  assert.equal(q('SELECT summary FROM "FeedbackEvidence" WHERE id=\'evidence\'')[0], historical);
  assert.equal(sql('SELECT version FROM "FeedbackDraftTask" WHERE id=\'draft\'')[0], '2', 'authority stays read-only');
});

test('missing or foreign receipt authority blocks and rolls back without clearing other data', () => {
  for (const variant of ['missing', 'foreign', 'request-key']) {
    const current = authority();
    if (variant === 'missing') current.WebMutationReceipt = [];
    else if (variant === 'foreign') current.WebMutationReceipt[0].teacherId = 'other-teacher';
    else current.WebMutationReceipt[0].clientRequestId = 'unrelated-request';
    const prior = q('SELECT version FROM "FeedbackDraftTask" WHERE id=\'draft\'')[0];
    assert.throws(() => replayPrivacyAuthority(restored, target, current), /SAFETY_BLOCK.*WebMutationReceipt/);
    assert.equal(q('SELECT version FROM "FeedbackDraftTask" WHERE id=\'draft\'')[0], prior);
  }
});

test('a replaced historical report cannot reappear from an older backup', () => {
  const current = authority();
  current.ParentFeedback[0].fingerprint = 'changed-current-report';
  assert.throws(() => replayPrivacyAuthority(restored, target, current), /SAFETY_BLOCK.*ParentFeedback/);
  assert.equal(q('SELECT content FROM "ParentFeedback" WHERE id=\'saved\'')[0], historical);
});

test('in-flight model work is not restarted by restore', () => {
  const current = authority();
  current.FeedbackDraftTask.find(row => row.id === 'draft').status = 'running';
  current.FeedbackDraftAttempt[0].status = 'running';
  assert.equal(replayPrivacyAuthority(restored, target, current).privacyReplayed, true);
  assert.equal(q('SELECT status FROM "FeedbackDraftTask" WHERE id=\'draft\'')[0], 'uncertain');
  assert.equal(q('SELECT status FROM "FeedbackDraftAttempt" WHERE id=\'attempt\'')[0], 'uncertain');
  assert.equal(q('SELECT retryable FROM "FeedbackDraftTask" WHERE id=\'draft\'')[0], 'f');
});

test('independent report or draft deletion is checked even without any restored source deletion', () => {
  q('DELETE FROM "StudentRecord"; DELETE FROM "StudentSourceRecord"; DELETE FROM "CaptureCandidate"; DELETE FROM "CaptureTask"; DELETE FROM "CaptureEvent"');
  assert.equal(replayPrivacyAuthority(restored, target, authority()).affectedTeachers, 0);
  for (const table of ['ParentFeedback', 'FeedbackDraftTask']) {
    const current = authority();
    current[table] = [];
    assert.throws(() => replayPrivacyAuthority(restored, target, current), new RegExp(`SAFETY_BLOCK.*${table}`));
  }
});

test('independent receipt redaction and in-flight work replay with an empty affected-source set', () => {
  q(`UPDATE "WebMutationReceipt" SET ciphertext=${quoteLiteral(old)}`);
  const current = authority();
  current.FeedbackDraftTask.find(row => row.id === 'draft').status = 'running';
  current.FeedbackDraftAttempt[0].status = 'running';
  assert.equal(replayPrivacyAuthority(restored, target, current).affectedTeachers, 0);
  assert.equal(q('SELECT ciphertext FROM "WebMutationReceipt"')[0], receipt);
  assert.equal(q('SELECT status FROM "FeedbackDraftTask" WHERE id=\'draft\'')[0], 'uncertain');
  assert.equal(q('SELECT status FROM "FeedbackDraftAttempt" WHERE id=\'attempt\'')[0], 'uncertain');
});
