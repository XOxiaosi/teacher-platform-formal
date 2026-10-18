/** A quarantine restore may preserve only teaching content whose exact current
 * authoritative version still exists. Deleted/changed content fails closed;
 * no ciphertext is decrypted and no old collaborator consent is revived. */
export const CONTENT_RESTORE_TABLES = ['TeachingContentDocument', 'TeachingContentVersion', 'TeachingContentOriginal', 'TeachingContentReceipt'];
export const CONTENT_RESTORE_AUTHORITY_COLUMNS = Object.fromEntries(CONTENT_RESTORE_TABLES.map(table =>
  [table, `id,"teacherId",md5(to_jsonb("${table}")::text) AS fingerprint`]));

export function teachingContentPrivacyReplaySql() {
  return `DO $content$ BEGIN ${CONTENT_RESTORE_TABLES.map(table => `
    IF EXISTS (SELECT 1 FROM "${table}" r WHERE NOT EXISTS (
      SELECT 1 FROM restore_authority, jsonb_to_recordset(body->'${table}') a(id text,"teacherId" text,fingerprint text)
      WHERE a.id=r.id AND a."teacherId"=r."teacherId" AND a.fingerprint=md5(to_jsonb(r)::text))) THEN
      RAISE EXCEPTION 'SAFETY_BLOCK: ${table} 当前版本已变化或已删除，禁止恢复旧教学内容'; END IF;`).join('\n')}
    END $content$;
    -- Grants are consent, not historical business evidence. Reauthorize only
    -- after the recovered workspace is adopted by its current owner.
    DELETE FROM "TeachingContentGrant";`;
}
