// Test-only loader: execute the real PostgreSQL call, then inject a transport
// failure, or replace the isolated DB just before an additional OID observation.
export async function load(url,context,nextLoad){
  const result=await nextLoad(url,context);
  if(!url.endsWith('/lib/pg-utils.mjs'))return result;
  let source=String(result.source);
  source=source.replace('export function psqlMaintenance(', 'function actualPsqlMaintenance(');
  source+=String.raw`
export function psqlMaintenance(url,sql,options={}){
  const replacement=process.env.C31_REPLACE_ON_THIRD_OID;
  if(replacement&&sql==='SELECT oid::text FROM pg_database WHERE datname='+"'"+replacement+"'"){
    const reads=Number(process.env.C31_OID_READS||0)+1;process.env.C31_OID_READS=String(reads);
    if(reads===3){
      delete process.env.C31_REPLACE_ON_THIRD_OID;
      const name='"'+replacement.replaceAll('"','""')+'"';
      actualPsqlMaintenance(url,'DROP DATABASE '+name);
      actualPsqlMaintenance(url,'CREATE DATABASE '+name);
      actualPsqlMaintenance(url,'ALTER DATABASE '+name+' ALLOW_CONNECTIONS false');
      process.env.C31_REPLACEMENT_CREATED=replacement;
    }
  }
  const value=actualPsqlMaintenance(url,sql,options);
  const db=process.env.C31_ALTER_COMMITTED_ERROR;
  if(db&&sql==='ALTER DATABASE "'+db+'" ALLOW_CONNECTIONS true'){
    delete process.env.C31_ALTER_COMMITTED_ERROR;
    process.env.C31_REAL_ALTER_COMMITTED='true';
    throw new Error('synthetic transport error after real ALTER committed');
  }
  if(process.env.C31_REPLACEMENT_CREATED&&sql==='ALTER DATABASE "'+process.env.C31_REPLACEMENT_CREATED+'" ALLOW_CONNECTIONS true')process.env.C31_REPLACEMENT_OPENED='true';
  if(process.env.C31_REPLACEMENT_CREATED&&sql==='ALTER DATABASE "'+process.env.C31_REPLACEMENT_CREATED+'" ALLOW_CONNECTIONS false')process.env.C31_REPLACEMENT_RESEALED='true';
  return value;
}
`;
  return {...result,source};
}
