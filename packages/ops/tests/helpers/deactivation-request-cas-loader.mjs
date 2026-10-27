// Test-only scheduling hook; every compare still executes the production OS CAS.
export async function load(url,context,nextLoad){
  const result=await nextLoad(url,context);if(!url.endsWith('/lib/deactivation-journal.mjs'))return result;
  let source=String(result.source).replace('export function compareAndAppendPrivateJournal(', 'function originalCompareAndAppendPrivateJournal(');
  source+=String.raw`
export async function compareAndAppendPrivateJournal(root,expectedRevision,entry){
  const before=globalThis.__c31BeforeRealRequestCAS;if(before)await before({root,expectedRevision,entry});
  const result=await originalCompareAndAppendPrivateJournal(root,expectedRevision,entry);
  globalThis.__c31RequestCASTrace?.push({expectedRevision,applied:result.applied,headRevision:result.head?.revision});
  return result;
}
`;
  return {...result,source};
}
