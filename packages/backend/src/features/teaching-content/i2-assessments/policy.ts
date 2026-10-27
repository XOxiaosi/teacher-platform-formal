import type { I2AssessmentPackage, PrismaClient } from '@prisma/client';
import { onlineAuthority, requireAuthority } from './authority.js';
import { hash, type I2Package } from './contract.js';
import { fault, same, type Envelope, type I2Options } from './types.js';
import type { ContentRuntime } from '../runtime.js';
import { trustedI2Now } from './clock.js';

export function identityFingerprint(envelope: Envelope) {
  const t = envelope.teacherIdentityRef;
  return hash(JSON.stringify([envelope.producer,envelope.receiverSystem,t.ownerId,t.teacherId,t.mappingRevision]));
}
export function publicationKey(ref: unknown) {
  function ordered(v: unknown): unknown { if (Array.isArray(v)) return v.map(ordered); if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,x])=>[k,ordered(x)])); return v; }
  return hash(JSON.stringify(ordered(ref)));
}
export async function checkBinding(options: I2Options, envelope: Envelope, expectedTeacherId?: string): Promise<string> {
  const t = envelope.teacherIdentityRef;
  const binding = options.config.bindings.find(b => b.producer === envelope.producer && b.ownerId === t.ownerId && b.externalTeacherId === t.teacherId);
  if (!binding?.active || binding.mappingRevision !== t.mappingRevision || (expectedTeacherId && binding.platformTeacherId !== expectedTeacherId)) fault('i2_teacher_binding','teacherIdentityRef','教师映射不存在、已停用或已变更',403);
  const registry = options.registryClient ?? await options.getClient();
  const account = await registry.teacherRegistry.findFirst({ where: { id: binding.platformTeacherId, status:'active' }, select: { id:true } });
  if (!account) fault('i2_teacher_inactive','teacherIdentityRef','教师账号未启用',403);
  return binding.platformTeacherId;
}
export async function checkOnline(options: I2Options, runtime: ContentRuntime, db: PrismaClient, row: Pick<I2AssessmentPackage,'id'|'teacherId'|'accessState'|'envelopeCiphertext'|'packageCiphertext'>, use: 'new' | 'history') {
  const envelope = runtime.decrypt<Envelope>(row.envelopeCiphertext);
  await checkBinding(options,envelope,row.teacherId);
  if (row.accessState === 'revoked') fault('i2_access_revoked','authorization','该来源访问权限已撤销',403);
  const pack = runtime.decrypt<I2Package>(row.packageCiphertext);
  const refs = pack.payload.releaseSnapshot.items.map(i => i.questionPublicationRef);
  const scope = identityFingerprint(envelope);
  const shared = options.registryClient ?? db;
  if (await hasRevocation(options,db,row.teacherId,envelope,pack)) {
    await db.i2AssessmentPackage.updateMany({ where:{id:row.id,teacherId:row.teacherId}, data:{ accessState:'revoked',updatedAtTs:await runtime.now(db) } });
    fault('i2_access_revoked','authorization','该来源访问权限已撤销',403);
  }
  const authority = await onlineAuthority(options,envelope,use);
  if (authority.revokedPublicationRefs.some((ref,index) => !refs.some(existing => same(ref,existing)) || authority.revokedPublicationRefs.slice(0,index).some(previous=>same(previous,ref)))) fault('i2_authority_invalid','authorization','来源撤销范围无效',503);
  // These writes commit outside the registration transaction. A later refusal
  // or SQL rollback cannot erase an observed source revocation.
  for (const ref of authority.revokedPublicationRefs) {
    const publication = publicationKey(ref);
    await shared.i2AssessmentRevocation.upsert({ where:{ teacherId_publicationKey_identityFingerprint:{teacherId:row.teacherId, publicationKey:publication, identityFingerprint:scope} }, create:{teacherId:row.teacherId,publicationKey:publication,identityFingerprint:scope,observedAtTs:await runtime.now(shared)}, update:{} });
  }
  await db.i2AssessmentPackage.updateMany({ where:{ id:row.id, teacherId:row.teacherId, accessState:{not:'revoked'} }, data:{accessState:authority.state,updatedAtTs:await runtime.now(db)} });
  requireAuthority(authority,use,await trustedI2Now(db));
  return { envelope,pack,authority };
}
export async function hasRevocation(options: I2Options, db: PrismaClient, teacherId:string, envelope:Envelope, pack:I2Package):Promise<boolean> {
  const shared=options.registryClient??db;
  return !!await shared.i2AssessmentRevocation.findFirst({where:{teacherId,identityFingerprint:identityFingerprint(envelope),publicationKey:{in:pack.payload.releaseSnapshot.items.map(i=>publicationKey(i.questionPublicationRef))}}});
}
