import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readdir,writeFile,stat,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {createFieldCipher} from '../../backend/dist/shared/field-encryption/index.js';
import {windowsEvidenceAcl} from '../lib/deactivation-permissions.mjs';
const {createDeactivationRequestStore}=await import('../lib/deactivation-request-store.mjs');
const fields=['PRIVACY_DEACTIVATION_REQUEST_ROOT','BACKUP_ROOT'];
async function permission(path){if(process.platform!=='win32')return {mode:(await stat(path)).mode&0o777};const value=await windowsEvidenceAcl(path,{directory:true});return {owner:value.owner,protected:value.protected,rules:value.rules};}
for(const scenario of ['empty-root','blank-root','empty-env','blank-env','empty-backup','blank-backup'])test(`${scenario} refuses before any request FS write or cwd ACL change`,async t=>{
 const sandbox=await mkdtemp(join(tmpdir(),'c31-request-config-')),cwd=process.cwd(),prior=Object.fromEntries(fields.map(key=>[key,process.env[key]]));
 try{
  await writeFile(join(sandbox,'sentinel'),'private synthetic sandbox');const beforeFiles=await readdir(sandbox),before=await permission(sandbox);process.chdir(sandbox);delete process.env.PRIVACY_DEACTIVATION_REQUEST_ROOT;process.env.BACKUP_ROOT=join(sandbox,'valid-backup');
  const options={cipher:createFieldCipher(randomBytes(32)),now:()=>new Date()},instance={systemIdentifier:'1',sharedDatabaseOid:'2',host:'127.0.0.1',port:'23451',teacherDatabaseName:'teacher_db_synthetic',teacherDatabaseOid:'3'};
  if(scenario==='empty-root')options.root='';if(scenario==='blank-root')options.root='  \t';if(scenario==='empty-env')process.env.PRIVACY_DEACTIVATION_REQUEST_ROOT='';if(scenario==='blank-env')process.env.PRIVACY_DEACTIVATION_REQUEST_ROOT=' \t ';if(scenario==='empty-backup')process.env.BACKUP_ROOT='';if(scenario==='blank-backup')process.env.BACKUP_ROOT=' \t ';
  let rejection;try{await createDeactivationRequestStore(options).accept({ownerId:'synthetic',requestId:randomUUID(),instance});}catch(error){rejection=error;}
  const afterFiles=await readdir(sandbox),after=await permission(sandbox);t.diagnostic(JSON.stringify({scenario,fsUnchanged:JSON.stringify(beforeFiles)===JSON.stringify(afterFiles),permissionsUnchanged:JSON.stringify(before)===JSON.stringify(after)}));
  assert.equal(rejection?.code,'deactivation_request_config');assert.deepEqual(afterFiles,beforeFiles);assert.deepEqual(after,before);
 }finally{for(const key of fields){if(prior[key]===undefined)delete process.env[key];else process.env[key]=prior[key];}process.chdir(cwd);assert.ok(resolve(sandbox).startsWith(resolve(tmpdir())));await rm(sandbox,{recursive:true,force:true});}
});
