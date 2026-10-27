import {createHash,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {readPrivateJournal,compareAndAppendPrivateJournal} from './deactivation-journal.mjs';
import {privateEvidenceDirectory} from './deactivation-permissions.mjs';

export class DeactivationRequestError extends Error{
  constructor(code,status=409){super(code);this.code=code;this.status=status;}
}
const fail=(code,status)=>{throw new DeactivationRequestError(code,status);};
const hash=value=>createHash('sha256').update(value).digest('hex');
const id=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const sourceKeys=['systemIdentifier','sharedDatabaseOid','host','port'];
const instanceKeys=[...sourceKeys,'teacherDatabaseName','teacherDatabaseOid'];
function validate(owner,instance,full=true){
  if(typeof owner!=='string'||!owner||owner.length>160)fail('deactivation_request_owner',400);
  for(const key of full?instanceKeys:sourceKeys)if(typeof instance?.[key]!=='string'||!instance[key]||instance[key].length>255)fail('deactivation_request_instance',400);
  if(!/^\d+$/.test(instance.systemIdentifier)||!/^\d+$/.test(instance.sharedDatabaseOid)||!/^\d{1,5}$/.test(instance.port)||Number(instance.port)>65535)fail('deactivation_request_instance',400);
  if(full&&(!/^\d+$/.test(instance.teacherDatabaseOid)||!/^teacher_(?:db_[A-Za-z0-9_]+|platform)$/.test(instance.teacherDatabaseName)))fail('deactivation_request_instance',400);
}
function scope(owner,instance){validate(owner,instance,false);return hash(JSON.stringify([...sourceKeys.map(key=>instance[key]),owner]));}
function sameInstance(a,b){return instanceKeys.every(key=>a?.[key]===b?.[key]);}
function publicRequest(row){
  return {requestId:row.requestId,status:row.status,requestedAt:row.requestedAt,updatedAt:row.updatedAt,maintenanceRequired:true,receiptExpiresAt:row.receiptExpiresAt,
    ...(row.completedAt?{completedAt:row.completedAt}:{}),...(row.failureCode?{failureCode:row.failureCode}:{})};
}
function resolveRequestRoot(root){
  for(const value of [root,process.env.PRIVACY_DEACTIVATION_REQUEST_ROOT,process.env.BACKUP_ROOT]){
    if(value!==undefined&&(typeof value!=='string'||!value.trim()))fail('deactivation_request_config',503);
  }
  return resolve(root??process.env.PRIVACY_DEACTIVATION_REQUEST_ROOT??resolve(process.env.BACKUP_ROOT??(process.platform==='win32'?resolve(tmpdir(),'teacher-platform-backups'):'/var/backups/teacher-platform'),'privacy-deactivation-requests'));
}
export function createDeactivationRequestStore({root,cipher,now,leaseMs=1800000,receiptTtlMs=604800000}={}){
  if(!cipher?.encryptJson||!cipher?.decryptJson||typeof now!=='function')fail('deactivation_request_unavailable',503);
  if(!Number.isSafeInteger(leaseMs)||leaseMs<1000||leaseMs>86400000||!Number.isSafeInteger(receiptTtlMs)||receiptTtlMs<1000||receiptTtlMs>2592000000)fail('deactivation_request_config',503);
  root=resolveRequestRoot(root);
  async function time(){const value=await now();if(!(value instanceof Date)||!Number.isFinite(value.getTime()))fail('deactivation_request_clock',503);return value;}
  function unpack(head,key){
    if(!head)return null;
    try{const row=cipher.decryptJson(head.payloadCiphertext);if(row.ownerScope!==key||row.revision!==head.revision||row.schema!=='privacy-deactivation/1')throw new Error('binding');return row;}
    catch{fail('deactivation_request_unavailable',503);}
  }
  async function head(key){try{return (await readPrivateJournal(resolve(root,key),key))?.at(-1)??null;}catch{fail('deactivation_request_unavailable',503);}}
  async function change(key,derive){
    try{await privateEvidenceDirectory(root);}catch{fail('deactivation_request_unavailable',503);}
    for(let attempt=0;attempt<12;attempt++){
      const previous=await head(key),row=unpack(previous,key),clock=await time(),next=await derive(row,clock);
      if(next===null)return row;
      next.ownerScope=key;next.revision=(previous?.revision??-1)+1;
      let result;try{result=await compareAndAppendPrivateJournal(resolve(root,key),previous?.revision??-1,{teacherId:key,revision:next.revision,payloadCiphertext:cipher.encryptJson(next)});}catch{fail('deactivation_request_unavailable',503);}
      if(result.applied)return next;
    }
    fail('deactivation_request_contention',503);
  }
  function bind(row,owner,instance,requestId,full=true){
    if(!row)fail('deactivation_request_not_found',404);
    if(row.ownerId!==owner||(full&&!sameInstance(row.instance,instance))||(requestId&&row.requestId!==requestId))fail('deactivation_request_binding',403);
  }
  function credential(row,clock){
    const token=`d1.${row.ownerScope}.${row.requestId}.${randomBytes(32).toString('base64url')}`;
    return {...row,receiptCredential:token,credentialHash:hash(token),receiptExpiresAt:new Date(clock.getTime()+receiptTtlMs).toISOString()};
  }
  async function expire(key,row,clock){
    if(row?.status==='processing'&&Date.parse(row.leaseExpiresAt)<=clock.getTime())return change(key,(current,at)=>{
      if(current.status!=='processing'||Date.parse(current.leaseExpiresAt)>at.getTime())return null;
      return {...current,status:'unknown',failureCode:'state_unknown',updatedAt:at.toISOString()};
    });return row;
  }
  return {
    async accept({ownerId,requestId,instance}){
      validate(ownerId,instance);if(!id(requestId))fail('deactivation_request_id',400);requestId=requestId.toLowerCase();const key=scope(ownerId,instance);
      const row=await change(key,(current,clock)=>{
        if(current){bind(current,ownerId,instance);if(Date.parse(current.receiptExpiresAt)>clock.getTime())return null;return {...credential(current,clock),updatedAt:clock.toISOString()};}
        return credential({schema:'privacy-deactivation/1',ownerScope:key,ownerId,requestId,deactivationId:randomUUID(),instance:Object.fromEntries(instanceKeys.map(key=>[key,instance[key]])),status:'pending',requestedAt:clock.toISOString(),updatedAt:clock.toISOString(),attempt:0},clock);
      });
      return {request:publicRequest(row),receiptCredential:row.receiptCredential};
    },
    async getOwner({ownerId,instance}){
      validate(ownerId,instance);const key=scope(ownerId,instance);let row=unpack(await head(key),key);if(!row)return null;bind(row,ownerId,instance);row=await expire(key,row,await time());return publicRequest(row);
    },
    async getResult({receiptCredential}){
      if(typeof receiptCredential!=='string'||receiptCredential.length>240)return null;
      const parts=receiptCredential.split('.');if(parts.length!==4||parts[0]!=='d1'||!/^[0-9a-f]{64}$/.test(parts[1])||!id(parts[2])||!/^[A-Za-z0-9_-]{43}$/.test(parts[3]))return null;
      const key=parts[1];let row=unpack(await head(key),key);if(!row||row.requestId!==parts[2])return null;
      const supplied=Buffer.from(hash(receiptCredential),'hex'),expected=Buffer.from(row.credentialHash,'hex');if(expected.length!==32||!timingSafeEqual(supplied,expected))return null;
      const clock=await time();if(Date.parse(row.receiptExpiresAt)<=clock.getTime())return null;row=await expire(key,row,clock);return publicRequest(row);
    },
    async getInternal({ownerId,instance}){const key=scope(ownerId,instance),row=unpack(await head(key),key);if(row)bind(row,ownerId,instance,undefined,false);return row;},
    async claim({ownerId,instance,requestId}){
      const key=scope(ownerId,instance);
      const next=await change(key,(row,clock)=>{
        bind(row,ownerId,instance,requestId);if(row.status==='completed')return null;
        if(row.status==='processing'){
          if(Date.parse(row.leaseExpiresAt)>clock.getTime())fail('deactivation_request_processing',409);
          return {...row,status:'unknown',failureCode:'state_unknown',updatedAt:clock.toISOString()};
        }
        if(row.status==='unknown')fail('deactivation_request_unknown',409);
        return {...row,status:'processing',failureCode:undefined,attempt:row.attempt+1,attemptId:randomUUID(),leaseExpiresAt:new Date(clock.getTime()+leaseMs).toISOString(),updatedAt:clock.toISOString()};
      });if(next.status==='unknown')fail('deactivation_request_unknown',409);return next;
    },
    async resumeClaim({ownerId,instance,requestId,evidence}){
      const key=scope(ownerId,instance);return change(key,(row,clock)=>{
        bind(row,ownerId,instance,requestId);
        if(!['unknown','failed'].includes(row.status)||!['deactivation-intent','deactivation-prepared','deactivation-delete-intent'].includes(evidence?.action)||evidence.requestId!==row.requestId||evidence.deactivationId!==row.deactivationId||evidence.teacherId!==row.ownerId||!sameInstance(evidence.requestInstance,row.instance))fail('deactivation_request_resume_evidence',409);
        return {...row,status:'processing',failureCode:undefined,attempt:row.attempt+1,attemptId:randomUUID(),leaseExpiresAt:new Date(clock.getTime()+leaseMs).toISOString(),updatedAt:clock.toISOString()};
      });
    },
    async finish({ownerId,instance,requestId,attemptId,status,completedAt,failureCode}){
      if(!['completed','failed','unknown'].includes(status))fail('deactivation_request_state',400);
      if(failureCode&&!['maintenance_failed','state_unknown','binding_mismatch'].includes(failureCode))fail('deactivation_request_state',400);
      const key=scope(ownerId,instance);const row=await change(key,(current,clock)=>{
        bind(current,ownerId,instance,requestId);if(current.status==='completed')return null;
        if(!attemptId||current.attemptId!==attemptId)fail('deactivation_request_stale_attempt',409);
        if(status==='completed'&&(!completedAt||!Number.isFinite(Date.parse(completedAt))))fail('deactivation_request_state',400);
        return {...current,status,updatedAt:clock.toISOString(),...(status==='completed'?{completedAt,failureCode:undefined}:{failureCode:failureCode??(status==='unknown'?'state_unknown':'maintenance_failed')})};
      });return publicRequest(row);
    }
  };
}
