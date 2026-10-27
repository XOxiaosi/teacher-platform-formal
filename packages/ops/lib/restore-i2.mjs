/** External assessment authorization is live consent. A restored snapshot must
 * match the current authority, and still requires online authorization again. */
import { createHash } from 'node:crypto';
export const I2_RESTORE_TABLES = ['I2AssessmentPackage', 'I2AssessmentAttempt', 'I2AssessmentOperation'];
export const I2_RESTORE_AUTHORITY_COLUMNS = Object.fromEntries(I2_RESTORE_TABLES.map(table =>
  [table, `id,"teacherId",md5(to_jsonb("${table}")::text) AS fingerprint`]));

export function verifyI2AuthorityUnchanged(before,after) {
  const normalize = authority => JSON.stringify([...I2_RESTORE_TABLES,'I2AssessmentTransport','I2AssessmentRevocation'].map(table => {
    if (!Array.isArray(authority?.[table])) throw new Error('SAFETY_BLOCK: 缺少当前I2权威信息');
    return [table,[...authority[table]].sort((a,b) => a.id.localeCompare(b.id,'en'))];
  }));
  if (normalize(before)!==normalize(after)) throw new Error('SAFETY_BLOCK: 恢复期间I2身份/撤销/资料状态已变化，目标保持隔离，请重新恢复');
}

export function i2PrivacyReplaySql() {
  return `DO $i2$ BEGIN ${I2_RESTORE_TABLES.map(table => `
    IF EXISTS (SELECT 1 FROM "${table}" r WHERE NOT EXISTS (
      SELECT 1 FROM restore_authority, jsonb_to_recordset(body->'${table}') a(id text,"teacherId" text,fingerprint text)
      WHERE a.id=r.id AND a."teacherId"=r."teacherId" AND a.fingerprint=md5(to_jsonb(r)::text))) THEN
      RAISE EXCEPTION 'SAFETY_BLOCK: ${table} 当前状态已变化或已删除，禁止恢复旧I2资料'; END IF;`).join('\n')}
    END $i2$;
    UPDATE "I2AssessmentPackage" SET "accessState"='unknown' WHERE "accessState"<>'revoked';
    -- Durable facts form a union: a lost live row must not erase a backup pin
    -- or revocation. A changed reservation is a conflict, never a reassignment.
    DO $pins$ BEGIN
      IF EXISTS(SELECT 1 FROM restore_authority,
        jsonb_populate_recordset(NULL::"I2AssessmentTransport",body->'I2AssessmentTransport') a
        JOIN "I2AssessmentTransport" r ON r."attemptKey"=a."attemptKey"
        WHERE body->>'database'='teacher_platform' AND (a.fingerprint<>r.fingerprint OR a."teacherId"<>r."teacherId")) THEN
        RAISE EXCEPTION 'SAFETY_BLOCK: I2 transport pin conflict'; END IF;
    END $pins$;
    DELETE FROM "I2AssessmentTransport" r WHERE NOT EXISTS(SELECT 1 FROM restore_authority WHERE body->>'database'='teacher_platform')
      OR NOT EXISTS(SELECT 1 FROM restore_accounts a WHERE a.id=r."teacherId" AND a.status IN ('active','disabled'));
    DELETE FROM "I2AssessmentRevocation" r WHERE NOT EXISTS(SELECT 1 FROM restore_authority WHERE body->>'database'='teacher_platform')
      OR NOT EXISTS(SELECT 1 FROM restore_accounts a WHERE a.id=r."teacherId" AND a.status IN ('active','disabled'));
    INSERT INTO "I2AssessmentTransport" SELECT r.* FROM restore_authority,
      jsonb_populate_recordset(NULL::"I2AssessmentTransport",body->'I2AssessmentTransport') r
      WHERE body->>'database'='teacher_platform' AND EXISTS (SELECT 1 FROM restore_accounts a WHERE a.id=r."teacherId" AND a.status IN ('active','disabled'))
      ON CONFLICT ("attemptKey") DO NOTHING;
    INSERT INTO "I2AssessmentRevocation" SELECT r.* FROM restore_authority,
      jsonb_populate_recordset(NULL::"I2AssessmentRevocation",body->'I2AssessmentRevocation') r
      WHERE body->>'database'='teacher_platform' AND EXISTS (SELECT 1 FROM restore_accounts a WHERE a.id=r."teacherId" AND a.status IN ('active','disabled'))
      ON CONFLICT ("teacherId","publicationKey","identityFingerprint") DO NOTHING;`;
}

/** These references deliberately have no Prisma FK, so package validation must
 * check the owner, exam kind and frozen version before allocating any new IDs. */
export function assertI2ImportDependencies(tables) {
  const packages = new Map((tables.I2AssessmentPackage ?? []).map(row => [row.id, row]));
  const documents = new Map((tables.TeachingContentDocument ?? []).map(row => [row.id, row]));
  for (const row of packages.values()) {
    if (!['pending','registered'].includes(row.state) || !['active','disabled'].includes(row.controlState)
      || !['available','withdrawn','quality-expired','revoked','unknown'].includes(row.accessState)) throw new Error('I2 状态无效');
    if (row.state === 'pending') {
      if (row.examId != null || row.documentVersion != null || row.registrationReceiptCiphertext != null) throw new Error('I2 待登记状态包含正式映射');
    } else {
      const exam = documents.get(row.examId);
      if (!exam || exam.teacherId !== row.teacherId || exam.kind !== 'exam' || exam.version !== row.documentVersion
        || !row.registrationReceiptCiphertext) throw new Error('I2 冻结试卷依赖缺失或版本不一致');
    }
  }
  for (const table of ['I2AssessmentAttempt','I2AssessmentOperation']) for (const row of tables[table] ?? []) {
    if (row.packageId == null && table === 'I2AssessmentAttempt') continue;
    const parent = packages.get(row.packageId);
    if (!parent || parent.teacherId !== row.teacherId) throw new Error('I2 回执的包依赖缺失或跨账号');
  }
}

export function restoredI2AccessState(row,tables) {
  if(row.accessState==='revoked') return 'revoked';
  const tombstones=tables.I2AssessmentRevocation??[];
  if(!tombstones.length) return 'unknown';
  const envelope=row.envelopeCiphertext,t=envelope?.teacherIdentityRef,items=row.packageCiphertext?.payload?.releaseSnapshot?.items;
  if(!t || !Array.isArray(items)) throw new Error('I2 撤销恢复缺少完整身份或发布依赖');
  const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const scope=digest([envelope.producer,envelope.receiverSystem,t.ownerId,t.teacherId,t.mappingRevision]);
  const ordered=v=>Array.isArray(v)?v.map(ordered):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,x])=>[k,ordered(x)])):v;
  return items.some(item=>tombstones.some(stone=>stone.identityFingerprint===scope&&stone.publicationKey===digest(ordered(item.questionPublicationRef))))?'revoked':'unknown';
}
