/**
 * Conservative privacy replay for a quarantined restore, not a production cutover.
 * Only an explicitly configured CURRENT online authority is accepted. A dump or
 * an old restore is not a deletion ledger. If that authority is lost, this tool
 * cannot prove absence of later deletions and must stop.
 */
import { assertSafeBaseUrl, SHARED_DB_NAME } from './db-safety.mjs';
import { databaseNameFromUrl, psqlEnvironment, runRequired, withPostgresBinPath, quoteIdentifier, quoteLiteral } from './pg-utils.mjs';
import { assertDifferentDatabases } from './restore-verification.mjs';
import { DERIVED_AUTHORITY_COLUMNS, DERIVED_REPLAY_TABLES, derivedPrivacyReplaySql } from './restore-derived-privacy.mjs';
import { CONTENT_RESTORE_AUTHORITY_COLUMNS, CONTENT_RESTORE_TABLES, teachingContentPrivacyReplaySql } from './restore-teaching-content.mjs';
import { I2_RESTORE_AUTHORITY_COLUMNS, I2_RESTORE_TABLES, i2PrivacyReplaySql } from './restore-i2.mjs';

const AUTHORITY_TABLES = {
  ...DERIVED_AUTHORITY_COLUMNS,
  ...CONTENT_RESTORE_AUTHORITY_COLUMNS,
  ...I2_RESTORE_AUTHORITY_COLUMNS,
  CaptureEvent: '"id", "teacherId", "redactedAtTs", ("rawText" IS NULL) AS "empty"',
  CaptureDeletionReceipt: '"id", "teacherId", "eventId"',
  CaptureCandidate: '"id", "teacherId", "eventId", "redactedAtTs", "reviewStatus", "revision"',
  StudentSourceRecord: '"id", "teacherId", "captureStatus", ("rawText" IS NULL) AS "empty"',
  StudentRecord: '"id", "teacherId", "reviewStatus", "updatedAtTs", "redactedAtTs"',
  StudentRecordDeletionReceipt: '"teacherId", "recordId", "redactedAtTs"',
  ConversationTurn: '"id", "teacherId", "invalidatedAtTs", "redactedAtTs"',
  MediaAsset: '"id", "teacherId", "orphanStatus", "originalRetentionStatus", "originalDeletedAtTs"',
};

function jsonQuery(url, database, sql) {
  // stdin preserves Unicode on Windows and avoids command-line length limits.
  const result = runRequired('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
    env: { ...withPostgresBinPath(psqlEnvironment(url, database)), PGCLIENTENCODING: 'UTF8' },
    spawn: { input: sql, maxBuffer: 64 * 1024 * 1024 },
  });
  const rows = result.stdout.split(/\r?\n/);
  const value = rows.find(row => row.startsWith('{'));
  if (!value) throw new Error('SAFETY_BLOCK: 隐私权威源没有返回完整结果');
  return JSON.parse(value);
}

