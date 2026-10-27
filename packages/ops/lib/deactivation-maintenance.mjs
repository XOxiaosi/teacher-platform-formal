/** Catalog-bound maintenance/tenant recovery; CLI callbacks are explicit to avoid reverse imports. */
import {SHARED_DB_NAME as SHARED_DB,assertSafeTeacherDatabaseName} from './db-safety.mjs';
import {databaseNameFromUrl,psqlMaintenance,quoteIdentifier,quoteLiteral,withDatabase} from './pg-utils.mjs';

export function teacherDatabaseExists(sourceUrl,databaseName) {
  return psqlMaintenance(withDatabase(sourceUrl,'postgres'),`SELECT 1 FROM pg_database WHERE datname=${quoteLiteral(databaseName)}`).length>0;
}
export function sharedCatalogIdentity(maintenanceUrl,sourceUrl){
  const row=psqlMaintenance(maintenanceUrl,`SELECT json_build_object('systemIdentifier',(SELECT system_identifier::text FROM pg_control_system()),'databaseOid',oid::text,'allowConnections',datallowconn) FROM pg_database WHERE datname=${quoteLiteral(SHARED_DB)}`)[0];
  if(!row)throw new Error('SAFETY_BLOCK: shared maintenance catalog unavailable');
  return {...JSON.parse(row),host:new URL(sourceUrl).hostname,port:new URL(sourceUrl).port||'5432'};
}
function sameSharedCatalog(a,b){return ['systemIdentifier','databaseOid','host','port'].every(key=>a?.[key]===b?.[key]);}
export function originalTeacherDatabasePresent(maintenanceUrl,databaseName,originalOid){
  const oid=psqlMaintenance(maintenanceUrl,`SELECT oid::text FROM pg_database WHERE datname=${quoteLiteral(databaseName)}`)[0];
  if(!oid)return false;
  if(!originalOid||oid!==originalOid)throw new Error('SAFETY_BLOCK: original tenant database identity changed; replacement database remains untouched');
  return true;
}
export async function recoverSharedMaintenance(rootDir,teacherId,maintenanceUrl,sourceUrl,append,resumeMaintenance,coordinator,readDeactivationJournal){
  const catalog=sharedCatalogIdentity(maintenanceUrl,sourceUrl);
  const rows=await readDeactivationJournal(rootDir,teacherId)??[];
  const seal=rows.findLast(row=>row.action==='shared-maintenance-seal');
  const closed=rows.findLast(row=>['shared-maintenance-restored','shared-maintenance-observed-open'].includes(row.action)&&row.maintenanceId===seal?.maintenanceId);
  if(catalog.allowConnections){
    if(resumeMaintenance)throw new Error('SAFETY_BLOCK: shared database already open; --resume-maintenance is not applicable');
    if(seal&&!closed&&seal.operator===(process.env.OPERATOR??'ops-cli')&&seal.sharedCatalog?.allowConnections===true&&sameSharedCatalog(seal.sharedCatalog,catalog)){
      coordinator.assertHeld();
      // An observation closes the old operation; it never claims we changed ALLOW.
      await append(rootDir,{...seal,action:'shared-maintenance-observed-open',observedAt:new Date().toISOString()});
    }
    return;
  }
  if(!seal||seal.operator!==(process.env.OPERATOR??'ops-cli')||resumeMaintenance!==seal.maintenanceId||closed?.maintenanceId===seal.maintenanceId||seal.sharedCatalog?.allowConnections!==true||!sameSharedCatalog(seal.sharedCatalog,catalog))throw new Error(`SAFETY_BLOCK: shared database sealed; explicit --resume-maintenance ${seal?.maintenanceId??'unknown'} requires an unfinished matching cluster-bound maintenance intent`);
  if(psqlMaintenance(maintenanceUrl,`SELECT count(*) FROM pg_stat_activity WHERE datname=${quoteLiteral(SHARED_DB)}`)[0]!=='0')throw new Error('SAFETY_BLOCK: unfinished maintenance owner or shared actors remain; cannot resume');
  coordinator.assertHeld();
  psqlMaintenance(maintenanceUrl,`ALTER DATABASE ${quoteIdentifier(SHARED_DB)} ALLOW_CONNECTIONS true`);
  await append(rootDir,{...seal,action:'shared-maintenance-restored',recovered:true,ts:new Date().toISOString()});
}

export function resealOriginalTeacherDatabase(sourceUrl,maintenanceUrl,databaseName,originalOid,cause){
  if(!teacherDatabaseExists(sourceUrl,databaseName))return;
  if(psqlMaintenance(maintenanceUrl,`SELECT oid::text FROM pg_database WHERE datname=${quoteLiteral(databaseName)}`)[0]!==originalOid)throw new Error('SAFETY_BLOCK: reopened tenant database identity changed; isolation cannot be restored to a replacement database',{cause});
  try{
    psqlMaintenance(maintenanceUrl,`ALTER DATABASE ${quoteIdentifier(databaseName)} ALLOW_CONNECTIONS false`);
    psqlMaintenance(maintenanceUrl,`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=${quoteLiteral(databaseName)}`);
  }catch(error){throw new Error('SAFETY_BLOCK: original tenant reseal outcome unknown; preserve original facts and verify isolation; see packages/ops/I2-RECOVERY.md',{cause:error});}
}

export async function recoverConfirmedDeletion(sourceUrl,rootDir,teacherId,{readDeactivationJournal,evidenceDigest,appendRegistryLog}){
  const rows=await readDeactivationJournal(rootDir,teacherId)??[];
  const intent=rows.findLast(entry=>entry.action==='deactivation-delete-intent');
  if(!intent)return false;
  assertSafeTeacherDatabaseName(intent.databaseName,databaseNameFromUrl(sourceUrl));
  const currentCluster=sharedCatalogIdentity(withDatabase(sourceUrl,'postgres'),sourceUrl).systemIdentifier;
  if(!intent.teacherClusterSystemIdentifier)throw new Error('SAFETY_BLOCK: confirmation evidence missing teacherClusterSystemIdentifier; original facts retained; controlled manual verification required; see packages/ops/I2-RECOVERY.md');
  if(intent.teacherClusterSystemIdentifier!==currentCluster)throw new Error('SAFETY_BLOCK: confirmation cluster identity mismatch; refusing to sign evidence from another cluster');
  if(teacherDatabaseExists(sourceUrl,intent.databaseName))throw new Error('SAFETY_BLOCK: 账号缺失但教师库仍存在，不能补签已完成');
  for(const field of ['teacherDump','sharedDump'])if(await evidenceDigest(rootDir,intent[field])!==intent[`${field}Sha256`])throw new Error('SAFETY_BLOCK: 删除意图的原留证摘要不匹配');
  const dropObservation={dropOutcome:'already_absent',dropObservedAt:new Date().toISOString()};
  if(!rows.some(entry=>entry.action==='deactivate'&&entry.deactivationId===intent.deactivationId))await appendRegistryLog(rootDir,{...intent,...dropObservation,action:'deactivate',confirmedAt:new Date().toISOString(),recoveredConfirmation:true});
  process.stdout.write(JSON.stringify({tool:'deactivate-teacher',teacherId,deleted:true,alreadyDeleted:true,deactivationId:intent.deactivationId,teacherDump:intent.teacherDump,sharedDump:intent.sharedDump,...dropObservation})+'\n');
  return true;
}
