import {resolve} from 'node:path';
import {createFieldCipherFromEnv} from '../../backend/dist/shared/field-encryption/index.js';
import {createDeactivationRequestStore,DeactivationRequestError} from './deactivation-request-store.mjs';
import {sharedCatalogIdentity} from './deactivation-maintenance.mjs';
import {readPrivateJournal} from './deactivation-journal.mjs';
import {loadDatabaseUrl,withDatabase,psqlMaintenance,psqlQuery,quoteLiteral} from './pg-utils.mjs';
import {assertSafeBaseUrl} from './db-safety.mjs';
const sourceKeys=['systemIdentifier','sharedDatabaseOid','host','port'];
const instanceKeys=[...sourceKeys,'teacherDatabaseName','teacherDatabaseOid'];
const same=(a,b,keys=instanceKeys)=>keys.every(key=>a?.[key]===b?.[key]);
const fail=code=>{throw new DeactivationRequestError(code,409);};
export function currentRequestSource(sourceUrl){
  const c=sharedCatalogIdentity(withDatabase(sourceUrl,'postgres'),sourceUrl);
  return {systemIdentifier:c.systemIdentifier,sharedDatabaseOid:c.databaseOid,host:c.host,port:c.port};
}
export function assertDeactivationRequestAccount(context,account){
  if(context&&(account.id!==context.ownerId||(account.databaseName??'teacher_platform')!==context.instance.teacherDatabaseName))fail('deactivation_request_binding');
}
/** Used under the existing CLI coordinator, before any restore/freeze/write. */
export async function assertDeactivationRequestContext({context,args,sourceUrl,evidenceRoot}){
  if(!context){if(args.requestId)fail('deactivation_request_context_required');return;}
  if(args.requestId!==context.requestId||args.teacherId!==context.ownerId||!same(context.instance,currentRequestSource(sourceUrl),sourceKeys))fail('deactivation_request_binding');
  const expected=context.instance,maintenance=withDatabase(sourceUrl,'postgres');
  const oid=psqlMaintenance(maintenance,`SELECT oid::text FROM pg_database WHERE datname=${quoteLiteral(expected.teacherDatabaseName)}`)[0];
  if(oid&&oid!==expected.teacherDatabaseOid)fail('deactivation_request_binding');
  const rows=await readPrivateJournal(evidenceRoot,args.teacherId)??[];
  const prior=rows.findLast(row=>['deactivation-intent','deactivation-prepared','deactivation-delete-intent','deactivate'].includes(row.action));
  if(prior&&(prior.requestId!==context.requestId||prior.deactivationId!==context.deactivationId||!same(prior.requestInstance,expected)))fail('deactivation_request_unattributed');
  if(!oid&&!prior)fail('deactivation_request_unattributed');
}
async function observe({record,sourceUrl,evidenceRoot,verifyEvidence}){
  if(!same(record.instance,currentRequestSource(sourceUrl),sourceKeys))fail('deactivation_request_binding');
  const rows=await readPrivateJournal(evidenceRoot,record.ownerId)??[];
  const own=rows.filter(row=>row.requestId===record.requestId&&row.deactivationId===record.deactivationId&&same(row.requestInstance,record.instance));
  const completed=own.findLast(row=>row.action==='deactivate');
  const tenant=psqlMaintenance(withDatabase(sourceUrl,'postgres'),`SELECT oid::text FROM pg_database WHERE datname=${quoteLiteral(record.instance.teacherDatabaseName)}`);
  if(tenant.length&&tenant[0]!==record.instance.teacherDatabaseOid)fail('deactivation_request_binding');
  let account;try{account=psqlQuery(sourceUrl,'teacher_platform',`SELECT row_to_json(t) FROM (SELECT id,"databaseName" FROM "TeacherRegistry" WHERE id=${quoteLiteral(record.ownerId)}) t`);}catch{return {rows:own,completed:null,unavailable:true};}
  if(account.length)assertDeactivationRequestAccount({ownerId:record.ownerId,instance:record.instance},JSON.parse(account[0]));
  if(!completed)return {rows:own,completed:null,uncertain:account.length===0||tenant.length===0};
  if(completed.teacherClusterSystemIdentifier!==record.instance.systemIdentifier||completed.teacherDatabaseOid!==record.instance.teacherDatabaseOid)fail('deactivation_request_binding');
  if(account.length||tenant.length)fail('deactivation_request_state_unknown');
  for(const field of ['teacherDump','sharedDump'])if(await verifyEvidence(evidenceRoot,completed[field])!==completed[field+'Sha256'])fail('deactivation_request_state_unknown');
  return {rows:own,completed};
}
export async function advanceDeactivationRequest({store,ownerId,requestId,sourceUrl,evidenceRoot,verifyEvidence,run}){
  const source=currentRequestSource(sourceUrl),record=await store.getInternal({ownerId,instance:source});
  if(!record||record.requestId!==requestId)fail('deactivation_request_not_found');
  const bound={ownerId,requestId,instance:record.instance};
  let initial;try{initial=await observe({record,sourceUrl,evidenceRoot,verifyEvidence});}catch(error){if(record.status==='completed')throw error;initial={rows:[],completed:null};}
  if(record.status==='completed'){
    if(!initial.completed)fail('deactivation_request_state_unknown');return store.getOwner(bound);
  }
  if(initial.completed){
    if(!record.attemptId)fail('deactivation_request_state_unknown');
    return store.finish({...bound,attemptId:record.attemptId,status:'completed',completedAt:initial.completed.confirmedAt});
  }
  const original=initial.rows.findLast(row=>['deactivation-intent','deactivation-prepared','deactivation-delete-intent'].includes(row.action));
  let claim;
  try{claim=await store.claim(bound);}catch(error){
    if(error.code==='deactivation_request_processing')return store.getOwner(bound);
    if(error.code!=='deactivation_request_unknown')throw error;
    if(!original)return store.getOwner(bound);
    claim=await store.resumeClaim({...bound,evidence:original});
  }
  const finish=(status,extra={})=>store.finish({...bound,attemptId:claim.attemptId,status,...extra});
  let error;
  try{await run({requestContext:{ownerId,requestId,deactivationId:record.deactivationId,instance:record.instance}});}catch(caught){error=caught;}
  try{
    const final=await observe({record,sourceUrl,evidenceRoot,verifyEvidence});
    if(final.completed)return finish('completed',{completedAt:final.completed.confirmedAt});
    const uncertain=final.unavailable||final.uncertain||final.rows.some(row=>['deactivation-prepared','deactivation-delete-intent'].includes(row.action));
    return finish(uncertain?'unknown':'failed',{failureCode:uncertain?'state_unknown':error?.code==='deactivation_request_binding'?'binding_mismatch':'maintenance_failed'});
  }catch{return finish('unknown',{failureCode:'state_unknown'});}
}
export async function runDeactivationCLI(main,{parseArgs,evidenceRoot,verifyEvidence}){
  const args=parseArgs(process.argv.slice(2));if(!args.requestId)return main();
  if(!args.confirm||!args.maintenanceWindow||args.dryRun)fail('deactivation_request_maintenance_required');
  const {url:sourceUrl}=assertSafeBaseUrl(loadDatabaseUrl());
  const store=createDeactivationRequestStore({cipher:createFieldCipherFromEnv(),now:()=>new Date(psqlMaintenance(withDatabase(sourceUrl,'postgres'),'SELECT clock_timestamp()')[0])});
  const result=await advanceDeactivationRequest({store,ownerId:args.teacherId,requestId:args.requestId,sourceUrl,evidenceRoot,verifyEvidence,run:main});
  process.stdout.write(JSON.stringify({tool:'privacy-deactivation-request',...result})+'\n');if(result.status!=='completed')process.exitCode=1;return result;
}
