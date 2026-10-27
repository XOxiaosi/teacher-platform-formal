import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {chmod,lstat,mkdir} from 'node:fs/promises';

const exec=promisify(execFile);
const ACL_SCRIPT=String.raw`
$ErrorActionPreference='Stop'
$request=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User
$path=[string]$request.path
if($request.harden){
  if($request.directory){
    $acl=New-Object System.Security.AccessControl.DirectorySecurity
    $rule=New-Object System.Security.AccessControl.FileSystemAccessRule($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow')
  }else{
    $acl=New-Object System.Security.AccessControl.FileSecurity
    $rule=New-Object System.Security.AccessControl.FileSystemAccessRule($sid,'FullControl','Allow')
  }
  $acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false);$acl.AddAccessRule($rule)
  if($request.directory){[IO.Directory]::SetAccessControl($path,$acl)}else{[IO.File]::SetAccessControl($path,$acl)}
}
if($request.directory){$actual=[IO.Directory]::GetAccessControl($path)}else{$actual=[IO.File]::GetAccessControl($path)}
$rules=@($actual.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])|ForEach-Object{
  @{sid=$_.IdentityReference.Value;allow=($_.AccessControlType -eq 'Allow');rights=[int]$_.FileSystemRights;inherited=$_.IsInherited}
})
$owner=$actual.GetOwner([System.Security.Principal.SecurityIdentifier]).Value
$valid=$actual.AreAccessRulesProtected -and $owner -eq $sid.Value -and $rules.Count -eq 1 -and $rules[0].sid -eq $sid.Value -and $rules[0].allow -and -not $rules[0].inherited -and (($rules[0].rights -band 2032127) -eq 2032127)
if($request.harden -and -not $valid){throw 'Private evidence ACL verification failed'}
@{currentSid=$sid.Value;owner=$owner;protected=$actual.AreAccessRulesProtected;rules=$rules;valid=$valid}|ConvertTo-Json -Compress -Depth 5
`;
export async function windowsEvidenceAcl(path,{directory=false,harden=false}={}){
  const child=exec('powershell.exe',['-NoProfile','-NonInteractive','-Command',ACL_SCRIPT],{windowsHide:true,encoding:'utf8',timeout:15000,maxBuffer:65536});
  child.child.stdin?.on('error',()=>{});
  child.child.stdin?.end(JSON.stringify({path,directory,harden}).replace(/[^\x00-\x7f]/g,c=>`\\u${c.charCodeAt(0).toString(16).padStart(4,'0')}`));
  try{return JSON.parse((await child).stdout.replace(/^\uFEFF/,''));}
  catch{throw new Error('SAFETY_BLOCK: 无法建立并验证仅当前Windows用户可访问的注销留证ACL，未批准继续');}
}
export async function privateEvidenceDirectory(path){
  await mkdir(path,{recursive:true,mode:0o700});
  if(!(await lstat(path)).isDirectory())throw new Error('SAFETY_BLOCK: 注销留证根目录必须为真实目录');
  if(process.platform==='win32')await windowsEvidenceAcl(path,{directory:true,harden:true});else await chmod(path,0o700);
}
export async function privateEvidenceFile(path){
  if(!(await lstat(path)).isFile())throw new Error('SAFETY_BLOCK: 注销留证必须为普通文件');
  if(process.platform==='win32')await windowsEvidenceAcl(path,{harden:true});else await chmod(path,0o600);
}
