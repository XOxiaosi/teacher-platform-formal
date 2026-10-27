import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCipheriv,randomBytes,randomUUID,createHash} from 'node:crypto';
import {mkdtemp,readdir,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PrismaClient} from '@prisma/client';
import {main as exportReadable} from '../scripts/export-teacher-readable.mjs';
import {main as exportStored} from '../scripts/export-teacher-data.mjs';
import {inspectImport,restoreImport} from '../lib/teacher-import.mjs';
if(!process.env.TEACHER_PLATFORM_ISOLATED_TEST_HARNESS?.startsWith('teacher-platform-pg17:'))throw new Error('Synthetic PostgreSQL harness required');
const seal=value=>{const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',Buffer.from(process.env.ENCRYPTION_KEY,'hex'),iv);const bytes=Buffer.concat([cipher.update(JSON.stringify(value)),cipher.final()]);return `enc:v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${bytes.toString('base64')}`;};

test('readable export fails closed for orphan frozen data, receipt-only I2, and real committed interleavings; staged plaintext is removed',async()=>{
  const db=new PrismaClient(),root=await mkdtemp(join(tmpdir(),'ops-export-race-')),owner=`race_${randomUUID().replaceAll('-','')}`;
  try {
    await db.teacherRegistry.create({data:{id:owner,email:`${owner}@example.invalid`,displayName:'race',passwordHash:'synthetic',databaseName:'teacher_platform'}});
    await db.memo.create({data:{teacherId:owner,title:'ordinary',content:seal('ordinary text')}});
    const out=join(root,'raced');
    await assert.rejects(()=>exportReadable(['--teacher-id',owner,'--out',out,'--zip'],{afterTable:async table=>{
      if(table==='AINote')await db.teachingContentDocument.create({data:{teacherId:owner,kind:'exam',payloadCiphertext:seal({frozen:true,questions:[{id:'q1',sourceQuestion:{secret:'must-not-export'}}]})}});
    }}),/I2资料/);
    assert.deepEqual(await readdir(join(out,'tables')),[],'all staged plaintext table files are removed');
    await assert.rejects(()=>readFile(`${out}.zip`),{code:'ENOENT'});
    await db.teachingContentDocument.deleteMany({where:{teacherId:owner}});
    const late=join(root,'late');
    await assert.rejects(()=>exportReadable(['--teacher-id',owner,'--out',late,'--zip'],{afterTable:async table=>{
      if(table==='I2AssessmentRevocation')await db.i2AssessmentRevocation.create({data:{teacherId:owner,publicationKey:'late-publication',identityFingerprint:'scope'}});
    }}),/I2资料/);
    assert.deepEqual(await readdir(join(late,'tables')),[]);
    await db.i2AssessmentRevocation.deleteMany({where:{teacherId:owner}});
    await db.i2AssessmentAttempt.create({data:{teacherId:owner,attemptKey:'rejected-only',fingerprint:'f',receiptCiphertext:seal({status:'rejected'})}});
    await assert.rejects(()=>exportReadable(['--teacher-id',owner,'--out',join(root,'receipt-only'),'--zip']),/I2资料/);
  }finally {
    for(const name of ['i2AssessmentAttempt','i2AssessmentRevocation','teachingContentDocument','memo'])await db[name].deleteMany({where:{teacherId:owner}});
    await db.teacherRegistry.deleteMany({where:{id:owner}});await db.$disconnect();await rm(root,{recursive:true,force:true});
  }
});

test('stored authorization is checked before decryption and again at commit; lifecycle lock excludes concurrent deactivation',async()=>{
  const db=new PrismaClient(),other=new PrismaClient(),root=await mkdtemp(join(tmpdir(),'ops-import-authority-'));
  const owners=[`auth_src_${randomUUID().replaceAll('-','')}`,`auth_dst_${randomUUID().replaceAll('-','')}`];
  try {
    for(const id of owners)await db.teacherRegistry.create({data:{id,email:`${id}@example.invalid`,displayName:'auth',passwordHash:'synthetic',databaseName:'teacher_platform'}});
    await db.student.create({data:{teacherId:owners[0],name:'synthetic student',grade:'初一'}});
    const out=join(root,'stored');await exportStored(['--teacher-id',owners[0],'--out',out,'--zip']);const bytes=await readFile(`${out}.zip`);
    const digest=createHash('sha256').update(bytes).digest('hex');let inspected;
    await assert.rejects(()=>inspectImport(bytes,{sourceEnvironment:{},authorizeStored:async context=>{inspected=context;return false;}}),/未执行解密/);
    assert.deepEqual(inspected,{sourceTeacherId:owners[0],bundleDigest:digest});
    await assert.rejects(()=>inspectImport(bytes,{sourceEnvironment:{},authorizeStored:async()=>{throw new Error('trusted authority unavailable');}}),/trusted authority unavailable/);
    const bundle=await inspectImport(bytes,{authorizeStored:async()=>true});let count=0;
    await assert.rejects(()=>restoreImport(db,owners[1],bundle,process.env,{authorizeRestore:async context=>{assert.equal(context.bundleDigest,digest);return ++count===1;}}),/授权已失效/);
    assert.equal(await db.student.count({where:{teacherId:owners[1]}}),0,'late authorization denial rolls back all target data');
    let deletion,completed=false;
    await restoreImport(db,owners[1],bundle,process.env,{authorizeRestore:async()=>{
      if(++count===4){
        deletion=other.$transaction(async tx=>{await tx.$queryRawUnsafe('SELECT 1 FROM pg_advisory_xact_lock(20261002,17)');await tx.teacherRegistry.update({where:{id:owners[0]},data:{status:'deactivating'}});completed=true;});
        await new Promise(resolve=>setTimeout(resolve,100));assert.equal(completed,false,'exclusive deactivation cannot pass the shared import lock before commit');
      }
      return true;
    }});
    await deletion;assert.equal(completed,true);assert.equal(await db.student.count({where:{teacherId:owners[1]}}),1);
  }finally {
    await db.student.deleteMany({where:{teacherId:{in:owners}}});await db.webMutationReceipt.deleteMany({where:{teacherId:{in:owners}}});await db.teacherRegistry.deleteMany({where:{id:{in:owners}}});await db.$disconnect();await other.$disconnect();await rm(root,{recursive:true,force:true});
  }
});
