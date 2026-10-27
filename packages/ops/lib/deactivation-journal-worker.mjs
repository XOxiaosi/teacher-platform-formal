// Invoked only under flock --no-fork. The OS lock belongs to this actual writer
// and releases on process death; there is no stale lock-file lease takeover.
import {open} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';
const chunks=[];for await(const chunk of process.stdin)chunks.push(chunk);
const {path,line,action,teacherId,expectedRevision}=JSON.parse(Buffer.concat(chunks).toString('utf8'));
if(action==='read'){
  const rows=[];let incomplete=false;
  for await(const value of createInterface({input:createReadStream(path),crlfDelay:Infinity})){
    if(!value.trim())continue;
    let entry;try{entry=JSON.parse(value);}catch{incomplete=true;continue;}
    if(incomplete)throw new Error('SAFETY_BLOCK: 注销登记簿中部存在损坏记录');
    if(entry.teacherId===teacherId)rows.push(entry);
  }
  process.stdout.write(JSON.stringify(rows));
}else{
const file=await open(path,'a+',0o600);
try{
  const {size}=await file.stat();
  if(size){
    const last=Buffer.alloc(1);await file.read(last,0,1,size-1);
    if(last[0]!==10){
      let position=size,boundary=0;
      while(position){
        const length=Math.min(65536,position);position-=length;
        const bytes=Buffer.alloc(length);await file.read(bytes,0,length,position);
        const index=bytes.lastIndexOf(10);if(index>=0){boundary=position+index+1;break;}
      }
      await file.truncate(boundary);
    }
  }
  let head=null,applied=true;
  if(expectedRevision!==undefined){
    const {size}=await file.stat();if(size>4194304)throw new Error('CAS journal capacity exceeded');
    if(size){const bytes=Buffer.alloc(size);await file.read(bytes,0,size,0);head=JSON.parse(bytes.toString('utf8').trimEnd().split('\n').at(-1));}
    applied=(head?.revision??-1)===expectedRevision;
  }
  if(applied){await file.appendFile(line,'utf8');await file.sync();head=JSON.parse(line);}
  if(expectedRevision!==undefined)process.stdout.write(JSON.stringify({applied,head}));
}finally{await file.close();}
}