export function loadPrivacyAuthority({ database, restoredUrl, target, environment = process.env }) {
  const configured = environment.RESTORE_PRIVACY_AUTHORITY_URL;
  if (!configured) throw new Error('SAFETY_BLOCK: 必须配置当前在线权威源 RESTORE_PRIVACY_AUTHORITY_URL；备份不能证明后续删除状态');
  const { url } = assertSafeBaseUrl(configured);
  if (databaseNameFromUrl(url) !== database || database.includes('_restore_')) {
    throw new Error('SAFETY_BLOCK: 隐私权威源必须是指定原始业务库，禁止备份或恢复专用库');
  }
  assertDifferentDatabases(url, database, restoredUrl, target);
  const registryConfigured = database === SHARED_DB_NAME ? configured : environment.RESTORE_PRIVACY_REGISTRY_URL;
  if (!registryConfigured) throw new Error('SAFETY_BLOCK: 独立教师库恢复必须配置当前共享身份权威源 RESTORE_PRIVACY_REGISTRY_URL');
  const { url: registryUrl } = assertSafeBaseUrl(registryConfigured);
  if (databaseNameFromUrl(registryUrl) !== SHARED_DB_NAME) throw new Error('SAFETY_BLOCK: 身份权威源必须为当前 teacher_platform');
  assertDifferentDatabases(registryUrl, SHARED_DB_NAME, restoredUrl, target);
  const registry = jsonQuery(registryUrl, SHARED_DB_NAME, `BEGIN READ ONLY;
    SELECT pg_advisory_xact_lock_shared(20261002,17);
    SELECT jsonb_build_object('inRecovery', pg_is_in_recovery(), 'accounts',
      (SELECT COALESCE(json_agg(t), '[]'::json) FROM (SELECT "id", "status", "databaseName" FROM "TeacherRegistry") t),
      'admins',(SELECT COALESCE(json_agg(t), '[]'::json) FROM
        (SELECT id,email,status,role,"tokenVersion",md5("passwordHash") AS "credentialFingerprint" FROM "AdminAccount") t),
      'I2AssessmentTransport',(SELECT COALESCE(json_agg(t),'[]'::json) FROM "I2AssessmentTransport" t),
      'I2AssessmentRevocation',(SELECT COALESCE(json_agg(t),'[]'::json) FROM "I2AssessmentRevocation" t)); COMMIT;`);
  const pairs = Object.entries(AUTHORITY_TABLES).map(([table, columns]) =>
    `${quoteLiteral(table)}, (SELECT COALESCE(json_agg(t), '[]'::json) FROM (SELECT ${columns} FROM ${quoteIdentifier(table)}) t)`);
  const data = jsonQuery(url, database, `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
    SELECT jsonb_build_object('inRecovery', pg_is_in_recovery(), 'capturedAt', clock_timestamp(), ${pairs.join(',')}); COMMIT;`);
  if (registry.inRecovery || data.inRecovery) throw new Error('SAFETY_BLOCK: 只读副本不能作为当前删除权威源');
  if (!Array.isArray(registry.accounts) || !Array.isArray(registry.admins) || Object.keys(AUTHORITY_TABLES).some(table => !Array.isArray(data[table]))) {
    throw new Error('SAFETY_BLOCK: 权威删除/身份信息不完整');
  }
  if (!Array.isArray(registry.I2AssessmentTransport) || !Array.isArray(registry.I2AssessmentRevocation)) throw new Error('SAFETY_BLOCK: 缺少当前I2传输/撤销权威信息');
  return { version: 1, database, accounts: registry.accounts, admins: registry.admins, ...data,
    I2AssessmentTransport: registry.I2AssessmentTransport, I2AssessmentRevocation: registry.I2AssessmentRevocation };
}

// Only these tables have replay rules below. Any other owner-bearing table with
// rows for an affected teacher blocks recovery, including newly added modules.
// An opaque result must not be declared clean without a rule and regression.
const REPLAY_SAFE_TABLES = [
  ...DERIVED_REPLAY_TABLES,
  ...CONTENT_RESTORE_TABLES,
  ...I2_RESTORE_TABLES,
  'I2AssessmentTransport', 'I2AssessmentRevocation',
  'CaptureEvent', 'CaptureTask', 'CaptureCandidate', 'CaptureDeletionReceipt',
  'StudentSourceRecord', 'StudentRecord', 'StudentRecordDeletionReceipt', 'AssessmentDetail', 'CommunicationDetail',
  'Conversation', 'ConversationTurn', 'Student', 'SessionStore', 'ChannelIdentity', 'AiBudgetReservation', 'MediaAsset',
];
const SHARED_OWNER_TABLES = [
  'SessionStore', 'UserRequirement', 'UserRequirementReply', 'ProviderConfig', 'ProviderUsage',
  'ChannelIdentity', 'ChannelMessage', 'ChannelConversation', 'AiBudgetReservation',
  'I2AssessmentTransport', 'I2AssessmentRevocation',
];

