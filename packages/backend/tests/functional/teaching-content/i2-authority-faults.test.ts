import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createI2AssessmentService, type Envelope, type I2Config, type AuthorityResult } from '../../../src/features/teaching-content/i2-assessments/index.js';
import { onlineAuthority } from '../../../src/features/teaching-content/i2-assessments/authority.js';
import { trustedI2Now } from '../../../src/features/teaching-content/i2-assessments/clock.js';
import { validatorFailure, type I2Package } from '../../../src/features/teaching-content/i2-assessments/contract.js';

const db=new PrismaClient(),teacher='c31-fault-teacher';
const fixture=JSON.parse(readFileSync(resolve(__dirname,'../../fixtures/i2/synthetic-i2.json'),'utf8')) as I2Package;
const envelope:Envelope={contractVersion:'I2-platform/1',transferId:randomUUID(),attemptId:randomUUID(),producer:'question-bank-c2',receiverSystem:'teacher-platform-c3-isolated',teacherIdentityRef:{ownerId:'c31-fault-owner',system:'teacher-platform-c3-isolated',teacherId:'c31-fault-external',mappingRevision:1},assessmentRef:fixture.payload.assessmentRef,payloadDigest:fixture.payloadDigest};
let config:I2Config,rawReply='';
const reply=(use:'new'|'history'='new',window=59000):AuthorityResult=>({contractVersion:'I2-platform-authority/1',use,authorized:true,envelope,checkedAt:new Date().toISOString(),notAfter:new Date(Date.now()+window).toISOString(),state:'available',revokedPublicationRefs:[]});
const server=createServer((_req,res)=>{res.setHeader('content-type','application/json');res.end(rawReply);});
const service=(authorize?:(e:Envelope,use:'new'|'history')=>Promise<unknown>)=>createI2AssessmentService({getClient:async()=>db,config,authorize});
async function waitForRegistrationSqlSleep(){
  for(let n=0;n<150;n++){
    const rows=await db.$queryRawUnsafe<Array<{count:number}>>(`SELECT count(*)::int AS count FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND wait_event='PgSleep' AND query LIKE '%TeachingContentDocument%'`);
    if(rows[0].count>0)return;
    await new Promise(resolve=>setTimeout(resolve,20));
  }
  throw new Error('Registration never entered the deliberately delayed SQL write');
}
beforeAll(async()=>{
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  config={mode:'isolated',receiverSystem:'teacher-platform-c3-isolated',serviceToken:'s'.repeat(40),python:process.env.I2_TEST_PYTHON??'python',authorizeUrl:`http://127.0.0.1:${(server.address() as AddressInfo).port}/internal/i2/authorize`,authorizeToken:'a'.repeat(40),bindings:[{producer:'question-bank-c2',ownerId:'c31-fault-owner',externalTeacherId:'c31-fault-external',mappingRevision:1,platformTeacherId:teacher,active:true}]};
  await db.teacherRegistry.create({data:{id:teacher,email:'c31-fault@example.invalid',displayName:'synthetic fault teacher',passwordHash:'synthetic',databaseName:'synthetic'}});
});
afterEach(async()=>{
  await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS c31_delay ON "TeachingContentDocument"');
  await db.$executeRawUnsafe('DROP FUNCTION IF EXISTS c31_delay()');
  for(const table of ['I2AssessmentPackage','I2AssessmentAttempt','I2AssessmentOperation','I2AssessmentTransport','I2AssessmentRevocation','TeachingContentDocument'])await db.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "teacherId"=$1`,teacher);
});
afterAll(async()=>{await db.teacherRegistry.delete({where:{id:teacher}});await db.$disconnect();await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));});

describe('I2 trusted authority protocol and transaction boundaries',()=>{
  it('uses the live database clock within a long transaction and fails closed on clock faults',async()=>{
    await db.$transaction(async tx=>{
      const begin=await tx.$queryRaw<Array<{now:Date}>>`SELECT CURRENT_TIMESTAMP AS "now"`;
      const first=await trustedI2Now(tx);
      await tx.$executeRawUnsafe('SELECT pg_sleep(0.04)');
      const last=await trustedI2Now(tx);
      const end=await tx.$queryRaw<Array<{now:Date}>>`SELECT CURRENT_TIMESTAMP AS "now"`;
      expect(last.getTime()-first.getTime()).toBeGreaterThanOrEqual(20);
      expect(begin[0].now.getTime()).toBe(end[0].now.getTime());
    });
    const response=reply();
    const hostClock=vi.spyOn(Date,'now').mockReturnValue(0);
    try {expect(await onlineAuthority({getClient:async()=>db,config,authorize:async()=>response},envelope,'new')).toEqual(response);}
    finally {hostClock.mockRestore();}
    for(const output of [[{now:'2026-10-27'}],[{now:new Date('invalid')}],[]]){
      const broken={$queryRaw:async()=>output} as unknown as Pick<PrismaClient,'$queryRaw'>;
      await expect(trustedI2Now(broken)).rejects.toMatchObject({code:'i2_clock_unavailable',status:503});
    }
  });
  it('does not sign a persistent refusal when the teacher is disabled between package validation and authorization',async()=>{
    let bindingChecks=0,releaseBinding:()=>void=()=>{},bindingReached:()=>void=()=>{};
    const blocked=new Promise<void>(resolve=>{releaseBinding=resolve;});
    const reached=new Promise<void>(resolve=>{bindingReached=resolve;});
    const registry=db.$extends({query:{teacherRegistry:{async findFirst({args,query}){
      if(++bindingChecks===3){bindingReached();await blocked;}
      return query(args);
    }}}}) as unknown as PrismaClient;
    const svc=createI2AssessmentService({getClient:async()=>db,getOwnerClient:async()=>db,registryClient:registry,config,authorize:async(_e,use)=>reply(use)});
    const sending=svc.receive(Buffer.from(JSON.stringify({...fixture,envelope})));
    const settled=sending.then(value=>({value}),error=>({error}));
    await reached;
    await db.teacherRegistry.update({where:{id:teacher},data:{status:'disabled'}});
    releaseBinding();
    try {
      expect(await settled).toMatchObject({error:{code:'i2_teacher_inactive',status:403}});
      expect(await db.i2AssessmentAttempt.count({where:{teacherId:teacher}})).toBe(0);
      expect(await db.i2AssessmentPackage.count({where:{teacherId:teacher}})).toBe(0);
    } finally {await db.teacherRegistry.update({where:{id:teacher},data:{status:'active'}});}
    expect(await svc.query(envelope)).toEqual({found:false});
  },30000);
  it('returns the same disabled error before authorization and when another request disables the pending package',async()=>{
    const base=service(async(_e,use)=>reply(use));
    const received=await base.receive(Buffer.from(JSON.stringify({...fixture,envelope})));
    if(!received.found||received.receiveReceipt.status!=='received')throw new Error('receive failed');
    const id=received.receiveReceipt.packageId;
    const during=service(async(_e,use)=>{await base.deactivate({teacherId:teacher,id,requestId:'disable-during'});return reply(use);});
    await expect(during.register({teacherId:teacher,id,requestId:'register-during-disable',payloadDigest:fixture.payloadDigest})).rejects.toMatchObject({code:'i2_disabled'});
    await expect(base.register({teacherId:teacher,id,requestId:'register-after-disable',payloadDigest:fixture.payloadDigest})).rejects.toMatchObject({code:'i2_disabled'});
    expect(await db.teachingContentDocument.count({where:{teacherId:teacher}})).toBe(0);
  },30000);
  it('keeps validator timeout, launch, signal and resource failures unknown',()=>{
    for(const error of [{code:'ENOENT'},{code:'EACCES'},{code:'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'},{code:1,killed:true},{code:1,signal:'SIGTERM'},{code:3},{code:1,stderr:'ModuleNotFoundError'}]){
      try{validatorFailure(error);throw new Error('failure expected');}catch(e){expect(e).toMatchObject({code:'i2_validator_unavailable',status:503});}
    }
    try{validatorFailure({code:1,stderr:'I2 invalid input'});throw new Error('failure expected');}catch(e){expect(e).toMatchObject({code:'i2_invalid',status:409});}
  });
  it('keeps malformed/duplicate callback JSON unknown and distinguishes exact expiry from protocol errors',async()=>{
    const base=reply();const opts={getClient:async()=>db,config};
    for(const raw of ['{"authorized":true','{"authorized":true,"authorized":false}',JSON.stringify({...base,use:'history'}),'x'.repeat(70000)]){
      rawReply=raw;await expect(onlineAuthority(opts,envelope,'new')).rejects.toMatchObject({code:'i2_authority_invalid',status:503});
    }
    const cases:Array<[Partial<AuthorityResult>,string]>= [
      [{checkedAt:'2026-02-30T10:00:00Z'},'i2_authority_invalid'],
      [{checkedAt:'2026-10-27T24:00:00Z'},'i2_authority_invalid'],
      [{checkedAt:'2026-10-27T10:00:00'},'i2_authority_invalid'],
      [{checkedAt:new Date(Date.now()+5000).toISOString()},'i2_authority_invalid'],
      [{checkedAt:new Date(Date.now()-5000).toISOString(),notAfter:new Date(Date.now()-1000).toISOString()},'i2_authority_expired'],
      [{notAfter:new Date(Date.now()+65000).toISOString()},'i2_authority_invalid'],
      [{state:'revoked',authorized:false,revokedPublicationRefs:[]},'i2_authority_invalid'],
    ];
    for(const [patch,code]of cases){
      const value={...reply(),...patch};
      await expect(onlineAuthority({...opts,authorize:async()=>value},envelope,'new')).rejects.toMatchObject({code});
    }
    expect(await db.i2AssessmentAttempt.count({where:{teacherId:teacher}})).toBe(0);
  },30000);
  it('rolls back exam and mapping if the grant expires during final SQL work',async()=>{
    const received=await service(async(_e,use)=>reply(use)).receive(Buffer.from(JSON.stringify({...fixture,envelope})));
    if(!received.found||received.receiveReceipt.status!=='received')throw new Error('receive failed');
    const id=received.receiveReceipt.packageId;
    await db.$executeRawUnsafe("CREATE FUNCTION c31_delay() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(1.2); RETURN NEW; END $$");
    await db.$executeRawUnsafe('CREATE TRIGGER c31_delay BEFORE INSERT ON "TeachingContentDocument" FOR EACH ROW EXECUTE FUNCTION c31_delay()');
    const saving=service(async(_e,use)=>reply(use,600)).register({teacherId:teacher,id,requestId:'deadline',payloadDigest:fixture.payloadDigest});
    const outcome=saving.then(value=>({value}),error=>({error}));
    await waitForRegistrationSqlSleep();
    expect(await outcome).toMatchObject({error:{code:'i2_authority_expired'}});
    expect(await db.teachingContentDocument.count({where:{teacherId:teacher}})).toBe(0);
    expect(await db.i2AssessmentPackage.findUnique({where:{id}})).toMatchObject({state:'pending',examId:null,registrationReceiptCiphertext:null});
  },30000);
  it('preserves another request publication revocation while a registration is doing asynchronous SQL work',async()=>{
    const received=await service(async(_e,use)=>reply(use)).receive(Buffer.from(JSON.stringify({...fixture,envelope})));
    if(!received.found||received.receiveReceipt.status!=='received')throw new Error('receive failed');
    const id=received.receiveReceipt.packageId;
    await db.$executeRawUnsafe("CREATE FUNCTION c31_delay() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(1.2); RETURN NEW; END $$");
    await db.$executeRawUnsafe('CREATE TRIGGER c31_delay BEFORE INSERT ON "TeachingContentDocument" FOR EACH ROW EXECUTE FUNCTION c31_delay()');
    let grantIssued:()=>void=()=>{};const issued=new Promise<void>(resolve=>{grantIssued=resolve;});
    const attempt=service(async(_e,use)=>{grantIssued();return reply(use);}).register({teacherId:teacher,id,requestId:'revoke-race',payloadDigest:fixture.payloadDigest});
    const settled=attempt.then(value=>({value}),error=>({error}));
    await issued;
    await waitForRegistrationSqlSleep();
    const observer=service(async(_e,use)=>({...reply(use),authorized:false,state:'revoked',revokedPublicationRefs:[fixture.payload.releaseSnapshot.items[0].questionPublicationRef]}));
    await expect(observer.get({teacherId:teacher,id})).rejects.toMatchObject({code:'i2_authority_denied'});
    expect(await settled).toMatchObject({error:{code:'i2_access_revoked'}});
    expect(await db.teachingContentDocument.count({where:{teacherId:teacher}})).toBe(0);
    expect(await db.i2AssessmentRevocation.count({where:{teacherId:teacher}})).toBe(1);
    expect(await db.i2AssessmentPackage.findUnique({where:{id}})).toMatchObject({state:'pending',accessState:'revoked',examId:null});
  },30000);
  it('keeps restored issued receipts immutable and exposes a separate real local mapping',async()=>{
    const svc=service(async(_e,use)=>reply(use));
    const received=await svc.receive(Buffer.from(JSON.stringify({...fixture,envelope})));
    if(!received.found||received.receiveReceipt.status!=='received')throw new Error('receive failed');
    const originalId=received.receiveReceipt.packageId;
    const saved=await svc.register({teacherId:teacher,id:originalId,requestId:'original-save',payloadDigest:fixture.payloadDigest});
    const original=await db.i2AssessmentPackage.findUniqueOrThrow({where:{id:originalId}});
    const originalExam=await db.teachingContentDocument.findUniqueOrThrow({where:{id:saved.receipt.examId}});
    const restoredId=randomUUID(),restoredExamId=randomUUID();
    await db.$transaction(async tx=>{
      await tx.i2AssessmentPackage.delete({where:{id:originalId}});
      await tx.teachingContentDocument.delete({where:{id:originalExam.id}});
      await tx.teachingContentDocument.create({data:{...originalExam,id:restoredExamId}});
      await tx.i2AssessmentPackage.create({data:{...original,id:restoredId,examId:restoredExamId,accessState:'unknown'}});
      await tx.i2AssessmentAttempt.updateMany({where:{packageId:originalId},data:{packageId:restoredId}});
      await tx.i2AssessmentOperation.updateMany({where:{packageId:originalId},data:{packageId:restoredId}});
    });
    const audit=await svc.registration({teacherId:teacher,id:restoredId});
    expect(audit).toMatchObject({restoredIdentity:true,receipt:saved.receipt,localMapping:{examId:restoredExamId,documentVersion:1,items:saved.receipt.items}});
    const detail=await svc.get({teacherId:teacher,id:restoredId});
    expect(detail).toMatchObject({registrationReceipt:saved.receipt,receiveReceipt:received.receiveReceipt,localMapping:{examId:restoredExamId}});
    await expect(svc.query(envelope)).rejects.toMatchObject({code:'i2_restored_identity'});
    await expect(svc.query({...envelope,transferId:randomUUID(),attemptId:randomUUID()})).rejects.toMatchObject({code:'i2_restored_identity'});
    await expect(svc.register({teacherId:teacher,id:restoredId,requestId:'restore-replay',payloadDigest:fixture.payloadDigest})).rejects.toMatchObject({code:'i2_restored_identity'});
  },30000);
});
