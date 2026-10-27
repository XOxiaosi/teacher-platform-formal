import { randomUUID } from 'node:crypto';
import type { I2AssessmentPackage, PrismaClient } from '@prisma/client';
import { createContentRuntime, type ContentTx } from '../runtime.js';
import { requireDeadline } from './authority.js';
import { trustedI2Now } from './clock.js';
import { canonical, hash, strictParse, validatePackage, type I2Package } from './contract.js';
import { parseI2Config } from './config.js';
import { checkBinding, checkOnline, hasRevocation } from './policy.js';
import { frozenExamPayload } from './projection.js';
import { exact, fault, I2Fault, RECEIVER, same, TRANSPORT, validateEnvelope, type Envelope, type I2Options, type ReceiveReceipt, type ReceiptBase, type ReceiptQuery, type RegistrationReceipt } from './types.js';

export function createI2AssessmentService(input: I2Options) {
  const options = { ...input, config:parseI2Config(JSON.stringify(input.config)) };
  const runtime = createContentRuntime(options);
  async function withOwner<T>(teacherId: string, operation: (db:PrismaClient)=>Promise<T>):Promise<T> {
    if (!options.getOwnerClient) {
      if (options.registryClient) fault('i2_tenant_unavailable','teacherIdentityRef','教师数据库路由未连接',503);
      return operation(await options.getClient());
    }
    const lease = await options.getOwnerClient(teacherId);
    if ('client' in lease) { try { return await operation(lease.client); } finally { await lease.release(); } }
    return operation(lease);
  }
  const identity = (e:Envelope) => hash(JSON.stringify([e.producer,e.assessmentRef.system,e.assessmentRef.id,e.assessmentRef.releaseVersion]));
  const attempt = (e:Envelope) => `${e.producer}:${e.transferId}:${e.attemptId}`;
  const fingerprint = async (value:unknown) => hash(await canonical(value,options.config.python));
  const base = (e:Envelope, teacherId:string):ReceiptBase => ({contractVersion:TRANSPORT,receiptId:randomUUID(),receiverSystem:RECEIVER,producer:'question-bank-c2',teacherIdentityRef:e.teacherIdentityRef,platformTeacherId:teacherId,assessmentRef:e.assessmentRef,payloadDigest:e.payloadDigest,transport:{transferId:e.transferId,attemptId:e.attemptId}});
  async function lock(tx:ContentTx,key:string) { await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${`i2:${key}`}))`; }
  async function reserveOperation(db:PrismaClient,teacherId:string,requestId:string,packageId:string,fp:string) {
    await db.$transaction(async tx=>{
      await lock(tx,`operation:${teacherId}:${requestId}`);
      const old=await tx.i2AssessmentOperation.findUnique({where:{teacherId_requestId:{teacherId,requestId}}});
      if(old&&old.fingerprint!==fp) fault('i2_operation_conflict','requestId','操作编号已用于其他请求');
      if(!old) await tx.i2AssessmentOperation.create({data:{teacherId,requestId,packageId,fingerprint:fp,resultCiphertext:runtime.encrypt({pending:true}),createdAtTs:await runtime.now(tx)}});
    });
  }
  async function own(db:PrismaClient,teacherId:string,id:string) {
    const row = await db.i2AssessmentPackage.findFirst({where:{id,teacherId}});
    if (!row) fault('i2_not_found','packageId','交接材料不存在',404);
    await checkBinding(options,runtime.decrypt<Envelope>(row.envelopeCiphertext),teacherId);
    return row;
  }
  function result(row:I2AssessmentPackage):ReceiptQuery {
    return { found:true,receiveReceipt:runtime.decrypt<ReceiveReceipt>(row.receiveReceiptCiphertext),registrationState:row.state === 'registered' ? 'registered':'pending',registrationReceipt:row.registrationReceiptCiphertext ? runtime.decrypt<RegistrationReceipt>(row.registrationReceiptCiphertext):null };
  }
  function restoredIdentity(row:I2AssessmentPackage):boolean {
    const received=runtime.decrypt<ReceiveReceipt>(row.receiveReceiptCiphertext);
    const registered=row.registrationReceiptCiphertext?runtime.decrypt<RegistrationReceipt>(row.registrationReceiptCiphertext):null;
    return received.platformTeacherId!==row.teacherId || (received.status==='received'&&received.packageId!==row.id)
      || !!registered&&(registered.platformTeacherId!==row.teacherId||registered.packageId!==row.id||registered.examId!==row.examId||registered.documentVersion!==row.documentVersion);
  }
  function requireOriginalIdentity(row:I2AssessmentPackage) {
    if(restoredIdentity(row))fault('i2_restored_identity','packageId','该材料为迁移恢复记录，请查询原签发事实及本地恢复映射；不能重新解释为本次运输或登记',409);
  }
  async function localMapping(db:PrismaClient,row:I2AssessmentPackage) {
    if(!row.examId)return null;
    const document=await db.teachingContentDocument.findFirst({where:{id:row.examId,teacherId:row.teacherId,kind:'exam',version:row.documentVersion??0}});
    if(!document)fault('i2_mapping_missing','examId','冻结试卷本地映射缺失',503);
    const payload=runtime.dto(document).payload;
    const questions=payload.questions as Array<{itemId:string,id:string}>;
    return {examId:row.examId,documentVersion:row.documentVersion,items:questions.map(q=>({itemId:q.itemId,questionId:q.id}))};
  }
  async function query(e:unknown):Promise<ReceiptQuery> {
    validateEnvelope(e); const teacherId = await checkBinding(options,e); const fp = await fingerprint(e);
    const shared = options.registryClient ?? await options.getClient();
    const pin = await shared.i2AssessmentTransport.findUnique({where:{attemptKey:attempt(e)}});
    if (pin && (pin.teacherId !== teacherId || pin.fingerprint !== fp)) fault('i2_transport_conflict','envelope','运输尝试已绑定另一对象');
    return withOwner(teacherId,async db => {
      const row = await db.i2AssessmentPackage.findUnique({where:{teacherId_identityKey:{teacherId,identityKey:identity(e)}}});
      if (row && row.payloadDigest === e.payloadDigest) {
        requireOriginalIdentity(row);
        const old = runtime.decrypt<Envelope>(row.envelopeCiphertext);
        if (!same(old.teacherIdentityRef,e.teacherIdentityRef)) fault('i2_teacher_binding','teacherIdentityRef','既有交接绑定不可变更',403);
        return result(row);
      }
      const previous = await db.i2AssessmentAttempt.findUnique({where:{teacherId_attemptKey:{teacherId,attemptKey:attempt(e)}}});
      if (!previous) return {found:false};
      if (previous.fingerprint !== fp) fault('i2_transport_conflict','envelope','运输尝试已绑定另一对象');
      const receipt = runtime.decrypt<ReceiveReceipt>(previous.receiptCiphertext);
      return {found:true,receiveReceipt:receipt,registrationState:receipt.status === 'rejected' ? 'rejected':'pending',registrationReceipt:null};
    });
  }
  async function receive(raw:Buffer):Promise<ReceiptQuery> {
    const value = await strictParse(raw,options.config.python);
    if (!exact(value,['payload','payloadDigest','resources','envelope'])) fault('i2_invalid','package','交接结构无效');
    const e = value.envelope; validateEnvelope(e);
    const teacherId = await checkBinding(options,e), fp = await fingerprint(e);
    const shared = options.registryClient ?? await options.getClient();
    await shared.$transaction(async tx => {
      await lock(tx,`transport:${attempt(e)}`);
      const pin = await tx.i2AssessmentTransport.findUnique({where:{attemptKey:attempt(e)}});
      if (pin && (pin.teacherId !== teacherId || pin.fingerprint !== fp)) fault('i2_transport_conflict','envelope','运输尝试已绑定另一对象');
      if (!pin) await tx.i2AssessmentTransport.create({data:{teacherId,attemptKey:attempt(e),fingerprint:fp,createdAtTs:await runtime.now(tx)}});
    });
    return withOwner(teacherId,async db => {
      const replay = await query(e); if (replay.found) return replay;
      let pack:I2Package;
      try {
        pack = await validatePackage({payload:value.payload,payloadDigest:value.payloadDigest,resources:value.resources},options.config.python);
        if (pack.payloadDigest !== e.payloadDigest || !same(pack.payload.assessmentRef,e.assessmentRef)) fault('i2_invalid','payloadDigest','交接身份与固定包不一致');
      } catch (error) {
        if (!(error instanceof I2Fault) || error.status >= 500 || ['i2_teacher_binding','i2_teacher_inactive'].includes(error.code)) throw error;
        return reject(db,e,teacherId,fp,error);
      }
      // Transport and formal registration each require a fresh new-use check.
      // Receiving still creates only pending material, never a formal exam.
      const pendingId = randomUUID();
      let grant;
      try {
        grant = await checkOnline(options,runtime,db,{id:pendingId,teacherId,accessState:'unknown',envelopeCiphertext:runtime.encrypt(e),packageCiphertext:runtime.encrypt(pack)},'new');
      } catch (error) {
        if (!(error instanceof I2Fault) || error.status >= 500 || ['i2_teacher_binding','i2_teacher_inactive'].includes(error.code)) throw error;
        return reject(db,e,teacherId,fp,error);
      }
      return db.$transaction(async tx => {
        await lock(tx,`${teacherId}:${identity(e)}`);
        await checkBinding(options,e,teacherId);
        const old = await tx.i2AssessmentPackage.findUnique({where:{teacherId_identityKey:{teacherId,identityKey:identity(e)}}});
        if (old) {
          requireOriginalIdentity(old);
          if (old.payloadDigest !== e.payloadDigest) return rejectIn(tx,e,teacherId,fp,new I2Fault('i2_digest_conflict','payloadDigest','该固定版本已接收不同摘要'));
          if (!same(runtime.decrypt<Envelope>(old.envelopeCiphertext).teacherIdentityRef,e.teacherIdentityRef)) fault('i2_teacher_binding','teacherIdentityRef','既有交接绑定不可变更',403);
          await tx.i2AssessmentAttempt.upsert({where:{teacherId_attemptKey:{teacherId,attemptKey:attempt(e)}},create:{teacherId,attemptKey:attempt(e),fingerprint:fp,packageId:old.id,receiptCiphertext:old.receiveReceiptCiphertext,createdAtTs:await runtime.now(tx)},update:{}});
          return result(old);
        }
        requireDeadline(grant.authority,await trustedI2Now(tx));
        const id = pendingId, now = await runtime.now(tx);
        const receipt:ReceiveReceipt = {...base(e,teacherId),phase:'receive',status:'received',receivedAt:now.toISOString(),packageId:id};
        const row = await tx.i2AssessmentPackage.create({data:{id,teacherId,identityKey:identity(e),payloadDigest:e.payloadDigest,envelopeCiphertext:runtime.encrypt(e),packageCiphertext:runtime.encrypt(pack),receiveReceiptCiphertext:runtime.encrypt(receipt),receivedAtTs:now,updatedAtTs:now,accessState:grant.authority.state}});
        await tx.i2AssessmentAttempt.create({data:{teacherId,attemptKey:attempt(e),fingerprint:fp,packageId:id,receiptCiphertext:row.receiveReceiptCiphertext,createdAtTs:now}});
        await checkBinding(options,e,teacherId);
        if(await hasRevocation(options,db,teacherId,e,pack)) fault('i2_access_revoked','authorization','该来源访问权限已撤销',403);
        requireDeadline(grant.authority,await trustedI2Now(tx));
        return result(row);
      },{timeout:30000});
    });
  }
  async function rejectIn(tx:ContentTx,e:Envelope,teacherId:string,fp:string,error:I2Fault):Promise<ReceiptQuery> {
    await lock(tx,`attempt:${teacherId}:${attempt(e)}`);
    await checkBinding(options,e,teacherId);
    const accepted=await tx.i2AssessmentPackage.findUnique({where:{teacherId_identityKey:{teacherId,identityKey:identity(e)}}});
    if(accepted&&accepted.payloadDigest===e.payloadDigest) {
      requireOriginalIdentity(accepted);
      if(!same(runtime.decrypt<Envelope>(accepted.envelopeCiphertext).teacherIdentityRef,e.teacherIdentityRef)) fault('i2_teacher_binding','teacherIdentityRef','既有交接绑定不可变更',403);
      return result(accepted);
    }
    const previous = await tx.i2AssessmentAttempt.findUnique({where:{teacherId_attemptKey:{teacherId,attemptKey:attempt(e)}}});
    if (previous) {
      if (previous.fingerprint !== fp) fault('i2_transport_conflict','envelope','运输尝试已绑定另一对象');
      const receipt=runtime.decrypt<ReceiveReceipt>(previous.receiptCiphertext);
      if(receipt.status==='received'&&previous.packageId) {
        const row=await tx.i2AssessmentPackage.findUnique({where:{id:previous.packageId}});
        if(row)return result(row);
      }
      return {found:true,receiveReceipt:receipt,registrationState:receipt.status==='rejected'?'rejected':'pending',registrationReceipt:null};
    }
    const now=await runtime.now(tx);
    const receipt:ReceiveReceipt={...base(e,teacherId),phase:'receive',status:'rejected',rejectedAt:now.toISOString(),error:{code:error.code,field:error.field,message:error.message}};
    await tx.i2AssessmentAttempt.create({data:{teacherId,attemptKey:attempt(e),fingerprint:fp,receiptCiphertext:runtime.encrypt(receipt),createdAtTs:now}});
    return {found:true,receiveReceipt:receipt,registrationState:'rejected',registrationReceipt:null};
  }
  async function reject(db:PrismaClient,e:Envelope,teacherId:string,fp:string,error:I2Fault) { return db.$transaction(tx=>rejectIn(tx,e,teacherId,fp,error)); }
  function summary(row:I2AssessmentPackage) {
    const pack=runtime.decrypt<I2Package>(row.packageCiphertext);
    return {id:row.id,title:pack.payload.releaseSnapshot.title,assessmentRef:runtime.decrypt<Envelope>(row.envelopeCiphertext).assessmentRef,payloadDigest:row.payloadDigest,state:row.state,controlState:row.controlState,accessState:row.accessState,receivedAt:row.receivedAtTs.toISOString(),examId:row.examId,documentVersion:row.documentVersion,itemCount:pack.payload.releaseSnapshot.items.length,totalScore:pack.payload.releaseSnapshot.totalScore};
  }
  async function list(input:{teacherId:string}) { return withOwner(input.teacherId,async db=> {
    const rows=await db.i2AssessmentPackage.findMany({where:{teacherId:input.teacherId},orderBy:{receivedAtTs:'desc'}});
    const items=[];
    for(const row of rows) {
      try { await checkOnline(options,runtime,db,row,'history'); items.push(summary(await own(db,input.teacherId,row.id))); }
      catch(error) {
        if (!(error instanceof I2Fault)) throw error;
        if(error.code==='i2_teacher_binding'||error.code==='i2_teacher_inactive') throw error;
        const observed=await db.i2AssessmentPackage.findUnique({where:{id:row.id},select:{accessState:true}});
        // Minimal audit entries never contain a title or question content.
        items.push({id:row.id,state:row.state,controlState:row.controlState,accessState:observed?.accessState==='revoked'?'revoked':error.status>=500?'unknown':observed?.accessState??'unknown',payloadDigest:row.payloadDigest,receivedAt:row.receivedAtTs.toISOString(),examId:row.examId,documentVersion:row.documentVersion,unavailable:true,error:{code:error.code,field:error.field,message:error.message}});
      }
    }
    return {items};
  }); }
  async function get(input:{teacherId:string,id:string}) { return withOwner(input.teacherId,async db=> {
    const row=await own(db,input.teacherId,input.id); const {pack,envelope}=await checkOnline(options,runtime,db,row,'history');
    return {...summary(await own(db,input.teacherId,input.id)),envelope,releaseSnapshot:pack.payload.releaseSnapshot,resourceManifest:pack.payload.resourceManifest,...(result(row).found?result(row):{}),localMapping:await localMapping(db,row),restoredIdentity:restoredIdentity(row)};
  }); }
  async function registration(input:{teacherId:string,id:string}) {return withOwner(input.teacherId,async db=>{
    const row=await own(db,input.teacherId,input.id);
    return {found:!!row.registrationReceiptCiphertext,receipt:row.registrationReceiptCiphertext?runtime.decrypt<RegistrationReceipt>(row.registrationReceiptCiphertext):null,localMapping:await localMapping(db,row),restoredIdentity:restoredIdentity(row)};
  });}
  async function register(input:{teacherId:string,id:string,requestId:string,payloadDigest:string}) {return withOwner(input.teacherId,async db=>{
    if(!/^[A-Za-z0-9_.:-]{1,160}$/.test(input.requestId)) fault('i2_invalid','requestId','登记请求编号无效');
    const fp=await fingerprint({action:'register',...input});
    const initial=await own(db,input.teacherId,input.id);
    requireOriginalIdentity(initial);
    if(initial.payloadDigest!==input.payloadDigest) fault('i2_digest_conflict','payloadDigest','登记摘要与接收材料不一致');
    await reserveOperation(db,input.teacherId,input.requestId,input.id,fp);
    // Replayed success is an audit query. Its document is only returned after a
    // fresh history check; revocation cannot leak old encrypted result content.
    if(initial.state==='registered') {
      const old=await db.i2AssessmentOperation.findUnique({where:{teacherId_requestId:{teacherId:input.teacherId,requestId:input.requestId}}});
      if(old&&old.fingerprint!==fp) fault('i2_operation_conflict','requestId','操作编号已用于其他请求');
      await checkOnline(options,runtime,db,initial,'history');
      return {receipt:runtime.decrypt<RegistrationReceipt>(initial.registrationReceiptCiphertext!),document:runtime.dto((await db.teachingContentDocument.findUnique({where:{id:initial.examId!}}))!)};
    }
    if(initial.controlState!=='active') fault('i2_disabled','packageId','材料已停用，不能登记');
    const {pack,envelope,authority}=await checkOnline(options,runtime,db,initial,'new');
    return db.$transaction(async tx=>{
      await lock(tx,`${input.teacherId}:${initial.identityKey}`); await lock(tx,`operation:${input.teacherId}:${input.requestId}`);
      const oldOp=await tx.i2AssessmentOperation.findUnique({where:{teacherId_requestId:{teacherId:input.teacherId,requestId:input.requestId}}});
      if(oldOp&&oldOp.fingerprint!==fp) fault('i2_operation_conflict','requestId','操作编号已用于其他请求');
      const row=await tx.i2AssessmentPackage.findFirst({where:{id:input.id,teacherId:input.teacherId}});
      if(!row) fault('i2_not_found','packageId','交接材料不存在',404);
      if(row.controlState!=='active') fault('i2_disabled','packageId','材料已停用，不能登记');
      if(row.accessState==='revoked') fault('i2_access_revoked','authorization','该来源访问权限已撤销',403);
      await checkBinding(options,envelope,input.teacherId);
      requireDeadline(authority,await trustedI2Now(tx));
      if(row.state==='registered') return {receipt:runtime.decrypt<RegistrationReceipt>(row.registrationReceiptCiphertext!),document:runtime.dto((await tx.teachingContentDocument.findUnique({where:{id:row.examId!}}))!)};
      const now=await runtime.now(tx), examId=randomUUID(), items=pack.payload.releaseSnapshot.items.map(i=>({itemId:i.itemId,questionId:randomUUID()}));
      const payload=frozenExamPayload(pack,envelope,row.id,items);
      const document=await tx.teachingContentDocument.create({data:{id:examId,teacherId:input.teacherId,kind:'exam',visibility:'private',version:1,payloadCiphertext:runtime.encrypt(payload),createdAtTs:now,updatedAtTs:now}});
      const dto=await runtime.snapshot(tx,document,now);
      const received=runtime.decrypt<ReceiveReceipt>(row.receiveReceiptCiphertext);
      const receipt:RegistrationReceipt={...base(envelope,input.teacherId),phase:'registration',status:'registered',registeredAt:now.toISOString(),packageId:row.id,receiveReceiptId:received.receiptId,operationId:input.requestId,examId,documentVersion:1,items};
      await tx.i2AssessmentPackage.update({where:{id:row.id},data:{examId,documentVersion:1,state:'registered',registrationReceiptCiphertext:runtime.encrypt(receipt),registeredAtTs:now,updatedAtTs:now}});
      await tx.i2AssessmentOperation.update({where:{teacherId_requestId:{teacherId:input.teacherId,requestId:input.requestId}},data:{resultCiphertext:runtime.encrypt({receipt,document:dto})}});
      await checkBinding(options,envelope,input.teacherId);
      if(await hasRevocation(options,db,input.teacherId,envelope,pack)) fault('i2_access_revoked','authorization','该来源访问权限已撤销',403);
      requireDeadline(authority,await trustedI2Now(tx));
      return {receipt,document:dto};
    },{timeout:30000});
  });}
  async function deactivate(input:{teacherId:string,id:string,requestId:string}) {return withOwner(input.teacherId,async db=>{
    if(!/^[A-Za-z0-9_.:-]{1,160}$/.test(input.requestId)) fault('i2_invalid','requestId','停用请求编号无效');
    const fp=await fingerprint({action:'disable',...input}); const initial=await own(db,input.teacherId,input.id);
    await reserveOperation(db,input.teacherId,input.requestId,input.id,fp);
    return db.$transaction(async tx=>{
      await lock(tx,`${input.teacherId}:${initial.identityKey}`);await lock(tx,`operation:${input.teacherId}:${input.requestId}`);
      const old=await tx.i2AssessmentOperation.findUnique({where:{teacherId_requestId:{teacherId:input.teacherId,requestId:input.requestId}}});
      if(old) {if(old.fingerprint!==fp)fault('i2_operation_conflict','requestId','操作编号已用于其他请求');const replay=runtime.decrypt<{pending?:boolean}>(old.resultCiphertext);if(!replay.pending)return replay;}
      const row=await tx.i2AssessmentPackage.update({where:{id:initial.id},data:{controlState:'disabled',updatedAtTs:await runtime.now(tx)}});
      const value={id:row.id,state:row.state,controlState:row.controlState};
      await tx.i2AssessmentOperation.update({where:{teacherId_requestId:{teacherId:input.teacherId,requestId:input.requestId}},data:{resultCiphertext:runtime.encrypt(value)}});return value;
    });
  });}
  return {receive,query,list,get,register,registration,deactivate};
}
export type I2AssessmentService=ReturnType<typeof createI2AssessmentService>;
