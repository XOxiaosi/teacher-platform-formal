import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,appendFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {createFieldCipher} from '../../backend/dist/shared/field-encryption/index.js';
import {createDeactivationRequestStore} from '../lib/deactivation-request-store.mjs';
test('POSIX request CAS serializes concurrent accept, repairs a torn tail and preserves encrypted owner binding',{skip:process.platform==='win32'},async()=>{
 const root=await mkdtemp(join(tmpdir(),'c31-request-cas-')),cipher=createFieldCipher(randomBytes(32)),instance={systemIdentifier:'123',sharedDatabaseOid:'456',host:'127.0.0.1',port:'23451',teacherDatabaseName:'teacher_db_synthetic',teacherDatabaseOid:'789'},ownerId='synthetic_owner';
 try{const store=createDeactivationRequestStore({root,cipher,now:()=>new Date()}),answers=await Promise.all(Array.from({length:6},()=>store.accept({ownerId,instance,requestId:randomUUID()})));assert.equal(new Set(answers.map(row=>row.receiptCredential)).size,1);assert.equal(new Set(answers.map(row=>row.request.requestId)).size,1);const accepted=answers[0],scope=accepted.receiptCredential.split('.')[1],path=join(root,scope,'registry.log');assert.equal((await readFile(path,'utf8')).trim().split('\n').length,1);await appendFile(path,'{"torn":');const claim=await store.claim({ownerId,instance,requestId:accepted.request.requestId});assert.equal(claim.attempt,1);await store.finish({ownerId,instance,requestId:accepted.request.requestId,attemptId:claim.attemptId,status:'unknown'});await assert.rejects(()=>store.claim({ownerId,instance,requestId:accepted.request.requestId}),/unknown/);const restarted=createDeactivationRequestStore({root,cipher,now:()=>new Date()});assert.equal((await restarted.getResult({receiptCredential:accepted.receiptCredential})).status,'unknown');const raw=await readFile(path,'utf8');assert.ok(!raw.includes(ownerId));assert.ok(!raw.includes(accepted.receiptCredential));assert.equal((await stat(root)).mode&0o777,0o700);assert.equal((await stat(path)).mode&0o777,0o600);
 }finally{await rm(root,{recursive:true,force:true});}
});
