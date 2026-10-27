import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {dumpOneDatabase} from '../scripts/db-backup.mjs';
import {verifyAccountAuthorityUnchanged} from '../lib/restore-privacy.mjs';
import {psqlMaintenance,psqlQuery,quoteIdentifier,quoteLiteral,withDatabase} from '../lib/pg-utils.mjs';

if(!process.env.TEACHER_PLATFORM_ISOLATED_TEST_HARNESS?.startsWith('teacher-platform-pg17:'))throw new Error('Synthetic PostgreSQL harness required');
const url=new URL(process.env.DATABASE_URL),maintenance=withDatabase(url,'postgres');
const suffix=randomBytes(5).toString('hex'),teacher=`account_race_${suffix}`,target=`teacher_platform_restore_acct${suffix}`;
const root=join(process.env.BACKUP_ROOT,`account-authority-${suffix}`),dump='teacher_platform_20261027-000001.dump';
const q=sql=>psqlQuery(url,'teacher_platform',sql);
const script=fileURLToPath(new URL('../scripts/db-restore.mjs',import.meta.url));
before(async()=>{
  q(`INSERT INTO "TeacherRegistry"(id,email,"passwordHash","displayName",status,"databaseName","updatedAtTs") VALUES
    (${quoteLiteral(teacher)},${quoteLiteral(teacher+'@example.invalid')},'synthetic','synthetic account race','active','teacher_platform',now());
    CREATE FUNCTION account_replay_delay() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF current_database() LIKE '%_restore_%' THEN PERFORM pg_sleep(1.5); END IF; RETURN NEW; END $$;
    CREATE TRIGGER account_replay_delay BEFORE UPDATE ON "TeacherRegistry" FOR EACH ROW EXECUTE FUNCTION account_replay_delay();`);
  await mkdir(join(root,'daily'),{recursive:true});
  const entry=await dumpOneDatabase(url,'teacher_platform','account-race',join(root,'daily',dump));
  assert.equal(entry.status,'ok',entry.error);
  await writeFile(join(root,'daily','MANIFEST-20261027T000001.json'),JSON.stringify({databases:[{...entry,file:dump}]}));
});
after(()=>{
  psqlMaintenance(maintenance,`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=${quoteLiteral(target)} AND pid<>pg_backend_pid()`);
  psqlMaintenance(maintenance,`DROP DATABASE IF EXISTS ${quoteIdentifier(target)}`);
  q(`DROP TRIGGER IF EXISTS account_replay_delay ON "TeacherRegistry";DROP FUNCTION IF EXISTS account_replay_delay();DELETE FROM "TeacherRegistry" WHERE id=${quoteLiteral(teacher)}`);
});
test('account identity comparison catches deletion, disabling and database reassignment while ignoring row order',()=>{
  const a={id:'a',status:'active',databaseName:'teacher_db_a'},b={id:'b',status:'disabled',databaseName:'teacher_db_b'};
  const original={accounts:[a,b]};
  assert.doesNotThrow(()=>verifyAccountAuthorityUnchanged(original,{accounts:[b,a]}));
  for(const accounts of [[b],[{...a,status:'disabled'},b],[{...a,databaseName:'teacher_db_other'},b]])assert.throws(()=>verifyAccountAuthorityUnchanged(original,{accounts}),/SAFETY_BLOCK.*教师账号身份已变化/);
});
test('a live account disable during actual restored SQL replay makes the CLI fail and leaves target quarantined',async()=>{
  const child=spawn(process.execPath,[script,'--database','teacher_platform','--from',dump,'--target',target],{
    env:{...process.env,BACKUP_ROOT:root,RESTORE_PRIVACY_AUTHORITY_URL:url.toString()},windowsHide:true,stdio:['ignore','pipe','pipe'],
  });
  let stdout='',stderr='',closed=false;
  child.stdout.on('data',chunk=>{stdout+=chunk.toString();});child.stderr.on('data',chunk=>{stderr+=chunk.toString();});
  const result=new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',code=>{closed=true;resolve(code);});});
  let observed=false;
  for(let n=0;n<300&&!closed;n++){
    if(psqlMaintenance(maintenance,`SELECT count(*) FROM pg_stat_activity WHERE datname=${quoteLiteral(target)} AND wait_event='PgSleep'`)[0]!=='0'){observed=true;break;}
    await new Promise(resolve=>setTimeout(resolve,30));
  }
  try{
    assert.equal(observed,true,`restore never entered delayed replay SQL: ${stderr}`);
    q(`UPDATE "TeacherRegistry" SET status='disabled',"updatedAtTs"=now() WHERE id=${quoteLiteral(teacher)}`);
    assert.notEqual(await result,0,stdout);
    assert.match(stderr,/SAFETY_BLOCK.*教师账号身份已变化/);
    assert.equal(psqlMaintenance(maintenance,`SELECT datallowconn FROM pg_database WHERE datname=${quoteLiteral(target)}`)[0],'f');
    assert.equal(q(`SELECT status FROM "TeacherRegistry" WHERE id=${quoteLiteral(teacher)}`)[0],'disabled');
  } finally {if(!closed){child.kill();await result;}}
});
