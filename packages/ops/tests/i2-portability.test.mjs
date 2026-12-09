import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createCipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { main as exportReadable } from '../scripts/export-teacher-readable.mjs';
import { main as exportStored } from '../scripts/export-teacher-data.mjs';
import { inspectImport, restoreImport, readImportZip } from '../lib/teacher-import.mjs';
import { decryptReadableJson, decryptReadableMedia } from '../lib/teacher-export-readable.mjs';
import { assertI2ImportDependencies } from '../lib/restore-i2.mjs';
import { deleteTeacherRecord } from '../scripts/deactivate-teacher.mjs';
import { createI2AssessmentService } from '../../backend/dist/features/teaching-content/i2-assessments/index.js';
import { identityFingerprint,publicationKey } from '../../backend/dist/features/teaching-content/i2-assessments/policy.js';
import { createStoreOnlyZip } from '../lib/zip-writer.mjs';

if (!process.env.TEACHER_PLATFORM_ISOLATED_TEST_HARNESS?.startsWith('teacher-platform-pg17:')) throw new Error('Synthetic PostgreSQL harness required');
function seal(value,trailingWhitespaceBytes=0) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', Buffer.from(process.env.ENCRYPTION_KEY, 'hex'), iv);
  const bytes = Buffer.concat([cipher.update(JSON.stringify(value)+' '.repeat(trailingWhitespaceBytes)), cipher.final()]);
  return `enc:v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${bytes.toString('base64')}`;
}
function sealMedia(value,key) {
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
  const data=Buffer.concat([cipher.update(value),cipher.final()]);
  return Buffer.concat([Buffer.from('TPMEDENC'),Buffer.from([1]),iv,cipher.getAuthTag(),data]);
}

