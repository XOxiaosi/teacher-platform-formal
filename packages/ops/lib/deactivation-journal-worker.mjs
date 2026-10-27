// Invoked only under flock --no-fork. The OS lock belongs to this actual writer
// and releases on process death; there is no stale lock-file lease takeover.
import {open} from 'node:fs/promises';
const chunks=[];for await(const chunk of process.stdin)chunks.push(chunk);
const {path,line}=JSON.parse(Buffer.concat(chunks).toString('utf8'));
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
  await file.appendFile(line,'utf8');await file.sync();
}finally{await file.close();}
