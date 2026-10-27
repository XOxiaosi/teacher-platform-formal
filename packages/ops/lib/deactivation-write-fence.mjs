import {spawn} from 'node:child_process';
import {databaseNameFromUrl,psqlEnvironment,psqlMaintenance,quoteLiteral,quoteIdentifier,withPostgresBinPath,withDatabase} from './pg-utils.mjs';
import {assertSafeTeacherDatabaseName} from './db-safety.mjs';

/** Dedicated tenant only. SHARE waits for old writers, permits pg_dump reads,
 * and blocks new writes until their sessions are terminated before DROP. */
export async function teacherWriteFence(sourceUrl,databaseName,maintenanceUrl){
  assertSafeTeacherDatabaseName(databaseName,databaseNameFromUrl(sourceUrl));
  const marker='DEACTIVATION_FENCE_READY:';
  const child=spawn('psql',['-X','-q','-At','-v','ON_ERROR_STOP=1','-f','-'],{env:withPostgresBinPath(psqlEnvironment(sourceUrl,databaseName)),windowsHide:true,stdio:['pipe','pipe','pipe']});
  child.stdin.on('error',()=>{});
  let closed=false,output='',resolveReady,rejectReady;
  const ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
  const done=new Promise(resolve=>{child.once('error',()=>{closed=true;rejectReady(new Error('SAFETY_BLOCK: 教师库静默连接不可用'));resolve(-1);});child.once('close',code=>{closed=true;rejectReady(new Error('SAFETY_BLOCK: 教师库静默连接提前结束'));resolve(code);});});
  child.stderr.on('data',()=>{});
  child.stdout.on('data',chunk=>{output+=chunk.toString('utf8');const row=output.split(String.fromCharCode(10)).find(line=>line.startsWith(marker));if(row){const value=Number(row.slice(marker.length).trim());if(Number.isSafeInteger(value)&&value>0)resolveReady(value);}});
  child.stdin.write(`BEGIN; SET LOCAL lock_timeout='10s'; SET LOCAL idle_in_transaction_session_timeout=0;
    SELECT pg_advisory_xact_lock(hashtext(${quoteLiteral(`deactivation:${databaseName}`)}));
    DO $fence$ DECLARE names text; BEGIN
      SELECT string_agg(format('%I.%I',schemaname,tablename),', ' ORDER BY tablename) INTO names FROM pg_tables WHERE schemaname='public';
      IF names IS NOT NULL THEN EXECUTE 'LOCK TABLE '||names||' IN SHARE MODE'; END IF;
    END $fence$;
    SELECT ${quoteLiteral(marker)}||pg_backend_pid();`+String.fromCharCode(10));
  let pid;
  const timer=setTimeout(()=>{child.kill();rejectReady(new Error('SAFETY_BLOCK: 教师库写入静默获取超时'));},15000);
  try{pid=await ready;}catch(error){child.stdin.end();await done;throw error;}finally{clearTimeout(timer);}
  async function release(){if(!closed)child.stdin.end('ROLLBACK;'+String.fromCharCode(10));return done;}
  function assertHeld(){
    const active=psqlMaintenance(maintenanceUrl,`SELECT count(*) FROM pg_stat_activity WHERE pid=${pid} AND datname=${quoteLiteral(databaseName)} AND state='idle in transaction'`)[0];
    if(closed||active!=='1')throw new Error('SAFETY_BLOCK: 教师库写入静默已失效，禁止删除');
  }
  async function seal(){
    assertHeld();
    psqlMaintenance(maintenanceUrl,`ALTER DATABASE ${quoteIdentifier(databaseName)} ALLOW_CONNECTIONS false`);
    psqlMaintenance(maintenanceUrl,`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=${quoteLiteral(databaseName)} AND pid<>${pid}`);
    for(let attempt=0;attempt<100;attempt++){
      if(psqlMaintenance(maintenanceUrl,`SELECT count(*) FROM pg_stat_activity WHERE datname=${quoteLiteral(databaseName)} AND pid<>${pid}`)[0]==='0'){
        assertHeld();if(await release()!==0)throw new Error('SAFETY_BLOCK: 教师库静默退出失败，禁止删除');return;
      }
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    throw new Error('SAFETY_BLOCK: 教师库仍有未收敛连接，保持隔离');
  }
  return {pid,assertHeld,release,seal};
}

/** Maintenance only: never terminates another shared-database session. */
export async function sharedMaintenanceFence(sourceUrl,databaseName,guardSql,lockTables=true){
  const marker='SHARED_MAINTENANCE_READY:';
  const child=spawn('psql',['-X','-q','-At','-v','ON_ERROR_STOP=1','-f','-'],{env:withPostgresBinPath(psqlEnvironment(sourceUrl,databaseName)),windowsHide:true,stdio:['pipe','pipe','pipe']});
  child.stdin.on('error',()=>{});
  let output='',errors='',closed=false,resolveReady,rejectReady;
  const ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
  const done=new Promise(resolve=>{child.once('error',error=>{closed=true;rejectReady(error);resolve(-1);});child.once('close',code=>{closed=true;rejectReady(new Error(`SAFETY_BLOCK: shared maintenance connection failed: ${errors}`));resolve(code);});});
  child.stderr.on('data',chunk=>{errors+=chunk.toString();});
  child.stdout.on('data',chunk=>{output+=chunk.toString();const row=output.split('\n').find(line=>line.startsWith(marker));if(row)resolveReady(Number(row.slice(marker.length)));});
  child.stdin.write(`BEGIN; SET LOCAL idle_in_transaction_session_timeout=0;
    ${guardSql}
    ${lockTables?`DO $fence$ DECLARE names text; BEGIN
      SELECT string_agg(format('%I.%I',schemaname,tablename),', ' ORDER BY tablename) INTO names FROM pg_tables WHERE schemaname='public';
      IF names IS NOT NULL THEN EXECUTE 'LOCK TABLE '||names||' IN SHARE MODE'; END IF;
    END $fence$;`:''}
    SELECT '${marker}'||pg_backend_pid();\n`);
  const timer=setTimeout(()=>{child.kill();rejectReady(new Error('SAFETY_BLOCK: shared maintenance lock timeout'));},15000);
  let pid;try{pid=await ready;}catch(error){child.stdin.end();await done;throw error;}finally{clearTimeout(timer);}
  function assertHeld(){
    if(closed||psqlMaintenance(withDatabase(sourceUrl,'postgres'),`SELECT count(*) FROM pg_stat_activity WHERE pid=${pid} AND datname=${quoteLiteral(databaseName)} AND state='idle in transaction'`)[0]!=='1')throw new Error('SAFETY_BLOCK: shared maintenance fence lost');
  }
  return {pid,assertHeld,
    async release(){if(!closed)child.stdin.end('ROLLBACK;\n');await done;},
    async commitDeletion(sql){if(closed)throw new Error('SAFETY_BLOCK: shared maintenance fence lost');child.stdin.end(`${sql}\nCOMMIT;\n`);if(await done!==0)throw new Error(`SAFETY_BLOCK: shared maintenance deletion failed: ${errors}`);if(!output.split('\n').some(line=>line.trim()==='teacher-deleted'))throw new Error('SAFETY_BLOCK: shared maintenance deletion returned unknown');}
  };
}

/** All allow-connections transitions share this one maintenance-DB namespace. */
export function maintenanceCoordinator(sourceUrl){
  return sharedMaintenanceFence(sourceUrl,'postgres',"SET LOCAL lock_timeout='10s'; SELECT pg_advisory_xact_lock(20261027,31);",false);
}
