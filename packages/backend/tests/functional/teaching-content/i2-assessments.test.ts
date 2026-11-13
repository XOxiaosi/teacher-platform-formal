import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createI2AssessmentService, type AccessState, type Envelope, type I2Config } from '../../../src/features/teaching-content/i2-assessments/index.js';
import { canonical, hash, strictParse, validatePackage, type I2Package } from '../../../src/features/teaching-content/i2-assessments/contract.js';
import { strictTimestamp } from '../../../src/features/teaching-content/i2-assessments/authority.js';
import { createTeachingContentService } from '../../../src/features/teaching-content/index.js';

const db = new PrismaClient();
const teacher='c31-core-teacher',other='c31-core-other';
const python=process.env.I2_TEST_PYTHON??'python';
const fixture=JSON.parse(readFileSync(resolve(__dirname,'../../fixtures/i2/synthetic-i2.json'),'utf8')) as I2Package;
let state:AccessState='available', unavailable=false;
let callbackCount=0;
const binding={producer:'question-bank-c2' as const,ownerId:'c31-core-owner',externalTeacherId:'c31-core-external',mappingRevision:1,platformTeacherId:teacher,active:true};
let config:I2Config;
const authority=(e:Envelope,use:'new'|'history')=>({contractVersion:'I2-platform-authority/1',use,authorized:!unavailable&&(use==='new'?state==='available':['available','withdrawn','quality-expired'].includes(state)),envelope:e,checkedAt:new Date().toISOString(),notAfter:new Date(Date.now()+59000).toISOString(),state,revokedPublicationRefs:state==='revoked'?[fixture.payload.releaseSnapshot.items[0].questionPublicationRef]:[]});
const server=createServer(async(req,res)=>{
  const chunks:Buffer[]=[];for await(const c of req)chunks.push(Buffer.from(c));
  const body=JSON.parse(Buffer.concat(chunks).toString());callbackCount++;
  if(unavailable){res.writeHead(503);res.end();return;}
  res.setHeader('content-type','application/json');res.end(JSON.stringify(authority(body.envelope,body.use)));
});
const service=()=>createI2AssessmentService({getClient:async()=>db,config});
const content=()=>createTeachingContentService({getClient:async()=>db});
function envelope(pack=fixture):Envelope{return{contractVersion:'I2-platform/1',transferId:randomUUID(),attemptId:randomUUID(),producer:'question-bank-c2',receiverSystem:'teacher-platform-c3-isolated',teacherIdentityRef:{ownerId:binding.ownerId,system:'teacher-platform-c3-isolated',teacherId:binding.externalTeacherId,mappingRevision:1},assessmentRef:pack.payload.assessmentRef,payloadDigest:pack.payloadDigest};}
async function receive(pack=fixture,e=envelope(pack)){
  const result=await service().receive(Buffer.from(JSON.stringify({...pack,envelope:e})));
  if(!result.found||result.receiveReceipt.status!=='received')throw new Error('receive failed');
  return {e,result,id:result.receiveReceipt.packageId};
}
async function register(id:string,requestId=randomUUID()){return service().register({teacherId:teacher,id,requestId,payloadDigest:fixture.payloadDigest});}
beforeAll(async()=>{
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  config={mode:'isolated',receiverSystem:'teacher-platform-c3-isolated',serviceToken:'s'.repeat(40),python,authorizeUrl:`http://127.0.0.1:${(server.address() as AddressInfo).port}/internal/i2/authorize`,authorizeToken:'a'.repeat(40),bindings:[binding]};
  process.env.I2_PLATFORM_CONFIG_JSON=JSON.stringify(config);
  for(const id of [teacher,other]) await db.teacherRegistry.create({data:{id,email:`${id}@example.invalid`,displayName:id,passwordHash:'synthetic-only',databaseName:'synthetic'}});
});
afterEach(async()=>{
  state='available';unavailable=false;callbackCount=0;
  await db.i2AssessmentPackage.deleteMany({where:{teacherId:{in:[teacher,other]}}});
  await db.i2AssessmentAttempt.deleteMany({where:{teacherId:{in:[teacher,other]}}});
  await db.i2AssessmentOperation.deleteMany({where:{teacherId:{in:[teacher,other]}}});
  await db.i2AssessmentTransport.deleteMany({where:{teacherId:{in:[teacher,other]}}});
  await db.i2AssessmentRevocation.deleteMany({where:{teacherId:{in:[teacher,other]}}});
  await db.teachingContentDocument.deleteMany({where:{teacherId:{in:[teacher,other]}}});
  await db.teachingContentReceipt.deleteMany({where:{teacherId:{in:[teacher,other]}}});
});
afterAll(async()=>{await db.teacherRegistry.deleteMany({where:{id:{in:[teacher,other]}}});await db.$disconnect();await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));delete process.env.I2_PLATFORM_CONFIG_JSON;});

