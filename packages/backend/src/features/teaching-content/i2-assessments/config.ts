import { exact, fault, RECEIVER, type I2Config } from './types.js';

export function parseI2Config(raw: string): I2Config {
  let v: unknown;
  try { v = JSON.parse(raw); } catch { fault('i2_config_invalid','configuration','I2服务配置无效',503); }
  if (!exact(v, ['mode','receiverSystem','serviceToken','python','authorizeUrl','authorizeToken','bindings']) || v.mode !== 'isolated' || v.receiverSystem !== RECEIVER || typeof v.serviceToken !== 'string' || v.serviceToken.length < 32 || typeof v.authorizeToken !== 'string' || v.authorizeToken.length < 32 || typeof v.python !== 'string' || !v.python || typeof v.authorizeUrl !== 'string' || !Array.isArray(v.bindings)) fault('i2_config_invalid','configuration','I2服务配置无效',503);
  let url: URL;
  try { url = new URL(v.authorizeUrl); } catch { fault('i2_config_invalid','configuration','可信核验地址无效',503); }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password || url.search || url.hash || url.pathname !== '/internal/i2/authorize') fault('i2_config_invalid','configuration','仅允许隔离回环可信核验地址',503);
  const keys = new Set<string>();
  for (const b of v.bindings) {
    if (!exact(b, ['producer','ownerId','externalTeacherId','mappingRevision','platformTeacherId','active']) || b.producer !== 'question-bank-c2' || typeof b.ownerId !== 'string' || !b.ownerId || typeof b.externalTeacherId !== 'string' || !b.externalTeacherId || typeof b.platformTeacherId !== 'string' || !b.platformTeacherId || !Number.isSafeInteger(b.mappingRevision) || Number(b.mappingRevision) < 1 || typeof b.active !== 'boolean') fault('i2_config_invalid','configuration','可信教师映射无效',503);
    const key = `${b.producer}:${b.ownerId}:${b.externalTeacherId}`;
    if (keys.has(key)) fault('i2_config_invalid','configuration','可信教师映射重复',503);
    keys.add(key);
  }
  return v as unknown as I2Config;
}
