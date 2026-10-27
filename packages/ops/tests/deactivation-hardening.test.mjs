import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import {appendFile,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {PrismaClient} from '@prisma/client';
import {main,appendRegistryLog,readPreparedEvidence,readDeactivationJournal,cleanupMediaEvidence} from '../scripts/deactivate-teacher.mjs';
import {windowsEvidenceAcl} from '../lib/deactivation-permissions.mjs';
import {createTeachingContentService} from '../../backend/dist/features/teaching-content/index.js';
import {createFieldCipherFromEnv} from '../../backend/dist/shared/field-encryption/index.js';
import {psqlEnvironment,psqlMaintenance,psqlQuery,quoteIdentifier,quoteLiteral,run,runMigrateDeploy,withDatabase,withPostgresBinPath} from '../lib/pg-utils.mjs';

if(!process.env.TEACHER_PLATFORM_ISOLATED_TEST_HARNESS?.startsWith('teacher-platform-pg17:'))throw new Error('Synthetic PostgreSQL harness required');
const url=new URL(process.env.DATABASE_URL),maintenance=withDatabase(url,'postgres'),suffix=randomBytes(5).toString('hex');
const root=join(process.env.BACKUP_ROOT,`deactivation-hardening-${suffix}`),owned=[];
const q=sql=>psqlQuery(url,'teacher_platform',sql);
before(async()=>{await mkdir(root,{recursive:true});});
after(()=>{
  for(const item of owned){
    psqlMaintenance(maintenance,`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=${quoteLiteral(item.database)} AND pid<>pg_backend_pid()`);
    psqlMaintenance(maintenance,`DROP DATABASE IF EXISTS ${quoteIdentifier(item.database)}`);
    if(item.teacher)q(`DELETE FROM "SessionStore" WHERE "teacherId"=${quoteLiteral(item.teacher)};DELETE FROM "TeacherRegistry" WHERE id=${quoteLiteral(item.teacher)}`);
  }
});
async function tenant(label){
  const teacher=`hard_${label}_${suffix}`,database=`teacher_db_hard_${label}_${suffix}`;
  owned.push({teacher,database});psqlMaintenance(maintenance,`CREATE DATABASE ${quoteIdentifier(database)}`);runMigrateDeploy(withDatabase(url,database));
  q(`INSERT INTO "TeacherRegistry"(id,email,"passwordHash","displayName",status,"databaseName","updatedAtTs") VALUES
    (${quoteLiteral(teacher)},${quoteLiteral(teacher+'@example.invalid')},'synthetic',convert_from(decode('${Buffer.from('合成老师','utf8').toString('hex')}','hex'),'UTF8'),'active',${quoteLiteral(database)},now())`);
  return{teacher,database};
}
async function asCli(teacher,runMain){
  const argv=process.argv,backup=process.env.BACKUP_ROOT;
  process.argv=['node','deactivate-teacher.mjs','--teacher-id',teacher,'--confirm','--maintenance-window'];process.env.BACKUP_ROOT=root;
  try{return await runMain();}finally{process.argv=argv;process.env.BACKUP_ROOT=backup;}
}
async function waitFor(check,message){for(let n=0;n<300;n++){if(await check())return;await new Promise(resolve=>setTimeout(resolve,20));}throw new Error(message);}

test('authenticated in-flight committed tenant write enters the real dump; a post-fence write explicitly fails',async t=>{
  const item=await tenant('late');
  const db=new PrismaClient({datasources:{db:{url:withDatabase(url,item.database).toString()}}});
  let began,release;const started=new Promise(resolve=>{began=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  const content=createTeachingContentService({getClient:async()=>db,writeGuard:async tx=>{await tx.$executeRawUnsafe('LOCK TABLE "TeachingContentDocument" IN ROW EXCLUSIVE MODE');began();await gate;}});
  const committing=content.create({teacherId:item.teacher,requestId:'inflight-acknowledged',kind:'resource',payload:{title:'acknowledged after account freeze',extractedText:'synthetic late committed text'}});
  await started;
  const closing=asCli(item.teacher,()=>main()).then(value=>({value}),error=>({error}));
  try{
    await waitFor(()=>q(`SELECT status FROM "TeacherRegistry" WHERE id=${quoteLiteral(item.teacher)}`)[0]==='deactivating','account did not freeze');
    release();const acknowledged=await committing;assert.equal(acknowledged.ok,true);
    await waitFor(()=>psqlMaintenance(maintenance,`SELECT count(*) FROM pg_stat_activity WHERE datname=${quoteLiteral(item.database)} AND state='idle in transaction' AND query LIKE '%DEACTIVATION_FENCE_READY%'`)[0]!=='0','tenant fence did not become ready');
    const late=createTeachingContentService({getClient:async()=>db}).create({teacherId:item.teacher,requestId:'post-fence-not-acknowledged',kind:'resource',payload:{title:'must never claim success'}});
    const ended=await closing;assert.equal(ended.error,undefined,ended.error?.stack);
    assert.equal((await late).ok,false);
    const prepared=await readPreparedEvidence(join(root,'deactivated'),item.teacher,item.database);
    const target=`${item.database}_restore_audit`;owned.push({database:target});
    psqlMaintenance(maintenance,`CREATE DATABASE ${quoteIdentifier(target)}`);
    const restored=run('pg_restore',['--single-transaction','--no-owner','--no-privileges','-d',target,join(root,'deactivated',prepared.teacherDump)],{env:withPostgresBinPath(psqlEnvironment(url,target))});
    assert.equal(restored.status,0,restored.stderr);
    const rows=psqlQuery(url,target,`SELECT "payloadCiphertext" FROM "TeachingContentDocument" WHERE "teacherId"=${quoteLiteral(item.teacher)}`);
    assert.equal(rows.length,1);assert.equal(createFieldCipherFromEnv().decryptJson(rows[0]).title,'acknowledged after account freeze');
    assert.equal(psqlQuery(url,target,`SELECT count(*) FROM "TeachingContentReceipt" WHERE "requestId"='post-fence-not-acknowledged'`)[0],'0');
    t.diagnostic('Dedicated PostgreSQL transaction evidence only; media filesystem workers are not an atomic part of this snapshot.');
  }finally{release();await closing;await db.$disconnect();}
});
test('backup failure leaves the account deactivating and the original database intact for a successful retry',async()=>{
  const item=await tenant('backupfail');
  await asCli(item.teacher,()=>assert.rejects(()=>main({backup:async()=>{throw new Error('synthetic backup I/O failure');}}),/synthetic backup I\/O failure/));
  assert.equal(q(`SELECT status FROM "TeacherRegistry" WHERE id=${quoteLiteral(item.teacher)}`)[0],'deactivating');
  assert.equal(psqlMaintenance(maintenance,`SELECT datallowconn FROM pg_database WHERE datname=${quoteLiteral(item.database)}`)[0],'t');
  await asCli(item.teacher,()=>main());
  assert.equal(q(`SELECT count(*) FROM "TeacherRegistry" WHERE id=${quoteLiteral(item.teacher)}`)[0],'0');
});
test('a post-freeze unresolved task blocks deletion and may converge safely before retry',async()=>{
  const item=await tenant('taskrace'),db=new PrismaClient({datasources:{db:{url:withDatabase(url,item.database).toString()}}});
  let pending;
  const append=async(path,entry)=>{
    const result=await appendRegistryLog(path,entry);
    if(entry.action==='deactivation-intent'&&!pending){
      const conversation=await db.conversation.create({data:{teacherId:item.teacher}});
      pending=await db.pendingAction.create({data:{teacherId:item.teacher,conversationId:conversation.id,toolCallId:'synthetic-late-pending',actionName:'synthetic',targetType:'synthetic',targetId:'synthetic',parameters:{},afterSummary:'synthetic',expiresAtTs:new Date('2099-01-01T00:00:00Z')}});
    }
    return result;
  };
  try{
    await asCli(item.teacher,()=>assert.rejects(()=>main({append}),/冻结后仍有未决任务/));
    assert.equal(q(`SELECT status FROM "TeacherRegistry" WHERE id=${quoteLiteral(item.teacher)}`)[0],'deactivating');
    assert.equal((await db.pendingAction.findUnique({where:{id:pending.id}})).status,'pending');
    await db.pendingAction.update({where:{id:pending.id},data:{status:'cancelled'}});
    await asCli(item.teacher,()=>main());
    assert.equal(q(`SELECT count(*) FROM "TeacherRegistry" WHERE id=${quoteLiteral(item.teacher)}`)[0],'0');
  }finally{await db.$disconnect();}
});
test('a sealed database left by DROP failure reopens only with frozen identity and verified evidence, then safely retries',async()=>{
  const item=await tenant('sealed');
  await asCli(item.teacher,()=>assert.rejects(()=>main({drop:()=>{throw new Error('synthetic DROP failure');}}),/synthetic DROP failure/));
  assert.equal(q(`SELECT status FROM "TeacherRegistry" WHERE id=${quoteLiteral(item.teacher)}`)[0],'deactivating');
  assert.equal(psqlMaintenance(maintenance,`SELECT datallowconn FROM pg_database WHERE datname=${quoteLiteral(item.database)}`)[0],'f');
  const original=await readPreparedEvidence(join(root,'deactivated'),item.teacher,item.database);
  await asCli(item.teacher,()=>main());
  assert.equal(psqlMaintenance(maintenance,`SELECT count(*) FROM pg_database WHERE datname=${quoteLiteral(item.database)}`)[0],'0');
  assert.equal(existsSync(join(root,'deactivated',original.teacherDump)),true);
  const final=(await readDeactivationJournal(join(root,'deactivated'),item.teacher)).findLast(row=>row.action==='deactivate');
  assert.equal(final.dropOutcome,'dropped');assert.ok(Number.isFinite(Date.parse(final.dropObservedAt)));
});
test('a final journal failure after DELETE resumes the same durable intent without inventing facts or backing up a missing DB',async()=>{
  const item=await tenant('marker');
  const failingAppend=async(path,entry)=>{if(entry.action==='deactivate')throw new Error('synthetic confirmation I/O failure');return appendRegistryLog(path,entry);};
  await asCli(item.teacher,()=>assert.rejects(()=>main({append:failingAppend}),/synthetic confirmation I\/O failure/));
  const prior=await readDeactivationJournal(join(root,'deactivated'),item.teacher),intent=prior.findLast(row=>row.action==='deactivation-delete-intent');
  assert.equal(intent.email,item.teacher+'@example.invalid');assert.equal(intent.displayName,'合成老师');assert.ok(intent.operator&&intent.teacherDumpSha256&&intent.sharedDumpSha256);
  assert.equal(q(`SELECT count(*) FROM "TeacherRegistry" WHERE id=${quoteLiteral(item.teacher)}`)[0],'0');
  await asCli(item.teacher,()=>main());
  const final=(await readDeactivationJournal(join(root,'deactivated'),item.teacher)).findLast(row=>row.action==='deactivate');
  assert.equal(final.deactivationId,intent.deactivationId);assert.equal(final.teacherDump,intent.teacherDump);assert.equal(final.recoveredConfirmation,true);
});
test('shared deployment main rejects safe-deletion claims and keeps the account unchanged',async()=>{
  const teacher=`hard_shared_${suffix}`;owned.push({teacher,database:`teacher_db_unused_${suffix}`});
  q(`INSERT INTO "TeacherRegistry"(id,email,"passwordHash","displayName",status,"databaseName","updatedAtTs") VALUES (${quoteLiteral(teacher)},${quoteLiteral(teacher+'@example.invalid')},'synthetic','shared','active','teacher_platform',now())`);
  await asCli(teacher,()=>assert.rejects(()=>main(),/共享库部署模式暂不支持单教师安全注销/));
  assert.equal(q(`SELECT status FROM "TeacherRegistry" WHERE id=${quoteLiteral(teacher)}`)[0],'active');
});
test('cross-process journal repair serializes every concurrent writer and preserves Unicode facts',async()=>{
  const evidence=join(root,'concurrent-journal');await appendRegistryLog(evidence,{teacherId:'journal',action:'中文😀'});
  await appendFile(join(evidence,'registry.log'),'partial tail');
  await Promise.all(Array.from({length:6},(_,index)=>appendRegistryLog(evidence,{teacherId:'journal',action:'parallel',index})));
  const rows=(await readFile(join(evidence,'registry.log'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(rows[0].action,'中文😀');assert.equal(rows.length,7);assert.equal(new Set(rows.slice(1).map(row=>row.index)).size,6);
});
test('Windows native ACLs explicitly protect directory, journal, media tar and dump for only the current SID',{skip:process.platform!=='win32'},async t=>{
  const evidence=join(root,'acl-evidence'),media=join(root,'acl-media'),teacher='acl_teacher';
  await mkdir(join(media,'media',teacher),{recursive:true});await writeFile(join(media,'media',teacher,'original'),'synthetic media');
  await appendRegistryLog(evidence,{teacherId:teacher,action:'acl'});
  const archive=await cleanupMediaEvidence(media,teacher,evidence);
  for(const [path,directory]of [[evidence,true],[join(evidence,'registry.log'),false],[join(evidence,archive.tarFile),false]]){
    const acl=await windowsEvidenceAcl(path,{directory});assert.equal(acl.valid,true);assert.equal(acl.rules.length,1);assert.equal(acl.rules[0].sid,acl.currentSid);assert.equal(acl.owner,acl.currentSid);assert.equal(acl.protected,true);
  }
  const late=await readPreparedEvidence(join(root,'deactivated'),`hard_late_${suffix}`,`teacher_db_hard_late_${suffix}`);
  assert.equal((await windowsEvidenceAcl(join(root,'deactivated',late.teacherDump))).valid,true);
  t.diagnostic('Actual Windows native ACL inspection passed; no desktop, UAC or real account/data operation was used.');
});
