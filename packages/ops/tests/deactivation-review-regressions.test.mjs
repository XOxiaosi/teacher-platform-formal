import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {register} from 'node:module';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
register(new URL('./helpers/deactivation-pg-fault-loader.mjs',import.meta.url));
const {main,appendRegistryLog,readDeactivationJournal,readPreparedEvidence,sha256File}=await import('../scripts/deactivate-teacher.mjs');
const {psqlMaintenance,psqlQuery,quoteIdentifier,quoteLiteral,runMigrateDeploy,withDatabase}=await import('../lib/pg-utils.mjs');
if(!process.env.TEACHER_PLATFORM_ISOLATED_TEST_HARNESS?.startsWith('teacher-platform-pg17:'))throw new Error('isolated harness required');
const url=new URL(process.env.DATABASE_URL),maintenance=withDatabase(url,'postgres'),suffix=randomBytes(4).toString('hex'),owned=[];
const q=sql=>psqlQuery(url,'teacher_platform',sql),base=process.env.BACKUP_ROOT;
const state=x=>psqlMaintenance(maintenance,`SELECT datallowconn FROM pg_database WHERE datname=${quoteLiteral(x.database)}`)[0];
after(()=>{psqlMaintenance(maintenance,'ALTER DATABASE teacher_platform ALLOW_CONNECTIONS true');for(const x of owned){if(state(x))psqlMaintenance(maintenance,`ALTER DATABASE ${quoteIdentifier(x.database)} ALLOW_CONNECTIONS true`);psqlMaintenance(maintenance,`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=${quoteLiteral(x.database)}`);psqlMaintenance(maintenance,`DROP DATABASE IF EXISTS ${quoteIdentifier(x.database)}`);q(`DELETE FROM "TeacherRegistry" WHERE id=${quoteLiteral(x.teacher)}`);}});
async function fixture(label){const x={teacher:`review_${label}_${suffix}`,database:`teacher_db_review_${label}_${suffix}`};owned.push(x);psqlMaintenance(maintenance,`CREATE DATABASE ${quoteIdentifier(x.database)}`);runMigrateDeploy(withDatabase(url,x.database));q(`INSERT INTO "TeacherRegistry"(id,email,"passwordHash","displayName",status,"databaseName","updatedAtTs") VALUES(${quoteLiteral(x.teacher)},${quoteLiteral(x.teacher+'@example.invalid')},'synthetic','synthetic','active',${quoteLiteral(x.database)},now())`);psqlQuery(url,x.database,`INSERT INTO "Student"(id,"teacherId",name,grade,"updatedAtTs") VALUES('guard_student',${quoteLiteral(x.teacher)},'preserved synthetic guard data','synthetic',now())`);return x;}
async function cli(x,fn){const argv=process.argv,prior=process.env.BACKUP_ROOT;process.argv=['node','deactivate-teacher','--teacher-id',x.teacher,'--confirm','--maintenance-window'];process.env.BACKUP_ROOT=join(base,x.teacher);try{return await fn();}finally{process.argv=argv;process.env.BACKUP_ROOT=prior;}}
const journal=x=>join(base,x.teacher,'deactivated');
async function sealed(label){const x=await fixture(label);await cli(x,()=>assert.rejects(()=>main({drop:()=>{throw new Error('synthetic DROP failure');}}),/synthetic DROP failure/));assert.equal(state(x),'f');return x;}
test('real committed reopen ALTER followed by transport error restores original sealed state and facts',async()=>{
 const x=await sealed('unknown'),prepared=await readPreparedEvidence(journal(x),x.teacher,x.database),hash=await sha256File(join(journal(x),prepared.teacherDump));process.env.C31_ALTER_COMMITTED_ERROR=x.database;
 try{await cli(x,()=>assert.rejects(()=>main(),/synthetic transport error after real ALTER committed/));assert.equal(process.env.C31_REAL_ALTER_COMMITTED,'true');assert.equal(state(x),'f');assert.equal((await readPreparedEvidence(journal(x),x.teacher,x.database)).teacherDatabaseOid,prepared.teacherDatabaseOid);assert.equal(await sha256File(join(journal(x),prepared.teacherDump)),hash);
  psqlMaintenance(maintenance,`ALTER DATABASE ${quoteIdentifier(x.database)} ALLOW_CONNECTIONS true`);try{assert.equal(psqlQuery(url,x.database,'SELECT count(*) FROM "Student" WHERE id=\'guard_student\'')[0],'1');}finally{psqlMaintenance(maintenance,`ALTER DATABASE ${quoteIdentifier(x.database)} ALLOW_CONNECTIONS false`);}
 }finally{delete process.env.C31_ALTER_COMMITTED_ERROR;delete process.env.C31_REAL_ALTER_COMMITTED;}
});
test('latest OID observation cannot rebind the prepared original or open a replacement',async()=>{
 const x=await sealed('oidrace');process.env.C31_REPLACE_ON_THIRD_OID=x.database;process.env.C31_OID_READS='0';
 try{await cli(x,()=>assert.rejects(()=>main(),/identity/));assert.equal(process.env.C31_REPLACEMENT_CREATED,x.database);assert.equal(process.env.C31_REPLACEMENT_OPENED,undefined);assert.equal(process.env.C31_REPLACEMENT_RESEALED,undefined);assert.equal(state(x),'f');}finally{for(const key of ['C31_REPLACE_ON_THIRD_OID','C31_OID_READS','C31_REPLACEMENT_CREATED','C31_REPLACEMENT_OPENED','C31_REPLACEMENT_RESEALED'])delete process.env[key];}
});
for(const mode of ['mismatch','missing'])test(`confirmation recovery refuses ${mode} persisted cluster identity without signing`,async()=>{
 const x=await fixture(mode);await cli(x,()=>assert.rejects(()=>main({append:async(root,entry)=>{if(entry.action==='deactivate')throw new Error('synthetic final marker failure');return appendRegistryLog(root,entry);}}),/synthetic final marker failure/));assert.equal(q(`SELECT count(*) FROM "TeacherRegistry" WHERE id=${quoteLiteral(x.teacher)}`)[0],'0');assert.equal(state(x),undefined);
 const current=psqlMaintenance(maintenance,'SELECT system_identifier::text FROM pg_control_system()')[0];const prior=await readDeactivationJournal(journal(x),x.teacher),intent=prior.findLast(row=>row.action==='deactivation-delete-intent');assert.equal(intent.teacherClusterSystemIdentifier,current);const altered={...intent};if(mode==='mismatch')altered.teacherClusterSystemIdentifier='not-'+current;else delete altered.teacherClusterSystemIdentifier;await appendRegistryLog(journal(x),altered);
 await cli(x,()=>assert.rejects(()=>main(),mode==='mismatch'?/cluster identity/:/teacherClusterSystemIdentifier/));const after=await readDeactivationJournal(journal(x),x.teacher);assert.equal(after.some(row=>row.action==='deactivate'),false);assert.ok(after.some(row=>row.action==='deactivation-delete-intent'&&row.teacherClusterSystemIdentifier===current));
});
