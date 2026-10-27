import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,writeFile,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readDeactivationJournal} from '../scripts/deactivate-teacher.mjs';
import {appendPrivateJournal} from '../lib/deactivation-journal.mjs';
test('POSIX shared journal readers wait for repair writer and retain concurrent facts',{skip:process.platform==='win32'},async()=>{
const root=await mkdtemp(join(tmpdir(),'c31-posix-journal-')),path=join(root,'registry.log'),lock=join(root,'registry.lock');
try{
 await writeFile(path,'{"teacherId":"synthetic","sequence":0}\n');await writeFile(lock,'');
 const code=`const fs=require('fs');fs.appendFileSync(process.argv[1],'{"partial":');console.log('locked');setTimeout(()=>{fs.writeFileSync(process.argv[1],'{"teacherId":"synthetic","sequence":0}\\n{"teacherId":"synthetic","sequence":1}\\n')},350);setTimeout(()=>process.exit(),450);`;
 const child=spawn('flock',['--exclusive',lock,process.execPath,'-e',code,path],{stdio:['ignore','pipe','inherit']});
 const ended=new Promise(resolve=>child.once('close',resolve));
 await new Promise((resolve,reject)=>{child.stdout.once('data',resolve);child.once('error',reject)});
 const now=Date.now(),rows=await readDeactivationJournal(root,'synthetic');
 await ended;
 assert.ok(Date.now()-now>=300,'reader bypassed writer exclusive flock');assert.equal(rows.length,2,'reader returned pre-repair tail instead of locked snapshot');
 await writeFile(path,(await readFile(path,'utf8'))+'{"incomplete":');
 const jobs=[];for(let i=2;i<14;i++){jobs.push(appendPrivateJournal(root,{teacherId:'synthetic',sequence:i,text:'合成登记簿并发事实'}));jobs.push(readDeactivationJournal(root,'synthetic').then(rows=>assert.ok(rows.every(row=>Number.isInteger(row.sequence)))));}
 await Promise.all(jobs);const final=await readDeactivationJournal(root,'synthetic');assert.equal(final.length,14);assert.equal(new Set(final.map(row=>row.sequence)).size,14);assert.ok(final.filter(row=>row.sequence>=2).every(row=>row.text==='合成登记簿并发事实'));
 const dying=spawn('flock',['--exclusive','--no-fork',lock,process.execPath,'-e',`require('fs').appendFileSync(process.argv[1],'{"crashed":');console.log('partial');setTimeout(()=>{},10000)`,path],{stdio:['ignore','pipe','inherit']});const died=new Promise(resolve=>dying.once('close',resolve));await new Promise(resolve=>dying.stdout.once('data',resolve));dying.kill('SIGKILL');await died;assert.equal((await readDeactivationJournal(root,'synthetic')).length,14);await appendPrivateJournal(root,{teacherId:'synthetic',sequence:14});assert.equal((await readDeactivationJournal(root,'synthetic')).length,15);
 await writeFile(path,'{"teacherId":"synthetic","sequence":0}\ninvalid-middle\n{"teacherId":"synthetic","sequence":1}\n');await assert.rejects(()=>readDeactivationJournal(root,'synthetic'),/锁定读取失败/);
 assert.equal((await stat(root)).mode&0o777,0o700);assert.equal((await stat(path)).mode&0o777,0o600);assert.equal((await stat(lock)).mode&0o777,0o600);
}finally{await rm(root,{recursive:true,force:true});}

});