describe('I2 fixed examination reception and registration',()=>{
  it('reports a missing validator without an unhandled stdin pipe error', async () => {
    await expect(strictParse(Buffer.alloc(1024 * 1024, 65), 'nonexistent-i2-python-for-test')).rejects.toMatchObject({ code: 'i2_validator_unavailable' });
  });
  it('uses pinned strict parsing and the independent canonical golden vector',async()=>{
    const value=await canonical({z:1.25,a:'e\u0301',b:-0},python);
    expect(value.toString()).toBe('{"a":"é","b":0,"z":1.25}');
    expect(hash(value)).toBe('936439eca530f1e36bf2e26fac27e057d8a83bf6e77c893ab2b15f0a713043e3');
    for(const raw of ['{"x":1,"x":2}','{"é":1,"e\\u0301":2}','{"x":9007199254740992}','\ufeff{}'])await expect(strictParse(Buffer.from(raw),python)).rejects.toMatchObject({code:'i2_invalid'});
    await expect(canonical({value:Infinity},python)).rejects.toMatchObject({code:'i2_invalid'});
    await validatePackage(fixture,python);
    const bad=structuredClone(fixture);bad.resources.pop();await expect(validatePackage(bad,python)).rejects.toMatchObject({code:'i2_invalid'});
    expect(Number.isNaN(strictTimestamp('2026-02-30T10:00:00Z'))).toBe(true);
    expect(Number.isNaN(strictTimestamp('2026-10-27T24:00:00Z'))).toBe(true);
  },30000);
  it('persists full encrypted bytes and immutable receive facts, registers one exam under concurrency and service recreation',async()=>{
    const {id,e,result}=await receive();
    expect(callbackCount).toBeGreaterThan(0);
    expect(result).toMatchObject({registrationState:'pending',registrationReceipt:null});
    expect(await db.teachingContentDocument.count({where:{teacherId:teacher,kind:'exam'}})).toBe(0);
    const stored=await db.i2AssessmentPackage.findUniqueOrThrow({where:{id}});
    expect(stored.packageCiphertext).toMatch(/^enc:v1:/);expect(stored.packageCiphertext).not.toContain(fixture.resources[0].bytesBase64);
    const results=await Promise.all(Array.from({length:6},()=>register(id)));
    expect(new Set(results.map(r=>r.receipt.examId)).size).toBe(1);
    expect(await db.teachingContentDocument.count({where:{teacherId:teacher,kind:'exam'}})).toBe(1);
    expect(results[0].document.payload.questions).toHaveLength(3);
    expect(results[0].receipt.items.map(i=>i.itemId)).toEqual(fixture.payload.releaseSnapshot.items.map(i=>i.itemId));
    const replay=await service().receive(Buffer.from(JSON.stringify({...fixture,envelope:{...e,transferId:randomUUID(),attemptId:randomUUID()}})));
    expect(replay).toMatchObject({registrationState:'registered',receiveReceipt:result.found?result.receiveReceipt:{}});
    expect(await service().query(e)).toEqual(replay);
  },60000);
  it('distinguishes persistent explicit refusal from infrastructure unknown and retains the original attempt',async()=>{
    state='withdrawn';const e=envelope();
    const denied=await service().receive(Buffer.from(JSON.stringify({...fixture,envelope:e})));
    expect(denied).toMatchObject({found:true,registrationState:'rejected',receiveReceipt:{status:'rejected'}});
    state='available';expect(await service().query(e)).toEqual(denied);
    const unknown=envelope();unavailable=true;
    await expect(service().receive(Buffer.from(JSON.stringify({...fixture,envelope:unknown})))).rejects.toMatchObject({code:'i2_authority_unavailable',status:503});
    expect(await service().query(unknown)).toEqual({found:false});
    unavailable=false;expect((await receive(fixture,unknown)).result).toMatchObject({registrationState:'pending'});
  },60000);
  it('rechecks at registration, permits authorized withdrawn history and never resurrects observed publication revocation',async()=>{
    const {id}=await receive();state='withdrawn';
    await expect(register(id,'denied-operation')).rejects.toMatchObject({code:'i2_authority_denied'});
    expect(await db.teachingContentDocument.count({where:{teacherId:teacher}})).toBe(0);
    state='available';const saved=await register(id);state='withdrawn';
    expect((await content().get({teacherId:teacher,id:saved.document.id})).ok).toBe(true);
    state='revoked';await expect(service().get({teacherId:teacher,id})).rejects.toMatchObject({code:'i2_authority_denied'});
    expect(await db.i2AssessmentRevocation.count({where:{teacherId:teacher}})).toBe(1);
    state='available';await expect(service().get({teacherId:teacher,id})).rejects.toMatchObject({code:'i2_access_revoked'});
    expect((await content().get({teacherId:teacher,id:saved.document.id})).ok).toBe(false);
    expect((await content().context({teacherId:teacher}))).toMatchObject({ok:true,value:{items:[]}});
    expect(await service().registration({teacherId:teacher,id})).toMatchObject({found:true,receipt:{examId:saved.document.id}});
    const another=structuredClone(fixture);another.payload.assessmentRef.id=randomUUID();another.payloadDigest=hash(await canonical(another.payload,python));
    const blocked=await service().receive(Buffer.from(JSON.stringify({...another,envelope:envelope(another)})));
    expect(blocked).toMatchObject({registrationState:'rejected',receiveReceipt:{error:{code:'i2_access_revoked'}}});
  },60000);
  it('freezes all generic content writes and version insertion while local exams keep their original behavior',async()=>{
    const {id}=await receive();const saved=await register(id);
    const mutation={teacherId:teacher,id:saved.document.id,expectedVersion:1,requestId:'frozen-write'};
    expect(await content().update({...mutation,payload:{title:'mutated',questions:saved.document.payload.questions}})).toMatchObject({ok:false});
    expect(await content().remove({...mutation,requestId:'frozen-delete'})).toMatchObject({ok:false});
    expect(await content().restore({...mutation,requestId:'frozen-restore'})).toMatchObject({ok:false});
    await expect(db.teachingContentDocument.update({where:{id:saved.document.id},data:{version:2}})).rejects.toThrow();
    await expect(db.teachingContentVersion.create({data:{teacherId:teacher,documentId:saved.document.id,version:2,snapshotCiphertext:'not-written'}})).rejects.toThrow();
    const normal=await content().create({teacherId:teacher,requestId:'normal-create',kind:'exam',payload:{title:'ordinary',questions:[{id:'1',fullScore:5,type:'single',knowledgePoints:['力']} ]}});
    if(!normal.ok)throw new Error('normal create failed');
    const ordinaryVersion=await db.teachingContentVersion.findUniqueOrThrow({where:{documentId_version:{documentId:normal.value.id,version:1}}});
    await expect(db.teachingContentVersion.update({where:{id:ordinaryVersion.id},data:{documentId:saved.document.id,version:2}})).rejects.toThrow(/I2 frozen examination/);
    expect(await db.teachingContentVersion.findUnique({where:{id:ordinaryVersion.id}})).toMatchObject({documentId:normal.value.id,version:1});
    expect(await content().update({teacherId:teacher,id:normal.value.id,requestId:'normal-update',expectedVersion:1,payload:{...normal.value.payload,title:'ordinary changed'}})).toMatchObject({ok:true,value:{version:2}});
    const disabled=await service().deactivate({teacherId:teacher,id,requestId:'disable'});
    expect(disabled).toMatchObject({controlState:'disabled'});
    expect(await service().deactivate({teacherId:teacher,id,requestId:'disable'})).toEqual(disabled);
  },60000);
  it('pins transport across trusted mapping reassignment and request IDs across actions',async()=>{
    const {id,e}=await receive();
    await service().deactivate({teacherId:teacher,id,requestId:'stable-op'});
    await expect(register(id,'stable-op')).rejects.toMatchObject({code:'i2_operation_conflict'});
    const changed=createI2AssessmentService({getClient:async()=>db,config:{...config,bindings:[{...binding,platformTeacherId:other}]}});
    await expect(changed.receive(Buffer.from(JSON.stringify({...fixture,envelope:e})))).rejects.toMatchObject({code:'i2_transport_conflict'});
    await expect(service().get({teacherId:other,id})).rejects.toMatchObject({code:'i2_not_found'});
  },30000);
  it('rolls SQL failure back to pending and recovers the same reserved operation without duplicate exam',async()=>{
    const {id}=await receive();
    await db.$executeRawUnsafe(`CREATE FUNCTION c31_fail_registration() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."state"='registered' THEN RAISE EXCEPTION 'synthetic SQL failure'; END IF; RETURN NEW; END $$`);
    await db.$executeRawUnsafe('CREATE TRIGGER c31_fail_registration BEFORE UPDATE ON "I2AssessmentPackage" FOR EACH ROW EXECUTE FUNCTION c31_fail_registration()');
    try{await expect(register(id,'sql-retry')).rejects.toThrow();}finally{await db.$executeRawUnsafe('DROP TRIGGER c31_fail_registration ON "I2AssessmentPackage"');await db.$executeRawUnsafe('DROP FUNCTION c31_fail_registration()');}
    expect(await db.teachingContentDocument.count({where:{teacherId:teacher}})).toBe(0);
    expect(await db.i2AssessmentPackage.findUnique({where:{id}})).toMatchObject({state:'pending',examId:null});
    const retried=await register(id,'sql-retry');expect(retried.receipt.operationId).toBe('sql-retry');
    expect(await db.teachingContentDocument.count({where:{teacherId:teacher}})).toBe(1);
  },60000);
});