export function replayPrivacyAuthority(restoredUrl, target, authority) {
  if (authority?.version !== 1 || !Array.isArray(authority.accounts) || !Array.isArray(authority.admins)) throw new Error('SAFETY_BLOCK: 缺少完整当前隐私权威信息');
  if (![...I2_RESTORE_TABLES,'I2AssessmentTransport','I2AssessmentRevocation'].every(table => Array.isArray(authority[table]))) throw new Error('SAFETY_BLOCK: 缺少当前I2传输/撤销/资料权威信息');
  const json = quoteLiteral(JSON.stringify(authority));
  const sql = `SET standard_conforming_strings = on; BEGIN;
    SET LOCAL search_path = public, pg_catalog;
    CREATE TEMP TABLE restore_authority (body jsonb) ON COMMIT DROP;
    INSERT INTO restore_authority VALUES (${json}::jsonb);
    CREATE TEMP TABLE restore_accounts ON COMMIT DROP AS SELECT a.* FROM restore_authority,
      jsonb_to_recordset(body->'accounts') a(id text, status text, "databaseName" text);
    CREATE TEMP TABLE restore_affected ("teacherId" text PRIMARY KEY) ON COMMIT DROP;
    DO $guard$ DECLARE t record; missing bigint; erased_exception text; BEGIN
      -- Cover every owner-bearing table, including newly introduced modules.
      FOR t IN SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='teacherId' LOOP
        erased_exception := 'false';
        IF t.table_name='AiBudgetReservation' THEN
          erased_exception := 'r."teacherId"=''privacy_erased'' AND r.state IN (''reported'',''reconciled'') AND r."taskId" IS NULL AND r."executionId" IS NULL AND r.id ~ ''^privacy_erased_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$''';
        END IF;
        EXECUTE format('SELECT count(*) FROM public.%I r WHERE r."teacherId" IS NOT NULL AND (r."teacherId"=''privacy_erased'' OR NOT EXISTS
          (SELECT 1 FROM restore_accounts a WHERE a.id=r."teacherId" AND a.status IN (''active'',''disabled'') AND
            (a."databaseName"=%L OR (%L=''teacher_platform'' AND %L=ANY(ARRAY[${SHARED_OWNER_TABLES.map(name => "''" + name + "''").join(',')}]))))) AND (%s) IS NOT TRUE',
          t.table_name, ${quoteLiteral(authority.database)}, ${quoteLiteral(authority.database)}, t.table_name, erased_exception) INTO missing;
        IF missing > 0 THEN RAISE EXCEPTION 'SAFETY_BLOCK: 已注销、未知或归属变更账号，禁止恢复 (%)', t.table_name; END IF;
      END LOOP;
      IF EXISTS (SELECT 1 FROM "TeacherRegistry" r WHERE r.id='privacy_erased' OR NOT EXISTS
        (SELECT 1 FROM restore_accounts a WHERE a.id=r.id AND a.status IN ('active','disabled') AND a."databaseName"=r."databaseName")) THEN
        RAISE EXCEPTION 'SAFETY_BLOCK: 备份含已注销或未知账号，禁止恢复';
      END IF;
    END $guard$;
    CREATE TEMP TABLE restore_media (id text, "teacherId" text, paths text[], PRIMARY KEY(id,"teacherId")) ON COMMIT DROP;
    INSERT INTO restore_media SELECT r.id, r."teacherId", array_remove(ARRAY[r."originalPath"] ||
      ARRAY(SELECT jsonb_array_elements_text(COALESCE(to_jsonb(r)->'chunkPaths','[]'::jsonb))), '')
      FROM "MediaAsset" r WHERE r."orphanStatus"='redacted' OR NOT EXISTS
      (SELECT 1 FROM restore_authority, jsonb_to_recordset(body->'MediaAsset') a(id text,"teacherId" text,"orphanStatus" text)
        WHERE a.id=r.id AND a."teacherId"=r."teacherId" AND a."orphanStatus" IN ('active','orphan'));
    -- Also remove dangling/foreign references which have no restorable owned asset.
    INSERT INTO restore_media SELECT DISTINCT ref.id,r."teacherId",ARRAY[]::text[] FROM
      (SELECT "teacherId",COALESCE(to_jsonb(e)->'mediaAssetIds','[]'::jsonb) AS refs FROM "CaptureEvent" e
       UNION ALL SELECT "teacherId",COALESCE(to_jsonb(t)->'mediaAssetIds','[]'::jsonb) FROM "ConversationTurn" t) r,
      jsonb_array_elements_text(r.refs) ref(id)
      WHERE NOT EXISTS (SELECT 1 FROM "MediaAsset" m WHERE m.id=ref.id AND m."teacherId"=r."teacherId")
      ON CONFLICT DO NOTHING;
    -- A duplicate can retain the same original; conservatively redact its chain.
    WITH RECURSIVE removed(id,"teacherId") AS (
      SELECT id,"teacherId" FROM restore_media UNION
      SELECT m.id,m."teacherId" FROM "MediaAsset" m JOIN removed d ON m."duplicateOf"=d.id AND m."teacherId"=d."teacherId"
    ) INSERT INTO restore_media SELECT m.id,m."teacherId",array_remove(ARRAY[m."originalPath"] ||
      ARRAY(SELECT jsonb_array_elements_text(COALESCE(to_jsonb(m)->'chunkPaths','[]'::jsonb))), '')
      FROM "MediaAsset" m JOIN removed d ON d.id=m.id AND d."teacherId"=m."teacherId" ON CONFLICT DO NOTHING;
    -- Original retention is separate from deleting teaching content. Preserve
    -- evidence IDs and recognized text; only the old file becomes unreadable.
    CREATE TEMP TABLE restore_originals (id text, "teacherId" text, paths text[], "deletedAt" timestamptz,
      PRIMARY KEY(id,"teacherId")) ON COMMIT DROP;
    WITH RECURSIVE removed(id,"teacherId","deletedAt") AS (
      SELECT r.id,r."teacherId",COALESCE(a."originalDeletedAtTs",r."originalDeletedAtTs",clock_timestamp())
        FROM "MediaAsset" r JOIN (SELECT a.* FROM restore_authority, jsonb_to_recordset(body->'MediaAsset')
          a(id text,"teacherId" text,"originalRetentionStatus" text,"originalDeletedAtTs" timestamptz)) a
          ON a.id=r.id AND a."teacherId"=r."teacherId"
        WHERE (a."originalRetentionStatus" IS DISTINCT FROM 'available' OR r."originalRetentionStatus" IS DISTINCT FROM 'available')
      UNION SELECT m.id,m."teacherId",d."deletedAt" FROM "MediaAsset" m JOIN removed d
        ON m."duplicateOf"=d.id AND m."teacherId"=d."teacherId"
    ) INSERT INTO restore_originals SELECT m.id,m."teacherId",array_remove(ARRAY[m."originalPath"] || m."chunkPaths", ''),min(d."deletedAt")
      FROM "MediaAsset" m JOIN removed d ON d.id=m.id AND d."teacherId"=m."teacherId"
      WHERE NOT EXISTS (SELECT 1 FROM restore_media x WHERE x.id=m.id AND x."teacherId"=m."teacherId")
      GROUP BY m.id,m."teacherId",m."originalPath",m."chunkPaths";
    CREATE TEMP TABLE restore_events ON COMMIT DROP AS SELECT r.id, r."teacherId" FROM "CaptureEvent" r
      WHERE r."redactedAtTs" IS NOT NULL OR EXISTS (SELECT 1 FROM "CaptureDeletionReceipt" d WHERE d."eventId"=r.id AND d."teacherId"=r."teacherId")
      OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(to_jsonb(r)->'mediaAssetIds','[]'::jsonb)) ref(id) JOIN restore_media m ON m.id=ref.id AND m."teacherId"=r."teacherId")
      OR NOT EXISTS (SELECT 1 FROM restore_authority, jsonb_to_recordset(body->'CaptureEvent') a(id text, "teacherId" text, "redactedAtTs" text, empty boolean)
        WHERE a.id=r.id AND a."teacherId"=r."teacherId" AND a."redactedAtTs" IS NULL)
      OR EXISTS (SELECT 1 FROM restore_authority, jsonb_to_recordset(body->'CaptureDeletionReceipt') d("eventId" text, "teacherId" text)
        WHERE d."eventId"=r.id AND d."teacherId"=r."teacherId");
    -- A formal-record deletion may erase the shared source transcript while
    -- leaving unrelated sibling candidates reviewable. Preserve that narrower
    -- state during restore rather than tombstoning every candidate in the event.
    CREATE TEMP TABLE restore_event_text ON COMMIT DROP AS SELECT r.id, r."teacherId" FROM "CaptureEvent" r
      WHERE r."rawText" IS NOT NULL AND (r.id,r."teacherId") NOT IN (SELECT id,"teacherId" FROM restore_events)
      AND EXISTS (SELECT 1 FROM restore_authority, jsonb_to_recordset(body->'CaptureEvent') a(id text, "teacherId" text, empty boolean)
        WHERE a.id=r.id AND a."teacherId"=r."teacherId" AND a.empty);
    CREATE TEMP TABLE restore_candidates ON COMMIT DROP AS SELECT r.id, r."teacherId" FROM "CaptureCandidate" r
      WHERE r."redactedAtTs" IS NOT NULL OR r."reviewStatus" IN ('rejected','superseded') OR (r."eventId",r."teacherId") IN (SELECT id,"teacherId" FROM restore_events)
      OR NOT EXISTS (SELECT 1 FROM restore_authority, jsonb_to_recordset(body->'CaptureCandidate') a(id text, "teacherId" text, "redactedAtTs" text, "reviewStatus" text, revision integer)
        WHERE a.id=r.id AND a."teacherId"=r."teacherId" AND a."redactedAtTs" IS NULL AND a."reviewStatus" NOT IN ('rejected','superseded') AND a.revision=r.revision);
    CREATE TEMP TABLE restore_turns ON COMMIT DROP AS SELECT r.id, r."teacherId" FROM "ConversationTurn" r
      WHERE r."invalidatedAtTs" IS NOT NULL OR r."redactedAtTs" IS NOT NULL
      OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(to_jsonb(r)->'mediaAssetIds','[]'::jsonb)) ref(id) JOIN restore_media m ON m.id=ref.id AND m."teacherId"=r."teacherId")
      OR EXISTS (SELECT 1 FROM restore_media m WHERE m."teacherId"=r."teacherId" AND (r."audioFileRef"=m.id OR r."audioFileRef"=ANY(m.paths)))
      OR NOT EXISTS (SELECT 1 FROM restore_authority, jsonb_to_recordset(body->'ConversationTurn') a(id text, "teacherId" text, "invalidatedAtTs" text, "redactedAtTs" text)
        WHERE a.id=r.id AND a."teacherId"=r."teacherId" AND a."invalidatedAtTs" IS NULL AND a."redactedAtTs" IS NULL);
    CREATE TEMP TABLE restore_sources ON COMMIT DROP AS SELECT r.id, r."teacherId" FROM "StudentSourceRecord" r
      WHERE r."captureStatus"='deleted'
      OR (r."sourceEntityType"='CaptureEvent' AND (r."sourceEntityId",r."teacherId") IN (SELECT id,"teacherId" FROM restore_events))
      OR (r."sourceEntityType"='CaptureCandidate' AND (r."sourceEntityId",r."teacherId") IN (SELECT id,"teacherId" FROM restore_candidates))
      OR (r."sourceEntityType"='ConversationTurn' AND (r."sourceEntityId",r."teacherId") IN (SELECT id,"teacherId" FROM restore_turns))
      OR (r."sourceEntityType"='MediaAsset' AND EXISTS (SELECT 1 FROM restore_media m WHERE m.id=r."sourceEntityId" AND m."teacherId"=r."teacherId"))
      OR NOT EXISTS (SELECT 1 FROM restore_authority, jsonb_to_recordset(body->'StudentSourceRecord') a(id text, "teacherId" text, "captureStatus" text, empty boolean)
        WHERE a.id=r.id AND a."teacherId"=r."teacherId" AND a."captureStatus"<>'deleted' AND (NOT a.empty OR r."rawText" IS NULL));
    CREATE TEMP TABLE restore_records ON COMMIT DROP AS SELECT r.id, r."teacherId",
      CASE WHEN a."reviewStatus"='superseded' OR r."reviewStatus"='superseded' THEN 'superseded' ELSE 'rejected' END AS status,
      COALESCE(a."redactedAtTs",r."redactedAtTs",(SELECT min(d."redactedAtTs") FROM restore_authority,
        jsonb_to_recordset(body->'StudentRecordDeletionReceipt') d("teacherId" text,"recordId" text,"redactedAtTs" timestamptz)
        WHERE d."teacherId"=r."teacherId" AND d."recordId"=r.id),transaction_timestamp()) AS "redactedAtTs"
      FROM "StudentRecord" r LEFT JOIN (SELECT a.* FROM restore_authority,
        jsonb_to_recordset(body->'StudentRecord') a(id text, "teacherId" text, "reviewStatus" text, "updatedAtTs" timestamptz,"redactedAtTs" timestamptz)) a
        ON a.id=r.id AND a."teacherId"=r."teacherId"
      WHERE a.id IS NULL OR a."redactedAtTs" IS NOT NULL OR r."redactedAtTs" IS NOT NULL
        OR EXISTS (SELECT 1 FROM restore_authority, jsonb_to_recordset(body->'StudentRecordDeletionReceipt') d("teacherId" text,"recordId" text)
          WHERE d."teacherId"=r."teacherId" AND d."recordId"=r.id)
        OR a."reviewStatus" IN ('rejected','superseded') OR r."reviewStatus" IN ('rejected','superseded')
        OR a."updatedAtTs" IS DISTINCT FROM r."updatedAtTs" OR (r."sourceRecordId",r."teacherId") IN (SELECT id,"teacherId" FROM restore_sources);
    INSERT INTO restore_affected SELECT "teacherId" FROM restore_events UNION SELECT "teacherId" FROM restore_event_text UNION SELECT "teacherId" FROM restore_candidates
      UNION SELECT "teacherId" FROM restore_turns UNION SELECT "teacherId" FROM restore_sources UNION SELECT "teacherId" FROM restore_records
      UNION SELECT "teacherId" FROM restore_media;
    DO $derived$ DECLARE t text; has_rows boolean; BEGIN
      FOR t IN SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='teacherId'
        AND table_name <> ALL(ARRAY[${REPLAY_SAFE_TABLES.map(quoteLiteral).join(',')}]) LOOP
          EXECUTE format('SELECT EXISTS(SELECT 1 FROM public.%I r JOIN restore_affected a ON a."teacherId"=r."teacherId")', t) INTO has_rows;
          IF has_rows THEN RAISE EXCEPTION 'SAFETY_BLOCK: 删除影响的派生内容尚无可证明重放规则 (%)', t; END IF;
      END LOOP;
      IF EXISTS (SELECT 1 FROM "ConversationTurn" r JOIN restore_affected a ON a."teacherId"=r."teacherId"
        WHERE (r.id,r."teacherId") NOT IN (SELECT id,"teacherId" FROM restore_turns)) THEN
        RAISE EXCEPTION 'SAFETY_BLOCK: 其他对话轮次无法证明不含删除来源';
      END IF;
      IF EXISTS (SELECT 1 FROM "MediaAsset" r JOIN restore_affected a ON a."teacherId"=r."teacherId"
        WHERE NOT EXISTS (SELECT 1 FROM restore_media m WHERE m.id=r.id AND m."teacherId"=r."teacherId") AND
        ((r."sourceEntityType"='CaptureEvent' AND (r."sourceEntityId",r."teacherId") IN (SELECT id,"teacherId" FROM restore_events)) OR
         (r."sourceEntityType"='ConversationTurn' AND (r."sourceEntityId",r."teacherId") IN (SELECT id,"teacherId" FROM restore_turns)) OR
         r."transcriptionText" IS NOT NULL OR r."ocrText" IS NOT NULL OR r."ocrLayoutBlocks" IS NOT NULL)) THEN
        RAISE EXCEPTION 'SAFETY_BLOCK: 其他媒体派生内容无法证明不含删除来源';
      END IF;
    END $derived$;
    ${derivedPrivacyReplaySql()}
    ${teachingContentPrivacyReplaySql()}
    ${i2PrivacyReplaySql()}
    UPDATE "MediaAsset" r SET "orphanStatus"='redacted', "orphanMarkedAtTs"=COALESCE("orphanMarkedAtTs",clock_timestamp()),
      "originalPath"='', "originalRetentionStatus"='deleting', "originalDeletedAtTs"=NULL,
      "sourceEntityType"=NULL, "sourceEntityId"=NULL, "duplicateOf"=NULL,
      "transcriptionText"=NULL, "transcriptionConfidence"=NULL, "transcriptionJobId"=NULL, "transcriptionStatus"='none',
      "ocrText"=NULL, "ocrConfidence"=NULL, "ocrLayoutBlocks"=NULL, "ocrJobId"=NULL, "ocrStatus"='none',
      "scanJobId"=NULL, "scanThreatName"=NULL WHERE EXISTS (SELECT 1 FROM restore_media m WHERE m.id=r.id AND m."teacherId"=r."teacherId");
    UPDATE "CaptureEvent" SET "rawText"=NULL, "redactedAtTs"=COALESCE("redactedAtTs", clock_timestamp()) WHERE (id,"teacherId") IN (SELECT id,"teacherId" FROM restore_events);
    UPDATE "CaptureEvent" SET "rawText"=NULL WHERE (id,"teacherId") IN (SELECT id,"teacherId" FROM restore_event_text);
    UPDATE "CaptureCandidate" SET payload=NULL, "originalPayload"=NULL, "redactedAtTs"=COALESCE("redactedAtTs", clock_timestamp()), "updatedAtTs"=clock_timestamp()
      WHERE (id,"teacherId") IN (SELECT id,"teacherId" FROM restore_candidates);
    UPDATE "CaptureTask" SET status='cancelled', retryable=false, "lastErrorCode"=NULL, "updatedAtTs"=clock_timestamp()
      WHERE ("eventId","teacherId") IN (SELECT id,"teacherId" FROM restore_events UNION SELECT id,"teacherId" FROM restore_event_text);
    UPDATE "StudentSourceRecord" SET "rawText"=NULL, "contentHash"=NULL, "captureStatus"='deleted', "updatedAtTs"=clock_timestamp() WHERE (id,"teacherId") IN (SELECT id,"teacherId" FROM restore_sources);
    UPDATE "StudentSourceRecord" r SET "sourceEntityId"=NULL WHERE "sourceEntityType"='MediaAsset'
      AND EXISTS (SELECT 1 FROM restore_media m WHERE m.id=r."sourceEntityId" AND m."teacherId"=r."teacherId");
    UPDATE "StudentRecord" r SET summary='[已移除]', "structuredData"=NULL, "reviewStatus"=d.status, visibility='internal_only',
      "redactedAtTs"=d."redactedAtTs", "updatedAtTs"=clock_timestamp()
      FROM restore_records d WHERE r.id=d.id AND r."teacherId"=d."teacherId";
    DELETE FROM "AssessmentDetail" WHERE ("studentRecordId","teacherId") IN (SELECT id,"teacherId" FROM restore_records);
    DELETE FROM "CommunicationDetail" WHERE ("studentRecordId","teacherId") IN (SELECT id,"teacherId" FROM restore_records);
    UPDATE "ConversationTurn" SET content='[已移除]', "toolCalls"=NULL, "toolResults"=NULL, "audioFileRef"=NULL,
      "invalidatedAtTs"=COALESCE("invalidatedAtTs",clock_timestamp()), "redactedAtTs"=COALESCE("redactedAtTs",clock_timestamp()) WHERE (id,"teacherId") IN (SELECT id,"teacherId" FROM restore_turns);
    DO $media$ DECLARE t text; ids text; BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='MediaAsset' AND column_name='chunkPaths') THEN
        UPDATE "MediaAsset" r SET "chunkPaths"=ARRAY[]::text[] WHERE EXISTS
          (SELECT 1 FROM restore_media m WHERE m.id=r.id AND m."teacherId"=r."teacherId");
      END IF;
      FOREACH t IN ARRAY ARRAY['CaptureEvent','ConversationTurn'] LOOP
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name=t AND column_name='mediaAssetIds') THEN
          ids := CASE WHEN t='CaptureEvent' THEN 'restore_events' ELSE 'restore_turns' END;
          EXECUTE format('UPDATE public.%I SET "mediaAssetIds"=ARRAY[]::text[] WHERE (id,"teacherId") IN (SELECT id,"teacherId" FROM %I)', t, ids);
        END IF;
      END LOOP;
    END $media$;
    -- A DB-only restore cannot prove restored storage has been purged. Keep an
    -- unreadable retry tombstone until the retention worker verifies its prefix.
    UPDATE "MediaAsset" r SET "originalRetentionStatus"='deleting',"originalDeletedAtTs"=NULL,
      "originalPath"='',"chunkPaths"=ARRAY[]::text[] FROM restore_originals d WHERE r.id=d.id AND r."teacherId"=d."teacherId";
    UPDATE "ConversationTurn" r SET "audioFileRef"=NULL WHERE EXISTS (SELECT 1 FROM restore_originals d
      WHERE d."teacherId"=r."teacherId" AND (r."audioFileRef"=d.id OR r."audioFileRef"=ANY(d.paths)));
    -- A summary may contain deleted material without a structured source link.
    UPDATE "Conversation" SET summary=NULL WHERE "teacherId" IN (SELECT "teacherId" FROM restore_affected);
    UPDATE "TeacherRegistry" r SET status=a.status FROM restore_accounts a WHERE a.id=r.id;
    CREATE TEMP TABLE restore_admins ON COMMIT DROP AS SELECT a.* FROM restore_authority,
      jsonb_to_recordset(body->'admins') a(id text,email text,status text,role text,"tokenVersion" integer,"credentialFingerprint" text);
    -- Privilege and session revocations must survive a business DB rollback.
    -- Changed credentials require a fresh trusted auth restore, never old hashes.
    DO $admin$ BEGIN
      IF ${quoteLiteral(authority.database)}='teacher_platform' THEN
        IF EXISTS (SELECT 1 FROM restore_admins) AND NOT EXISTS
          (SELECT 1 FROM restore_admins WHERE role='platform_owner' AND status='active') THEN
          RAISE EXCEPTION 'SAFETY_BLOCK: 当前管理员权威源缺少有效负责人';
        END IF;
        IF EXISTS (SELECT 1 FROM "AdminAccount" r JOIN restore_admins a ON a.id=r.id
          WHERE r.email IS DISTINCT FROM a.email OR md5(r."passwordHash") IS DISTINCT FROM a."credentialFingerprint") THEN
          RAISE EXCEPTION 'SAFETY_BLOCK: 管理员凭据已变化，旧备份不能恢复为可登录身份';
        END IF;
        DELETE FROM "AdminAccount" r WHERE NOT EXISTS (SELECT 1 FROM restore_admins a WHERE a.id=r.id);
        UPDATE "AdminAccount" r SET role=a.role,status=a.status,"tokenVersion"=GREATEST(r."tokenVersion",a."tokenVersion")+1,
          "updatedAtTs"=clock_timestamp() FROM restore_admins a WHERE a.id=r.id;
        IF EXISTS (SELECT 1 FROM restore_admins WHERE role='platform_owner' AND status='active')
          AND NOT EXISTS (SELECT 1 FROM "AdminAccount" WHERE role='platform_owner' AND status='active') THEN
          RAISE EXCEPTION 'SAFETY_BLOCK: 备份缺少当前负责人，需要可信管理员身份恢复';
        END IF;
      ELSE
        DELETE FROM "AdminAccount";
      END IF;
    END $admin$;
    -- Never resurrect sessions, revoked invitations or external login credentials.
    DELETE FROM "SessionStore"; DELETE FROM "TeacherInvitation"; DELETE FROM "ChannelIdentity"; DELETE FROM "AdminInvitation";
    SELECT jsonb_build_object('privacyReplayed', true, 'authorityCapturedAt', ${quoteLiteral(authority.capturedAt)},
      'eventsRedacted',(SELECT count(*) FROM restore_events), 'candidatesRedacted',(SELECT count(*) FROM restore_candidates),
      'sourcesRedacted',(SELECT count(*) FROM restore_sources), 'recordsInvalidated',(SELECT count(*) FROM restore_records),
      'mediaRedacted',(SELECT count(*) FROM "MediaAsset" r WHERE EXISTS (SELECT 1 FROM restore_media m WHERE m.id=r.id AND m."teacherId"=r."teacherId")),
      'originalsHidden',(SELECT count(*) FROM restore_originals),
      'turnsRedacted',(SELECT count(*) FROM restore_turns), 'affectedTeachers',(SELECT count(*) FROM restore_affected));
    COMMIT;`;
  return jsonQuery(restoredUrl, target, sql);
}

