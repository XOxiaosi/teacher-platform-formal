import {test} from 'node:test';
import assert from 'node:assert/strict';
import {register} from 'node:module';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {createFieldCipherFromEnv} from '../../backend/dist/shared/field-encryption/index.js';
import {psqlMaintenance,withDatabase} from '../lib/pg-utils.mjs';
register(new URL('./helpers/deactivation-request-cas-loader.mjs',import.meta.url));
const {createDeactivationRequestStore}=await import('../lib/deactivation-request-store.mjs');
if(!process.env.TEACHER_PLATFORM_ISOLATED_TEST_HARNESS?.startsWith('teacher-platform-pg17:'))throw new Error('isolated PG required');
for(const finalStatus of ['failed','completed'])test(`expired claim CAS loss to finish(${finalStatus}) returns the final applied state, not a stale expired flag`,async t=>{
 const url=new URL(process.env.DATABASE_URL),maintenance=withDatabase(url,'postgres'),catalog=JSON.parse(psqlMaintenance(maintenance,"SELECT json_build_object('systemIdentifier',(SELECT system_identifier::text FROM pg_control_system()),'sharedDatabaseOid',oid::text) FROM pg_database WHERE datname='teacher_platform'")[0]);
 const instance={...catalog,host:url.hostname,port:url.port||'5432',teacherDatabaseName:'teacher_platform',teacherDatabaseOid:catalog.sharedDatabaseOid},ownerId='cas_interleave_'+randomUUID(),requestId=randomUUID(),cipher=createFieldCipherFromEnv();
 const store=createDeactivationRequestStore({root:join(process.env.BACKUP_ROOT,'request-cas-interleave'),cipher,leaseMs:1000,now:()=>new Date(psqlMaintenance(maintenance,'SELECT clock_timestamp()')[0])});
 await store.accept({ownerId,requestId,instance});const original=await store.claim({ownerId,requestId,instance});await new Promise(resolve=>setTimeout(resolve,1100));
 let scheduled=false;globalThis.__c31RequestCASTrace=[];
 globalThis.__c31BeforeRealRequestCAS=async({expectedRevision})=>{
  if(scheduled||expectedRevision!==original.revision)return;scheduled=true;
  await store.finish({ownerId,requestId,instance,attemptId:original.attemptId,status:finalStatus,...(finalStatus==='completed'?{completedAt:new Date(psqlMaintenance(maintenance,'SELECT clock_timestamp()')[0]).toISOString()}:{failureCode:'maintenance_failed'})});
 };
 try{
  let claim,rejection;try{claim=await store.claim({ownerId,requestId,instance});}catch(error){rejection=error;}
  const observed=await store.getInternal({ownerId,instance});t.diagnostic(JSON.stringify({realOsCASTrace:globalThis.__c31RequestCASTrace,observedStatus:observed.status,returnedError:rejection?.code??null}));assert.equal(rejection,undefined);
  assert.equal(scheduled,true);assert.equal(claim.status,finalStatus==='failed'?'processing':'completed');assert.equal(claim.attempt,original.attempt+(finalStatus==='failed'?1:0));
  const actual=await store.getInternal({ownerId,instance});assert.equal(actual.status,claim.status);assert.equal(actual.attemptId,claim.attemptId);assert.equal(actual.attempt,claim.attempt);
  const trace=globalThis.__c31RequestCASTrace;const expected=[{expectedRevision:original.revision,applied:true,headRevision:original.revision+1},{expectedRevision:original.revision,applied:false,headRevision:original.revision+1},...(finalStatus==='failed'?[{expectedRevision:original.revision+1,applied:true,headRevision:original.revision+2}]:[])];assert.deepEqual(trace,expected);
  t.diagnostic(JSON.stringify({realOsCASTrace:trace,finalStatus:actual.status,attemptDelta:actual.attempt-original.attempt,storeCASConsistencyOnly:true}));
 }finally{delete globalThis.__c31BeforeRealRequestCAS;delete globalThis.__c31RequestCASTrace;}
});
