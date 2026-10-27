import { exact, fault, I2Fault, same, type AccessState, type AuthorityResult, type Envelope, type I2Options } from './types.js';
import { strictParse } from './contract.js';
import { trustedI2Now } from './clock.js';

export function strictTimestamp(value: unknown): number {
  if (typeof value !== 'string') return NaN;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-](\d{2}):(\d{2}))$/.exec(value);
  if (!m || Number(m[4]) > 23 || Number(m[5]) > 59 || Number(m[6]) > 59 || Number(m[9] ?? 0) > 23 || Number(m[10] ?? 0) > 59) return NaN;
  const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year,month,0)).getUTCDate()) return NaN;
  return Date.parse(value);
}
export async function onlineAuthority(options: I2Options, envelope: Envelope, use: 'new' | 'history'): Promise<AuthorityResult> {
  let raw: unknown;
  if (options.authorize) {
    try { raw = await options.authorize(envelope, use); } catch { fault('i2_authority_unavailable','authorization','当前来源授权暂时无法核验',503); }
  } else {
    let response: Response;
    try {
      response = await fetch(options.config.authorizeUrl, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000), headers: { 'content-type':'application/json', authorization: `Bearer ${options.config.authorizeToken}` }, body: JSON.stringify({ contractVersion:'I2-platform-authority/1', use, envelope }) });
      if (!response.ok) fault('i2_authority_unavailable','authorization','当前来源授权暂时无法核验',503);
    } catch { fault('i2_authority_unavailable','authorization','当前来源授权暂时无法核验',503); }
    let bytes: Buffer;
    try {
      const reader = response.body?.getReader(); if (!reader) throw new Error();
      const chunks: Uint8Array[] = []; let size = 0;
      for (;;) { const chunk = await reader.read(); if (chunk.done) break; size += chunk.value.length; if (size > 65536) { await reader.cancel(); fault('i2_authority_invalid','authorization','来源授权响应无效',503); } chunks.push(chunk.value); }
      bytes = Buffer.concat(chunks);
    } catch(error) {if(error instanceof I2Fault&&error.code==='i2_authority_invalid')throw error;fault('i2_authority_unavailable','authorization','当前来源授权暂时无法核验',503);}
    try { raw = await strictParse(bytes, options.config.python); } catch { fault('i2_authority_invalid','authorization','来源授权响应无效',503); }
  }
  if (!exact(raw, ['contractVersion','use','authorized','envelope','checkedAt','notAfter','state','revokedPublicationRefs']) || raw.contractVersion !== 'I2-platform-authority/1' || raw.use !== use || typeof raw.authorized !== 'boolean' || !same(raw.envelope,envelope) || !['available','withdrawn','revoked','quality-expired','unknown'].includes(String(raw.state)) || !Array.isArray(raw.revokedPublicationRefs) || (raw.state === 'revoked' ? raw.revokedPublicationRefs.length === 0 : raw.revokedPublicationRefs.length !== 0)) fault('i2_authority_invalid','authorization','来源授权响应无效',503);
  const checked = strictTimestamp(raw.checkedAt), expiry = strictTimestamp(raw.notAfter), now = (await trustedI2Now(await options.getClient())).getTime();
  // Validate protocol before interpreting an otherwise well-formed expired grant.
  if (!Number.isFinite(checked) || !Number.isFinite(expiry) || checked > now + 1000 || expiry <= checked || expiry - checked > 60000) fault('i2_authority_invalid','authorization','来源授权时限无效',503);
  if (checked < now - 60000 || expiry <= now) fault('i2_authority_expired','authorization','来源授权已过期');
  return raw as unknown as AuthorityResult;
}
export function requireAuthority(value: AuthorityResult, use: 'new' | 'history', now:Date) {
  const allowed = use === 'new' ? ['available'] : ['available','withdrawn','quality-expired'];
  if (!value.authorized || !allowed.includes(value.state)) fault(value.state === 'unknown' ? 'i2_authority_unknown' : 'i2_authority_denied','authorization', '当前来源不允许此次使用', value.state === 'unknown' ? 503 : 409);
  requireDeadline(value,now);
}
export function requireDeadline(value: AuthorityResult, now:Date) {
  if (!Number.isFinite(now.getTime())) fault('i2_clock_unavailable','authorization','数据库可信实时钟暂不可用',503);
  if (strictTimestamp(value.notAfter) <= now.getTime()) fault('i2_authority_expired','authorization','来源授权已过期');
}
export function stateReadable(state: AccessState) { return ['available','withdrawn','quality-expired'].includes(state); }
