import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {existsSync,createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';
import {lstat,open} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {privateEvidenceDirectory,privateEvidenceFile} from './deactivation-permissions.mjs';
const exec=promisify(execFile);
export async function readPosixPrivateJournal(root,teacherId){
  const path=resolve(root,'registry.log'),lock=resolve(root,'registry.lock');
  if(!existsSync(path))return null;
  if(!(await lstat(path)).isFile())throw new Error('SAFETY_BLOCK: 注销登记簿必须为普通文件');
  if(!existsSync(lock)){const file=await open(lock,'a',0o600);await file.close();}
  await privateEvidenceFile(lock);
  const child=exec('flock',['--no-fork','--shared','--wait','10',lock,process.execPath,fileURLToPath(new URL('./deactivation-journal-worker.mjs',import.meta.url))],{encoding:'utf8',timeout:20000,maxBuffer:64*1024*1024});
  child.child.stdin?.end(JSON.stringify({path,action:'read',teacherId}));
  try{return JSON.parse((await child).stdout);}catch{throw new Error('SAFETY_BLOCK: 注销登记簿锁定读取失败');}
}
const WINDOWS_APPEND=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$until=[DateTime]::UtcNow.AddSeconds(10);$file=$null
while($null -eq $file){
  try{$file=[IO.File]::Open([string]$r.path,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)}
  catch [IO.IOException]{if([DateTime]::UtcNow -ge $until){throw 'Journal lock timeout'};Start-Sleep -Milliseconds 20}
}
try{
  if($file.Length -gt 0){
    $null=$file.Seek(-1,[IO.SeekOrigin]::End)
    if($file.ReadByte() -ne 10){
      $position=$file.Length;$boundary=0
      while($position -gt 0){
        $length=[int][Math]::Min(65536,$position);$position-=$length
        $null=$file.Seek($position,[IO.SeekOrigin]::Begin);$bytes=New-Object byte[] $length
        $read=$file.Read($bytes,0,$length)
        for($i=$read-1;$i -ge 0;$i--){if($bytes[$i] -eq 10){$boundary=$position+$i+1;break}}
        if($boundary -gt 0){break}
      }
      $file.SetLength($boundary)
    }
  }
  $cas=$r.PSObject.Properties.Name -contains 'expectedRevision';$apply=$true;$head=$null
  if($cas){
    if($file.Length -gt 4194304){throw 'CAS journal capacity exceeded'}
    $null=$file.Seek(0,[IO.SeekOrigin]::Begin)
    $reader=New-Object IO.StreamReader($file,[Text.Encoding]::UTF8,$true,1024,$true)
    try{$contents=$reader.ReadToEnd()}finally{$reader.Dispose()}
    $revision=-1
    if($contents.Trim().Length -gt 0){$head=($contents.TrimEnd([char]10).Split([char]10)[-1]|ConvertFrom-Json);$revision=[long]$head.revision}
    $apply=$revision -eq [long]$r.expectedRevision
  }
  if($apply){
  $null=$file.Seek(0,[IO.SeekOrigin]::End)
  $utf8=New-Object System.Text.UTF8Encoding($false);$data=$utf8.GetBytes([string]$r.line)
  $file.Write($data,0,$data.Length);$file.Flush($true)
  }
  if($cas){if($apply){$head=$r.line|ConvertFrom-Json};@{applied=$apply;head=$head}|ConvertTo-Json -Compress -Depth 10}
}finally{$file.Dispose()}
`;
async function writePrivateJournal(root,entry,expectedRevision){
  await privateEvidenceDirectory(root);
  const path=resolve(root,'registry.log');
  if(existsSync(path)&&!(await lstat(path)).isFile())throw new Error('SAFETY_BLOCK: 注销登记簿必须为普通文件');
  const line=`${JSON.stringify({tool:'deactivate-teacher',...entry})}\n`;
  let child;
  if(process.platform==='win32'){
    child=exec('powershell.exe',['-NoProfile','-NonInteractive','-Command',WINDOWS_APPEND],{windowsHide:true,encoding:'utf8',timeout:20000,maxBuffer:65536});
    child.child.stdin?.on('error',()=>{});
    child.child.stdin?.end(JSON.stringify({path,line,expectedRevision}).replace(/[^\x00-\x7f]/g,c=>`\\u${c.charCodeAt(0).toString(16).padStart(4,'0')}`));
  }else{
    const lock=resolve(root,'registry.lock');
    if(!existsSync(lock)){const file=await open(lock,'a',0o600);await file.close();}
    await privateEvidenceFile(lock);
    child=exec('flock',['--no-fork','--exclusive','--wait','10',lock,process.execPath,fileURLToPath(new URL('./deactivation-journal-worker.mjs',import.meta.url))],{encoding:'utf8',timeout:20000,maxBuffer:65536});
    child.child.stdin?.end(JSON.stringify({path,line,expectedRevision}));
  }
  let output;try{output=await child;}catch{throw new Error('SAFETY_BLOCK: 注销登记簿锁定写入失败，未批准继续');}
  await privateEvidenceFile(path);
  return expectedRevision===undefined?path:JSON.parse(output.stdout.replace(/^\uFEFF/,''));
}
export function appendPrivateJournal(root,entry){return writePrivateJournal(root,entry);}
export function compareAndAppendPrivateJournal(root,expectedRevision,entry){
  if(!Number.isSafeInteger(expectedRevision)||expectedRevision< -1||entry.revision!==expectedRevision+1)throw new Error('SAFETY_BLOCK: invalid journal CAS revision');
  return writePrivateJournal(root,entry,expectedRevision);
}

export async function readPrivateJournal(rootDir,teacherId) {
  if(process.platform!=='win32')return readPosixPrivateJournal(rootDir,teacherId);
  const path=resolve(rootDir,'registry.log');if(!existsSync(path))return null;
  if(!(await lstat(path)).isFile())throw new Error('SAFETY_BLOCK: 注销登记簿必须为普通文件');
  for(let attempt=0;attempt<100;attempt++){
    const rows=[];let incomplete=false;
    try{
      for await(const line of createInterface({input:createReadStream(path),crlfDelay:Infinity})) {
        if(!line.trim())continue;
        let entry;try{entry=JSON.parse(line);}catch{incomplete=true;continue;}
        if(incomplete)throw new Error('SAFETY_BLOCK: 注销登记簿中部存在损坏记录');
        if(entry.teacherId===teacherId)rows.push(entry);
      }
      return rows;
    }catch(error){if(!['EPERM','EBUSY','EACCES'].includes(error.code)||attempt===99)throw error;await new Promise(resolve=>setTimeout(resolve,20));}
  }
}