test('I2 full snapshot/resources, frozen mapping and both receipt phases round trip with new owner/key; no revived authorization', async () => {
  const pythonCommand = process.env.I2_TEST_PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
  const python = execFileSync(pythonCommand, ['-I', '-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim();
  const db = new PrismaClient(), root = await mkdtemp(join(tmpdir(), 'i2-portable-'));
  const source = `i2_src_${randomUUID().replaceAll('-', '')}`, target = `i2_dst_${randomUUID().replaceAll('-', '')}`;
  const owners = [source,target];
  const previous = {MEDIA_ENCRYPTION_KEY:process.env.MEDIA_ENCRYPTION_KEY,STORAGE_LOCAL_ROOT:process.env.STORAGE_LOCAL_ROOT,I2_PLATFORM_CONFIG_JSON:process.env.I2_PLATFORM_CONFIG_JSON};
  process.env.MEDIA_ENCRYPTION_KEY=randomBytes(32).toString('hex'); process.env.STORAGE_LOCAL_ROOT=join(root,'source-storage');
  try {
    for (const id of owners) await db.teacherRegistry.create({ data: { id, email: `${id}@example.invalid`, displayName: 'Synthetic I2', passwordHash: 'synthetic', databaseName: 'teacher_platform' } });
    const resourceBytes = Buffer.from('synthetic complete I2 resource bytes\u0000\u001f');
    const mediaPath=`media/${source}/asset/original`,chunks=[`media/${source}/asset/c1`,`media/${source}/asset/c2`];
    await mkdir(join(process.env.STORAGE_LOCAL_ROOT,`media/${source}/asset`),{recursive:true});
    for (const [index,part] of [resourceBytes.subarray(0,11),resourceBytes.subarray(11)].entries()) await writeFile(join(process.env.STORAGE_LOCAL_ROOT,chunks[index]),sealMedia(part,Buffer.from(process.env.MEDIA_ENCRYPTION_KEY,'hex')));
    await db.mediaAsset.create({data:{teacherId:source,mediaType:'image',mimeType:'image/png',sizeBytes:resourceBytes.length,sha256:createHash('sha256').update(resourceBytes).digest('hex'),originalPath:mediaPath,chunkPaths:chunks,encryptionVersion:'aes-256-gcm'}});
    const body=JSON.parse(await readFile(new URL('../../backend/tests/fixtures/i2/synthetic-i2.json',import.meta.url),'utf8'));
    const envelope={contractVersion:'I2-platform/1',transferId:randomUUID(),attemptId:randomUUID(),producer:'question-bank-c2',receiverSystem:'teacher-platform-c3-isolated',teacherIdentityRef:{ownerId:'ops-owner',system:'teacher-platform-c3-isolated',teacherId:'ops-external',mappingRevision:1},assessmentRef:body.payload.assessmentRef,payloadDigest:body.payloadDigest};
    const config={mode:'isolated',receiverSystem:envelope.receiverSystem,serviceToken:'s'.repeat(40),python,authorizeUrl:'http://127.0.0.1:29999/internal/i2/authorize',authorizeToken:'a'.repeat(40),bindings:[{producer:'question-bank-c2',ownerId:'ops-owner',externalTeacherId:'ops-external',mappingRevision:1,platformTeacherId:source,active:true}]};
    process.env.I2_PLATFORM_CONFIG_JSON=JSON.stringify(config);
    const service=createI2AssessmentService({getClient:async()=>db,config,authorize:async(e,use)=>({contractVersion:'I2-platform-authority/1',use,authorized:true,envelope:e,checkedAt:new Date().toISOString(),notAfter:new Date(Date.now()+59000).toISOString(),state:'available',revokedPublicationRefs:[]})});
    const received=await service.receive(Buffer.from(JSON.stringify({...body,envelope})));
    const registered=await service.register({teacherId:source,id:received.receiveReceipt.packageId,requestId:'register-once',payloadDigest:body.payloadDigest});
    const receipt=registered.receipt,exam=registered.document;
    const pack=await db.i2AssessmentPackage.update({where:{id:received.receiveReceipt.packageId},data:{controlState:'disabled',packageCiphertext:seal(body,2*1024*1024)}});
    assert.ok(Buffer.byteLength(pack.packageCiphertext)>2*1024*1024,'valid complete package ciphertext exceeds spawnSync former 1 MiB stdout limit');
    const ordinary=await db.teachingContentDocument.create({data:{teacherId:source,kind:'exam',payloadCiphertext:seal({title:'ordinary local exam',questions:[{id:'ordinary-question',fullScore:1}]})}});
    await assert.rejects(() => exportReadable(['--teacher-id',source,'--out',join(root,'readable'),'--zip']),/实时可信授权/);
    const out = join(root, 'export'); await exportStored(['--teacher-id',source,'--out',out,'--zip']);
    const bundle = await inspectImport(await readFile(`${out}.zip`));
    assert.deepEqual(bundle.entries.get(mediaPath),resourceBytes);
    await assert.rejects(async () => inspectImport(await readFile(`${out}.zip`),{sourceEnvironment:{...process.env,ENCRYPTION_KEY:randomBytes(32).toString('hex')}}),/解密失败/);
    assert.deepEqual(bundle.tables.I2AssessmentPackage[0].packageCiphertext, body);
    let tamperIndex=0;
    const tamper=async(mutate,expected=/I2|交接包/)=> {
      const entries=await readImportZip(await readFile(`${out}.zip`)),manifest=JSON.parse(entries.get('manifest.json'));
      const tableRows=Object.fromEntries(manifest.tables.map(item=>[item.table,entries.get(item.file).toString('utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse)]));
      mutate(tableRows,manifest);
      for(const item of manifest.tables) {const bytes=Buffer.from(tableRows[item.table].map(row=>JSON.stringify(row)).join('\n')+(tableRows[item.table].length?'\n':''));entries.set(item.file,bytes);item.rows=tableRows[item.table].length;item.sha256=createHash('sha256').update(bytes).digest('hex');}
      const declared=new Set(['manifest.json','account.json',...manifest.tables.map(item=>item.file),...manifest.media.filter(item=>item.path).map(item=>item.path)]);
      for(const name of entries.keys()) if(!declared.has(name)) entries.delete(name);
      entries.set('manifest.json',Buffer.from(JSON.stringify(manifest)));
      const path=join(root,`tampered-${tamperIndex++}.zip`);await createStoreOnlyZip({outputPath:path,entries:[...entries].map(([name,data])=>({name,data})),exclusive:true});
      await assert.rejects(async()=>inspectImport(await readFile(path)),expected);
    };
    await tamper(tables=>{tables.I2AssessmentPackage[0].examId=ordinary.id;});
    await tamper(tables=>{const corrupt=structuredClone(body);corrupt.resources.pop();tables.I2AssessmentPackage[0].packageCiphertext=seal(corrupt);});
    await tamper(tables=>{const corrupt=structuredClone(body);corrupt.payload.releaseSnapshot.title+='tampered';tables.I2AssessmentPackage[0].packageCiphertext=seal(corrupt);});
    await tamper(tables=>{const row=tables.TeachingContentDocument.find(row=>row.id===exam.id),payload=structuredClone(exam.payload);payload.questions[0].fullScore++;row.payloadCiphertext=seal(payload);});
    await tamper(tables=>{const row=tables.TeachingContentDocument.find(row=>row.id===exam.id),payload=structuredClone(exam.payload);payload.questions[0].sourceQuestion={tampered:true};row.payloadCiphertext=seal(payload);});
    await tamper(tables=>{const copy=structuredClone(receipt);copy.items[0].questionId='forged-question';tables.I2AssessmentPackage[0].registrationReceiptCiphertext=seal(copy);});
    await tamper(tables=>{const version=tables.TeachingContentVersion.find(row=>row.documentId===exam.id);const snapshot=decryptReadableJson(version.snapshotCiphertext,Buffer.from(process.env.ENCRYPTION_KEY,'hex'));snapshot.payload.questions[0].fullScore++;version.snapshotCiphertext=seal(snapshot);});
    await tamper((tables,manifest)=>{manifest.version='1.2';manifest.representation='readable';manifest.complete=true;manifest.scope='records_and_media';},/可读数据包仍含字段密文/);
    await tamper((_tables,manifest)=>{manifest.tables=manifest.tables.filter(item=>!item.table.startsWith('I2Assessment'));});
    await tamper(tables=>{tables.I2AssessmentPackage=[];tables.I2AssessmentAttempt=[];tables.I2AssessmentOperation=[];});
    await assert.rejects(()=>restoreImport(db,target,{...bundle,tables:{...bundle.tables,I2AssessmentPackage:[{...bundle.tables.I2AssessmentPackage[0],examId:ordinary.id}]}}),/I2恢复校验失败/);
    const damaged = structuredClone(bundle.tables); damaged.TeachingContentDocument = [];
    assert.throws(() => assertI2ImportDependencies(damaged), /依赖缺失/);
    const changedVersion = structuredClone(bundle.tables); changedVersion.I2AssessmentPackage[0].documentVersion++;
    assert.throws(() => assertI2ImportDependencies(changedVersion), /版本不一致/);
    const newEnv = { ...process.env, ENCRYPTION_KEY: randomBytes(32).toString('hex'), MEDIA_ENCRYPTION_KEY:randomBytes(32).toString('hex'), STORAGE_LOCAL_ROOT: join(root,'fresh-storage') };
    const restored = await restoreImport(db,target,bundle,newEnv); assert.equal(restored.alreadyImported,false);
    const row = await db.i2AssessmentPackage.findFirstOrThrow({ where: { teacherId: target } });
    const key = Buffer.from(newEnv.ENCRYPTION_KEY,'hex');
    assert.notEqual(row.packageCiphertext,pack.packageCiphertext); assert.notEqual(row.examId,exam.id);
    assert.equal(row.accessState,'unknown'); assert.equal(row.controlState,'disabled'); assert.equal(row.documentVersion,1);
    assert.deepEqual(decryptReadableJson(row.packageCiphertext,key),body);
    const restoredReceipt = decryptReadableJson(row.registrationReceiptCiphertext,key);
    assert.equal(restoredReceipt.platformTeacherId,source); assert.equal(restoredReceipt.examId,exam.id,'issued registration fact is immutable');
    const importReceipt=await db.webMutationReceipt.findFirstOrThrow({where:{teacherId:target,clientRequestId:`privacy-import:${bundle.digest}`}});
    const migration=decryptReadableJson(importReceipt.ciphertext,key).restoration;
    assert.equal(migration.sourceTeacherId,source);assert.equal(migration.targetTeacherId,target);
    assert.equal(migration.i2Mappings[0].sourceExamId,exam.id);assert.equal(migration.i2Mappings[0].examId,row.examId);
    assert.equal(migration.i2Mappings[0].originalRegistrationReceipt.platformTeacherId,source);
    const op = await db.i2AssessmentOperation.findFirstOrThrow({ where: { teacherId: target } });
    assert.equal(op.packageId,row.id); assert.equal(decryptReadableJson(op.resultCiphertext,key).document.id,row.examId);
    assert.deepEqual(decryptReadableJson(op.resultCiphertext,key).receipt,receipt);
    const attempt = await db.i2AssessmentAttempt.findFirstOrThrow({ where: { teacherId: target } });
    assert.equal(attempt.packageId,row.id); assert.equal(decryptReadableJson(attempt.receiptCiphertext,key).packageId,pack.id,'issued receive fact retains original package identity');
    const media=await db.mediaAsset.findFirstOrThrow({where:{teacherId:target}});
    assert.deepEqual(decryptReadableMedia(await readFile(join(newEnv.STORAGE_LOCAL_ROOT,media.originalPath)),media,{media:Buffer.from(newEnv.MEDIA_ENCRYPTION_KEY,'hex')}),resourceBytes);
    assert.equal((await restoreImport(db,target,bundle,newEnv)).alreadyImported,true);
    const sourceStorage=process.env.STORAGE_LOCAL_ROOT;
    try {
      process.env.STORAGE_LOCAL_ROOT=newEnv.STORAGE_LOCAL_ROOT;
      const migratedOut=join(root,'migrated-backup');await exportStored(['--teacher-id',target,'--out',migratedOut,'--zip']);
      const migrated=await inspectImport(await readFile(`${migratedOut}.zip`),{sourceEnvironment:newEnv});
      assert.equal(migrated.tables.I2AssessmentPackage[0].examId,row.examId);
      assert.deepEqual(migrated.tables.I2AssessmentPackage[0].registrationReceiptCiphertext,receipt,'rebackup authenticates the independent migration mapping while retaining issued facts');
      const second=`${target}_second`;owners.push(second);
      await db.teacherRegistry.create({data:{id:second,email:`${second}@example.invalid`,displayName:'Second-hop',passwordHash:'synthetic',databaseName:'teacher_platform'}});
      await restoreImport(db,second,migrated,newEnv);
      const oldAudit=await db.webMutationReceipt.findFirstOrThrow({where:{teacherId:second,clientRequestId:`privacy-import:${bundle.digest}`}});
      assert.deepEqual(decryptReadableJson(oldAudit.ciphertext,key),decryptReadableJson(importReceipt.ciphertext,key),'second hop preserves the entire historical restoration receipt unchanged');
      const newAudit=await db.webMutationReceipt.findFirstOrThrow({where:{teacherId:second,clientRequestId:`privacy-import:${migrated.digest}`}});
      assert.equal(decryptReadableJson(newAudit.ciphertext,key).restoration.sourceTeacherId,target);
    } finally {process.env.STORAGE_LOCAL_ROOT=sourceStorage;}
    await assert.rejects(() => restoreImport(db,source,bundle), /已有业务记录/);
    const revoked = structuredClone(bundle.tables);
    const publication=body.payload.releaseSnapshot.items[0].questionPublicationRef;
    revoked.I2AssessmentRevocation=[{id:'synthetic-revocation',teacherId:source,publicationKey:publicationKey(publication),identityFingerprint:identityFingerprint(envelope),observedAtTs:new Date().toISOString()}];
    const sourceRevocation={...revoked.I2AssessmentRevocation[0],observedAtTs:new Date()};
    // Model an older backup made before the source learned this revocation.
    revoked.I2AssessmentRevocation=[];
    const revokeTarget = `${target}_revoked`; owners.push(revokeTarget);
    await db.teacherRegistry.create({data:{id:revokeTarget,email:`${revokeTarget}@example.invalid`,displayName:'Synthetic revoke',passwordHash:'synthetic',databaseName:'teacher_platform'}});
    let authorizeChecks=0;
    await restoreImport(db,revokeTarget,{ ...bundle, tables: revoked },newEnv,{authorizeRestore:async()=>{
      if(++authorizeChecks===2) await db.i2AssessmentRevocation.create({data:sourceRevocation});
      return true;
    }});
    assert.equal((await db.i2AssessmentPackage.findFirstOrThrow({ where: { teacherId: revokeTarget } })).accessState,'revoked');
    assert.equal(await db.i2AssessmentRevocation.count({where:{teacherId:revokeTarget}}),1);
    const failingOwner=`${target}_fail`;owners.push(failingOwner);
    await db.teacherRegistry.create({data:{id:failingOwner,email:`${failingOwner}@example.invalid`,displayName:'Synthetic failure',passwordHash:'synthetic',databaseName:'teacher_platform'}});
    const broken=structuredClone(revoked);broken.I2AssessmentPackage[0].receivedAtTs='invalid-timestamp';
    await assert.rejects(()=>restoreImport(db,failingOwner,{...bundle,tables:broken},newEnv));
    assert.equal(await db.i2AssessmentPackage.count({where:{teacherId:failingOwner}}),0);
    assert.equal(await db.i2AssessmentRevocation.count({where:{teacherId:failingOwner}}),1,'observed revocation survives failed business transaction');
    await db.$disconnect(); await db.$connect();
    assert.equal((await db.i2AssessmentPackage.findFirstOrThrow({ where: { teacherId: target } })).examId,row.examId);
    assert.equal(deleteTeacherRecord(new URL(process.env.DATABASE_URL),source),true);
    assert.equal(await db.i2AssessmentPackage.count({ where: { teacherId: source } }),0);
    assert.equal(await db.i2AssessmentAttempt.count({ where: { teacherId: source } }),0);
    assert.equal(await db.i2AssessmentOperation.count({ where: { teacherId: source } }),0);
    assert.equal(await db.teachingContentDocument.count({ where: { teacherId: source } }),0);
    assert.equal(await db.i2AssessmentPackage.count({ where: { teacherId: target } }),1);
    const deletedTarget=`${target}_old_deleted`;owners.push(deletedTarget);
    await db.teacherRegistry.create({data:{id:deletedTarget,email:`${deletedTarget}@example.invalid`,displayName:'Deleted source target',passwordHash:'synthetic',databaseName:'teacher_platform'}});
    await assert.rejects(()=>restoreImport(db,deletedTarget,bundle,newEnv),/来源教师已注销/);
  } finally {
    for (const delegate of ['i2AssessmentOperation','i2AssessmentAttempt','i2AssessmentPackage','i2AssessmentTransport','i2AssessmentRevocation','teachingContentReceipt','teachingContentDocument','webMutationReceipt','mediaAsset']) await db[delegate].deleteMany({ where: { teacherId: { in: owners } } });
    await db.teacherRegistry.deleteMany({ where: { id: { in: owners } } }); await db.$disconnect();
    await rm(root,{recursive:true,force:true});
    for (const [key,value] of Object.entries(previous)) {if(value===undefined)delete process.env[key];else process.env[key]=value;}
  }
});