/** A live revocation while replay runs invalidates the result. The CLI keeps
 * the target quarantined on either outcome; cutover needs another fresh check. */
export function verifyAdminAuthorityUnchanged(before, after) {
  const normalize = authority => {
    if (!Array.isArray(authority?.admins)) throw new Error('SAFETY_BLOCK: 缺少当前管理员权威信息');
    return JSON.stringify(authority.admins.map(row => [row.id, row.email, row.status, row.role, row.tokenVersion, row.credentialFingerprint])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'en')));
  };
  if (normalize(before) !== normalize(after)) throw new Error('SAFETY_BLOCK: 恢复期间管理员身份已变化，目标保持隔离，请重新恢复');
}

/** Account deletion, disabling and database reassignment during replay must not
 * be rolled back by a previously captured restore snapshot. */
export function verifyAccountAuthorityUnchanged(before, after) {
  const normalize=authority=>{
    if(!Array.isArray(authority?.accounts))throw new Error('SAFETY_BLOCK: 缺少当前教师账号权威信息');
    return JSON.stringify(authority.accounts.map(row=>[row.id,row.status,row.databaseName])
      .sort((a,b)=>String(a[0]).localeCompare(String(b[0]),'en')));
  };
  if(normalize(before)!==normalize(after))throw new Error('SAFETY_BLOCK: 恢复期间教师账号身份已变化，目标保持隔离，请重新恢复');
}
