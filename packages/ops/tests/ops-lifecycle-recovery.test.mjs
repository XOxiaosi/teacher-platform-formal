import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import {appendFile,mkdtemp,mkdir,open,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,join,resolve} from 'node:path';
import {preflight,main,readPreparedEvidence,sha256File,appendRegistryLog,cleanupMediaEvidence} from '../scripts/deactivate-teacher.mjs';
import {assertFileSha256} from '../scripts/db-restore.mjs';
import {psqlMaintenance,psqlQuery,quoteIdentifier,quoteLiteral,runMigrateDeploy,withDatabase} from '../lib/pg-utils.mjs';

if(!process.env.TEACHER_PLATFORM_ISOLATED_TEST_HARNESS?.startsWith('teacher-platform-pg17:'))throw new Error('Synthetic PostgreSQL harness required');
const url=new URL(process.env.DATABASE_URL),maintenance=withDatabase(url,'postgres');
const suffix=randomBytes(5).toString('hex'),teacher=`lifecycle_${suffix}`,database=`teacher_db_lifecycle_${suffix}`;
const q=sql=>psqlQuery(url,'teacher_platform',sql);
let root;
before(async()=>{
  root=await mkdtemp(join(tmpdir(),'ops-lifecycle-'));
  psqlMaintenance(maintenance,`CREATE DATABASE ${quoteIdentifier(database)}`);
  runMigrateDeploy(withDatabase(url,database));
  q(`INSERT INTO "TeacherRegistry" (id,email,"passwordHash","displayName",status,"databaseName","updatedAtTs") VALUES
    (${quoteLiteral(teacher)},${quoteLiteral(teacher+'@example.invalid')},'synthetic-hash','synthetic lifecycle','active',${quoteLiteral(database)},now())`);
  psqlQuery(url,database,`INSERT INTO "Student"(id,"teacherId",name,grade,"updatedAtTs") VALUES ('lifecycle_student',${quoteLiteral(teacher)},'synthetic student','synthetic',now())`);
});
after(async()=>{
  q(`DROP TRIGGER IF EXISTS lifecycle_fail_registry ON "TeacherRegistry";DROP FUNCTION IF EXISTS lifecycle_fail_registry();
    DELETE FROM "SessionStore" WHERE "teacherId"=${quoteLiteral(teacher)};
    DELETE FROM "TeacherRegistry" WHERE id=${quoteLiteral(teacher)};`);
  psqlMaintenance(maintenance,`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=${quoteLiteral(database)} AND pid<>pg_backend_pid()`);
  psqlMaintenance(maintenance,`DROP DATABASE IF EXISTS ${quoteIdentifier(database)}`);
  assert.ok(basename(root).startsWith('ops-lifecycle-')&&resolve(root).startsWith(resolve(tmpdir())));
  await rm(root,{recursive:true,force:true});
});
test('existing teacher DB table failures are never interpreted as zero unresolved work',()=>{
  for(const table of ['PendingAction','AgentExecution']){
    const hidden=`LifecycleHidden${table}`;
    psqlQuery(url,database,`ALTER TABLE ${quoteIdentifier(table)} RENAME TO ${quoteIdentifier(hidden)}`);
    try{assert.throws(()=>preflight(url,database,teacher));}
    finally{psqlQuery(url,database,`ALTER TABLE ${quoteIdentifier(hidden)} RENAME TO ${quoteIdentifier(table)}`);}
  }
  const missing=`teacher_db_missing_${suffix}`;
  assert.equal(psqlMaintenance(maintenance,`SELECT count(*) FROM pg_database WHERE datname=${quoteLiteral(missing)}`)[0],'0');
  const absent=preflight(url,missing,teacher);
  assert.equal(absent.pendingActions,0);assert.equal(absent.runningExecutions,0);
});
test('DROP followed by registry SQL failure resumes with the same verified teacher evidence and never recreates the DB',async t=>{
  q(`CREATE FUNCTION lifecycle_fail_registry() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF OLD.id=${quoteLiteral(teacher)} THEN RAISE EXCEPTION 'synthetic registry deletion failure'; END IF;RETURN OLD;END $$;
    CREATE TRIGGER lifecycle_fail_registry BEFORE DELETE ON "TeacherRegistry" FOR EACH ROW EXECUTE FUNCTION lifecycle_fail_registry()`);
  const oldArgv=process.argv,oldRoot=process.env.BACKUP_ROOT;
  process.argv=['node','deactivate-teacher.mjs','--teacher-id',teacher,'--confirm','--maintenance-window'];process.env.BACKUP_ROOT=root;
  try {
    await assert.rejects(()=>main(),/synthetic registry deletion failure/);
    assert.equal(q(`SELECT status FROM "TeacherRegistry" WHERE id=${quoteLiteral(teacher)}`)[0],'deactivating');
    assert.equal(psqlMaintenance(maintenance,`SELECT count(*) FROM pg_database WHERE datname=${quoteLiteral(database)}`)[0],'0');
    const evidenceRoot=join(root,'deactivated');
    const prepared=await readPreparedEvidence(evidenceRoot,teacher,database);
    assert.ok(prepared.teacherDump&&prepared.sharedDump);
    const originalPath=join(evidenceRoot,prepared.teacherDump),originalHash=await sha256File(originalPath);
    const original=readFileSync(originalPath);
    t.diagnostic(`retainedSyntheticTeacherDumpBytes=${original.length}`);
    await writeFile(originalPath,Buffer.from('synthetic tamper'));
    await assert.rejects(()=>main(),/摘要不匹配/);
    assert.equal(q(`SELECT status FROM "TeacherRegistry" WHERE id=${quoteLiteral(teacher)}`)[0],'deactivating');
    await writeFile(originalPath,original);
    q('DROP TRIGGER lifecycle_fail_registry ON "TeacherRegistry";DROP FUNCTION lifecycle_fail_registry()');
    await main({drop:()=>{throw new Error('must not invoke DROP for absent original');}});
    assert.equal(q(`SELECT count(*) FROM "TeacherRegistry" WHERE id=${quoteLiteral(teacher)}`)[0],'0');
    assert.equal(psqlMaintenance(maintenance,`SELECT count(*) FROM pg_database WHERE datname=${quoteLiteral(database)}`)[0],'0');
    assert.equal(await sha256File(originalPath),originalHash);
    const journal=readFileSync(join(evidenceRoot,'registry.log'),'utf8').trim().split('\n').map(JSON.parse);
    const final=journal.findLast(entry=>entry.action==='deactivate'&&entry.teacherId===teacher);
    assert.equal(final.teacherDump,prepared.teacherDump);assert.ok(final.sharedDump!==prepared.sharedDump);
    assert.equal(final.dropOutcome,'already_absent');assert.ok(Number.isFinite(Date.parse(final.dropObservedAt)));
  } finally {process.argv=oldArgv;if(oldRoot===undefined)delete process.env.BACKUP_ROOT;else process.env.BACKUP_ROOT=oldRoot;}
});
test('dump digest handles a multi-chunk 32 MiB file and rejects mismatches',async t=>{
  const file=join(root,'large-synthetic.dump'),handle=await open(file,'w',0o600);
  try{await handle.truncate(32*1024*1024);}finally{await handle.close();}
  const hash=createHash('sha256');for(let n=0;n<32;n++)hash.update(Buffer.alloc(1024*1024));
  const expected=hash.digest('hex');
  assert.equal((await stat(file)).size,32*1024*1024);t.diagnostic('streamedSyntheticFileBytes=33554432');
  await assertFileSha256(file,expected);
  await assert.rejects(()=>assertFileSha256(file,'f'.repeat(64)),/sha256 不匹配/);
});
test('a partially appended journal tail does not corrupt durable prior or later evidence',async()=>{
  const evidence=join(root,'partial-journal');
  const path=await appendRegistryLog(evidence,{teacherId:teacher,action:'before-partial'});
  await appendFile(path,'{"incomplete":');
  await appendRegistryLog(evidence,{teacherId:teacher,action:'after-partial'});
  const rows=readFileSync(path,'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(row=>row.action),['before-partial','after-partial']);
});
test('POSIX evidence directories, journal and media archives are 0700/0600',{skip:process.platform==='win32'?'Windows chmod does not establish POSIX modes or Windows ACL verification':false},async()=>{
  const evidence=join(root,'permission-evidence'),media=join(root,'permission-media'),id='synthetic_permission_teacher';
  await mkdir(join(media,'media',id),{recursive:true});await writeFile(join(media,'media',id,'original'),'synthetic');
  await appendRegistryLog(evidence,{teacherId:id,action:'synthetic-permission'});
  const archived=await cleanupMediaEvidence(media,id,evidence);
  assert.equal((await stat(evidence)).mode&0o777,0o700);
  assert.equal((await stat(join(evidence,'registry.log'))).mode&0o777,0o600);
  assert.equal((await stat(join(evidence,archived.tarFile))).mode&0o777,0o600);
  assert.equal(existsSync(join(media,'media',id)),false);
});
