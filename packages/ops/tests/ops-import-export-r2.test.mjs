import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCipheriv,randomBytes,randomUUID,createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PrismaClient} from '@prisma/client';
import {main as exportReadable} from '../scripts/export-teacher-readable.mjs';
import {main as exportStored} from '../scripts/export-teacher-data.mjs';
import {inspectImport,restoreImport,targetImportState,readImportZip} from '../lib/teacher-import.mjs';
import {createStoreOnlyZip} from '../lib/zip-writer.mjs';
import {psqlMaintenance,withDatabase,runMigrateDeploy,quoteIdentifier,quoteLiteral} from '../lib/pg-utils.mjs';
if(!process.env.TEACHER_PLATFORM_ISOLATED_TEST_HARNESS?.startsWith('teacher-platform-pg17:'))throw new Error('Synthetic PostgreSQL harness required');
const suffix=()=>randomUUID().replaceAll('-','');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const account=(db,id,databaseName='teacher_platform')=>db.teacherRegistry.create({data:{id,email:`${id}@example.invalid`,displayName:'R2 synthetic',passwordHash:'synthetic',databaseName}});
const seal=value=>{const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',Buffer.from(process.env.ENCRYPTION_KEY,'hex'),iv);const data=Buffer.concat([cipher.update(value),cipher.final()]);return `enc:v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${data.toString('base64')}`;};

test('partial readable plaintext write is removed; deleted and deleting empty media paths export as deleted facts',async()=>{
  const db=new PrismaClient(),owner=`r2_export_${suffix()}`,root=await mkdtemp(join(tmpdir(),'ops-r2-export-'));
  try {
    await account(db,owner);await db.memo.create({data:{teacherId:owner,title:'ordinary',content:seal('private synthetic text')}});
    const failed=join(root,'failed');let partial=false;
    await assert.rejects(()=>exportReadable(['--teacher-id',owner,'--out',failed,'--zip'],{writeFileContents:async(file,value,path)=>{
      if(path.endsWith('memo.jsonl')){await file.writeFile(value.slice(0,17));partial=true;const error=new Error('injected partial disk write');error.code='EIO';throw error;}
      await file.writeFile(value);
    }}),/injected partial disk write/);
    assert.equal(partial,true);assert.deepEqual(await readdir(join(failed,'tables')),[]);
    await assert.rejects(()=>readFile(`${failed}.zip`),{code:'ENOENT'});
    for(const status of ['deleted','deleting'])await db.mediaAsset.create({data:{teacherId:owner,mediaType:'image',mimeType:'image/png',sizeBytes:0,sha256:hash(''),originalPath:'',originalRetentionStatus:status,orphanStatus:'active'}});
    const out=join(root,'deleted');await exportReadable(['--teacher-id',owner,'--out',out,'--zip']);
    const manifest=JSON.parse(await readFile(join(out,'manifest.json'),'utf8'));
    assert.equal(manifest.media.length,2);assert.ok(manifest.media.every(item=>item.status==='deleted'&&!item.path));
  }finally {
    for(const model of ['memo','mediaAsset'])await db[model].deleteMany({where:{teacherId:owner}});
    await db.teacherRegistry.deleteMany({where:{id:owner}});await db.$disconnect();await rm(root,{recursive:true,force:true});
  }
});

test('relabeled stored backups reject field ciphertext and TPMEDENC media instead of double encrypting',async()=>{
  const db=new PrismaClient(),owner=`r2_encoding_${suffix()}`,root=await mkdtemp(join(tmpdir(),'ops-r2-encoding-'));
  const previous=process.env.STORAGE_LOCAL_ROOT;process.env.STORAGE_LOCAL_ROOT=join(root,'source-storage');
  try {
    await account(db,owner);await db.memo.create({data:{teacherId:owner,title:'ordinary',content:seal('must remain encrypted')}});
    async function relabel(out,name){
      const entries=await readImportZip(await readFile(`${out}.zip`)),manifest=JSON.parse(entries.get('manifest.json'));
      Object.assign(manifest,{version:'1.2',representation:'readable',complete:true,scope:'records_and_media'});entries.set('manifest.json',Buffer.from(JSON.stringify(manifest)));
      const path=join(root,name);await createStoreOnlyZip({outputPath:path,entries:[...entries].map(([name,data])=>({name,data})),exclusive:true});return readFile(path);
    }
    const field=join(root,'field');await exportStored(['--teacher-id',owner,'--out',field,'--zip']);
    await assert.rejects(async()=>inspectImport(await relabel(field,'fake-readable-field.zip')),/仍含字段密文/);
    await db.memo.deleteMany({where:{teacherId:owner}});
    const key=`media/${owner}/asset/original`,bytes=Buffer.concat([Buffer.from('TPMEDENC'),randomBytes(64)]);
    await mkdir(join(process.env.STORAGE_LOCAL_ROOT,`media/${owner}/asset`),{recursive:true});await writeFile(join(process.env.STORAGE_LOCAL_ROOT,key),bytes);
    await db.mediaAsset.create({data:{teacherId:owner,mediaType:'image',mimeType:'image/png',sizeBytes:bytes.length,sha256:hash(bytes),originalPath:key}});
    const media=join(root,'media');await exportStored(['--teacher-id',owner,'--out',media,'--zip']);
    await assert.rejects(async()=>inspectImport(await relabel(media,'fake-readable-media.zip')),/仍含加密媒体/);
  }finally {
    await db.memo.deleteMany({where:{teacherId:owner}});await db.mediaAsset.deleteMany({where:{teacherId:owner}});await db.teacherRegistry.deleteMany({where:{id:owner}});await db.$disconnect();
    if(previous===undefined)delete process.env.STORAGE_LOCAL_ROOT;else process.env.STORAGE_LOCAL_ROOT=previous;await rm(root,{recursive:true,force:true});
  }
});

test('target actual database is bound to registry; private restores need explicit registry; attempt-only packages still check source authority',async()=>{
  const db=new PrismaClient(),source=`r2_source_${suffix()}`,target=`r2_target_${suffix()}`,database=`teacher_db_r2_${suffix()}`;
  const url=new URL(process.env.DATABASE_URL),root=await mkdtemp(join(tmpdir(),'ops-r2-target-'));let tenant;
  try {
    psqlMaintenance(withDatabase(url,'postgres'),`CREATE DATABASE ${quoteIdentifier(database)}`);runMigrateDeploy(withDatabase(url,database));
    tenant=new PrismaClient({datasources:{db:{url:withDatabase(url,database).toString()}}});
    await account(db,source);await account(db,target,database);await db.student.create({data:{teacherId:source,name:'synthetic',grade:'初一'}});
    const out=join(root,'stored');await exportStored(['--teacher-id',source,'--out',out,'--zip']);const bytes=await readFile(`${out}.zip`),bundle=await inspectImport(bytes);
    await assert.rejects(()=>targetImportState(db,target,bundle.digest),/数据库与教师注册身份不一致/);
    await assert.rejects(()=>targetImportState(tenant,target,bundle.digest),/跨库恢复必须显式/);
    assert.equal(await targetImportState(tenant,target,bundle.digest,{registryClient:db}),'empty');
    await assert.rejects(()=>restoreImport(db,target,bundle,process.env,{registryClient:db}),/数据库与教师注册身份不一致/);
    assert.equal(await db.student.count({where:{teacherId:target}}),0);assert.equal(await tenant.student.count({where:{teacherId:target}}),0);
    const onlyAttempt={...bundle,tables:structuredClone(bundle.tables)};onlyAttempt.tables.I2AssessmentAttempt=[{id:'rejected-attempt',teacherId:source,attemptKey:'rejected',fingerprint:'f',packageId:null,receiptCiphertext:{status:'rejected'},createdAtTs:new Date().toISOString()}];
    await db.teacherRegistry.update({where:{id:source},data:{status:'deactivating'}});
    await assert.rejects(()=>restoreImport(tenant,target,onlyAttempt,process.env,{registryClient:db}),/来源教师已注销/);
    assert.equal(await tenant.i2AssessmentAttempt.count(),0);await db.teacherRegistry.update({where:{id:source},data:{status:'active'}});
    class AuthorityError extends Error{constructor(status){super('exact trusted authority error');this.status=status;}}
    for(const status of [403,503]){
      const error=new AuthorityError(status);let context;
      await assert.rejects(()=>inspectImport(bytes,{sourceEnvironment:{},authorizeStored:async value=>{context=value;throw error;}}),value=>value===error&&value.status===status);
      assert.deepEqual(context,{sourceTeacherId:source,bundleDigest:hash(bytes)});
      await assert.rejects(()=>restoreImport(tenant,target,bundle,process.env,{registryClient:db,authorizeRestore:async()=>{throw error;}}),value=>value===error);
      let calls=0;await assert.rejects(()=>restoreImport(tenant,target,bundle,process.env,{registryClient:db,authorizeRestore:async value=>{
        assert.deepEqual(value,{sourceTeacherId:source,targetTeacherId:target,bundleDigest:hash(bytes),representation:'stored_encoding'});
        if(++calls===2)throw error;return true;
      }}),value=>value===error);
      assert.equal(calls,2);assert.equal(await tenant.student.count(),0);
    }
    await restoreImport(tenant,target,bundle,process.env,{registryClient:db,authorizeRestore:async()=>true});assert.equal(await tenant.student.count(),1);assert.equal(await db.student.count({where:{teacherId:target}}),0);
    process.stdout.write(JSON.stringify({check:'actual-ops-callback-order',rawZipSha256:hash(bytes),representation:'stored_encoding',beforeDecryptStatusPropagation:[403,503],beforeWriteStatusPropagation:[403,503],beforeCommitStatusPropagation:[403,503],sourceTeacherId:source,targetTeacherId:target,targetDatabase:database})+'\n');
  }finally {
    if(tenant)await tenant.$disconnect();await db.student.deleteMany({where:{teacherId:{in:[source,target]}}});await db.teacherRegistry.deleteMany({where:{id:{in:[source,target]}}});await db.$disconnect();
    psqlMaintenance(withDatabase(url,'postgres'),`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=${quoteLiteral(database)} AND pid<>pg_backend_pid()`);psqlMaintenance(withDatabase(url,'postgres'),`DROP DATABASE IF EXISTS ${quoteIdentifier(database)}`);await rm(root,{recursive:true,force:true});
  }
});
