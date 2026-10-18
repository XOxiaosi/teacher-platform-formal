/** Explicit replay for mutable copies of teaching evidence. The current
 * authority's encrypted tombstones replace stale copies; no decryption or
 * provider call occurs here. Historical saved reports require exact identity
 * with the current authority and retain their original evidence (PRODUCT F08). */
export const DERIVED_AUTHORITY_COLUMNS = {
  ChangeLog: 'id,"teacherId",module,action,"targetType","targetId",before,after,diff',
  WebMutationReceipt: 'id,"teacherId","clientRequestId",fingerprint,ciphertext',
  FeedbackDraftTask: 'id,"teacherId","studentId","clientRequestId","requestFingerprint",status,version,"attemptCount",retryable,"requestCiphertext","draftCiphertext","generationCiphertext","errorCiphertext","savedFeedbackId","resultFeedbackId","updatedAtTs"',
  FeedbackDraftAttempt: 'id,"teacherId","taskId","clientRequestId","requestFingerprint",status,"modelCallStartedAtTs","modelCallEndedAtTs","resultCiphertext","errorCiphertext","updatedAtTs"',
  ...Object.fromEntries(['ParentFeedback', 'FeedbackContextSnapshot', 'FeedbackEvidence'].map(table =>
    [table, `id,"teacherId",md5(to_jsonb("${table}")::text) AS fingerprint`])),
};

export const DERIVED_REPLAY_TABLES = Object.keys(DERIVED_AUTHORITY_COLUMNS);

export function derivedPrivacyReplaySql() {
  const currentRows = table => `(SELECT a.* FROM restore_authority,
    jsonb_populate_recordset(NULL::"${table}",body->'${table}') a)`;
  const checks = [
    ['WebMutationReceipt', 'a."clientRequestId"=r."clientRequestId" AND a.fingerprint=r.fingerprint'],
    ['FeedbackDraftTask', 'a."studentId"=r."studentId" AND a."clientRequestId"=r."clientRequestId" AND a."requestFingerprint"=r."requestFingerprint"'],
    ['FeedbackDraftAttempt', 'a."taskId"=r."taskId" AND a."clientRequestId"=r."clientRequestId" AND a."requestFingerprint"=r."requestFingerprint"'],
  ].map(([table, identity]) => `IF EXISTS (SELECT 1 FROM "${table}" r
    WHERE NOT EXISTS (SELECT 1 FROM ${currentRows(table)} a WHERE a.id=r.id AND a."teacherId"=r."teacherId" AND ${identity})) THEN
      RAISE EXCEPTION 'SAFETY_BLOCK: ${table} 缺少同身份当前权威副本'; END IF;`).join('\n');
  const historical = ['ParentFeedback', 'FeedbackContextSnapshot', 'FeedbackEvidence'].map(table => `
    IF EXISTS (SELECT 1 FROM "${table}" r
      WHERE NOT EXISTS (SELECT 1 FROM restore_authority, jsonb_to_recordset(body->'${table}')
        a(id text,"teacherId" text,fingerprint text)
        WHERE a.id=r.id AND a."teacherId"=r."teacherId" AND a.fingerprint=md5(to_jsonb(r)::text))) THEN
      RAISE EXCEPTION 'SAFETY_BLOCK: ${table} 历史报告已变化，需要可信版本核对'; END IF;`).join('\n');
  return `
    DO $copies$ BEGIN ${checks} ${historical}
      IF EXISTS (SELECT 1 FROM "ChangeLog" r
        JOIN ${currentRows('ChangeLog')} a ON a.id=r.id AND a."teacherId"=r."teacherId"
        WHERE (a.module,a.action,a."targetType",a."targetId") IS DISTINCT FROM (r.module,r.action,r."targetType",r."targetId")) THEN
        RAISE EXCEPTION 'SAFETY_BLOCK: ChangeLog 身份已变化'; END IF;
    END $copies$;
    -- Derived objects can be deleted independently of their sources. Inspect
    -- every restored derived row, even when restore_affected is empty.
    -- Missing audit rows have no authoritative body; keep only old metadata.
    UPDATE "ChangeLog" r SET before=NULL,after=NULL,diff=NULL
      WHERE NOT EXISTS
        (SELECT 1 FROM ${currentRows('ChangeLog')} a WHERE a.id=r.id AND a."teacherId"=r."teacherId");
    UPDATE "ChangeLog" r SET before=a.before,after=a.after,diff=a.diff FROM ${currentRows('ChangeLog')} a
      WHERE r.id=a.id AND r."teacherId"=a."teacherId";
    UPDATE "WebMutationReceipt" r SET ciphertext=a.ciphertext FROM ${currentRows('WebMutationReceipt')} a
      WHERE r.id=a.id AND r."teacherId"=a."teacherId";
    UPDATE "FeedbackDraftTask" r SET status=CASE WHEN a.status='running' THEN 'uncertain' ELSE a.status END,
      version=GREATEST(r.version,a.version)+1,"attemptCount"=a."attemptCount",retryable=false,
      "requestCiphertext"=a."requestCiphertext","draftCiphertext"=a."draftCiphertext",
      "generationCiphertext"=a."generationCiphertext","errorCiphertext"=a."errorCiphertext",
      "savedFeedbackId"=a."savedFeedbackId","resultFeedbackId"=a."resultFeedbackId","updatedAtTs"=clock_timestamp()
      FROM ${currentRows('FeedbackDraftTask')} a WHERE r.id=a.id AND r."teacherId"=a."teacherId";
    UPDATE "FeedbackDraftAttempt" r SET status=CASE WHEN a.status='running' THEN 'uncertain' ELSE a.status END,
      "modelCallStartedAtTs"=a."modelCallStartedAtTs","modelCallEndedAtTs"=a."modelCallEndedAtTs",
      "resultCiphertext"=a."resultCiphertext","errorCiphertext"=a."errorCiphertext","updatedAtTs"=clock_timestamp()
      FROM ${currentRows('FeedbackDraftAttempt')} a WHERE r.id=a.id AND r."teacherId"=a."teacherId";
  `;
}
