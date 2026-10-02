/** Isolated shared-DB rollback must not restore revoked administrator authority. */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dumpOneDatabase } from '../scripts/db-backup.mjs';
import { loadPrivacyAuthority, replayPrivacyAuthority, verifyAdminAuthorityUnchanged } from '../lib/restore-privacy.mjs';
import { psqlMaintenance, psqlQuery, quoteIdentifier, quoteLiteral, run, withDatabase } from '../lib/pg-utils.mjs';

if (!process.env.TEACHER_PLATFORM_ISOLATED_TEST_HARNESS?.startsWith('teacher-platform-pg17:')) throw new Error('Synthetic PostgreSQL harness required');
const url = new URL(process.env.DATABASE_URL);
const maintenance = withDatabase(url, 'postgres');
const suffix = randomBytes(5).toString('hex');
const owner = `restore_owner_${suffix}`, operator = `restore_operator_${suffix}`, invitation = `restore_invite_${suffix}`;
const root = join(process.env.BACKUP_ROOT, 'admin-authority');
const dump = 'teacher_platform_20261002-000005.dump';
const targets = [];
const q = sql => psqlQuery(url, 'teacher_platform', sql);
const restoreScript = fileURLToPath(new URL('../scripts/db-restore.mjs', import.meta.url));
const restore = target => run(process.execPath, [restoreScript, '--database', 'teacher_platform', '--from', dump, '--target', target], {
  env: { ...process.env, BACKUP_ROOT: root, RESTORE_PRIVACY_AUTHORITY_URL: url.toString() },
});

before(async () => {
  await mkdir(join(root, 'daily'), { recursive: true });
  q(`INSERT INTO "AdminAccount" (id,email,"passwordHash",role,status,"updatedAtTs") VALUES
    (${quoteLiteral(owner)},${quoteLiteral(owner + '@example.invalid')},'synthetic-owner-hash','platform_owner','active',now()),
    (${quoteLiteral(operator)},${quoteLiteral(operator + '@example.invalid')},'synthetic-operator-hash','platform_owner','active',now());
    INSERT INTO "AdminInvitation" (id,email,"tokenHash",role,"createdByEmail","expiresAtTs","updatedAtTs") VALUES
    (${quoteLiteral(invitation)},'synthetic-invite@example.invalid',${quoteLiteral(invitation)},'platform_owner','synthetic-owner@example.invalid',now()+interval '1 day',now());`);
  const entry = await dumpOneDatabase(url, 'teacher_platform', 'admin-authority', join(root, 'daily', dump));
  assert.equal(entry.status, 'ok', entry.error);
  await writeFile(join(root, 'daily', 'MANIFEST-20261002T000005.json'), JSON.stringify({ databases: [{ ...entry, file: dump }] }));
  q(`UPDATE "AdminAccount" SET role='operations_admin',"tokenVersion"=4 WHERE id=${quoteLiteral(operator)};
    UPDATE "AdminInvitation" SET status='revoked' WHERE id=${quoteLiteral(invitation)};`);
});

after(() => {
  for (const target of targets) {
    psqlMaintenance(maintenance, `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=${quoteLiteral(target)} AND pid<>pg_backend_pid()`);
    psqlMaintenance(maintenance, `DROP DATABASE IF EXISTS ${quoteIdentifier(target)}`);
  }
  q(`DELETE FROM "AdminInvitation" WHERE id=${quoteLiteral(invitation)};
    DELETE FROM "AdminAccount" WHERE id IN (${quoteLiteral(owner)},${quoteLiteral(operator)});`);
});

test('backup then revoke: live role wins, all old session versions and invitations stay revoked', () => {
  const target = `teacher_platform_restore_admin${suffix}`; targets.push(target);
  const result = restore(target);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /"readyForCutover":false/);
  psqlMaintenance(maintenance, `ALTER DATABASE ${quoteIdentifier(target)} ALLOW_CONNECTIONS true`);
  assert.equal(psqlQuery(url, target, `SELECT role='operations_admin' AND "tokenVersion"=5 FROM "AdminAccount" WHERE id=${quoteLiteral(operator)}`)[0], 't');
  assert.equal(psqlQuery(url, target, `SELECT role='platform_owner' AND "tokenVersion"=1 FROM "AdminAccount" WHERE id=${quoteLiteral(owner)}`)[0], 't');
  assert.equal(psqlQuery(url, target, 'SELECT count(*) FROM "AdminInvitation"')[0], '0');
  assert.equal(q(`SELECT role='operations_admin' AND "tokenVersion"=4 FROM "AdminAccount" WHERE id=${quoteLiteral(operator)}`)[0], 't', 'live auth remains unchanged');
});

test('changed credentials never roll back to an old usable password', () => {
  q(`UPDATE "AdminAccount" SET "passwordHash"='new-synthetic-hash' WHERE id=${quoteLiteral(operator)}`);
  const target = `teacher_platform_restore_changed${suffix}`; targets.push(target);
  const result = restore(target);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /SAFETY_BLOCK.*管理员凭据已变化/);
  assert.equal(psqlMaintenance(maintenance, `SELECT datallowconn FROM pg_database WHERE datname=${quoteLiteral(target)}`)[0], 'f');
});

test('revocation between authority read and replay is caught by the post-replay check', () => {
  q(`UPDATE "AdminAccount" SET "passwordHash"='synthetic-operator-hash' WHERE id=${quoteLiteral(operator)}`);
  const target = `teacher_platform_restore_admin${suffix}`;
  const restoredUrl = withDatabase(url, target);
  const read = () => loadPrivacyAuthority({ database: 'teacher_platform', restoredUrl, target,
    environment: { ...process.env, RESTORE_PRIVACY_AUTHORITY_URL: url.toString() } });
  const before = read();
  q(`UPDATE "AdminAccount" SET status='disabled',"tokenVersion"=5 WHERE id=${quoteLiteral(operator)}`);
  replayPrivacyAuthority(restoredUrl, target, before);
  assert.throws(() => verifyAdminAuthorityUnchanged(before, read()), /SAFETY_BLOCK.*管理员身份已变化/);
});

test('nonempty live administrator registry without an owner cannot restore as valid', () => {
  q(`UPDATE "AdminAccount" SET status='disabled',"tokenVersion"=1 WHERE id=${quoteLiteral(owner)}`);
  const target = `teacher_platform_restore_noowner${suffix}`; targets.push(target);
  const result = restore(target);
  assert.notEqual(result.status, 0); assert.match(result.stderr, /SAFETY_BLOCK.*缺少有效负责人/);
  assert.equal(psqlMaintenance(maintenance, `SELECT datallowconn FROM pg_database WHERE datname=${quoteLiteral(target)}`)[0], 'f');
});
