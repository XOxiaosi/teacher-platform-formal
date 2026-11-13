import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { exact, fault, MAX_BYTES, type Envelope } from './types.js';

const exec = promisify(execFile);
export const hash = (v: string | Buffer) => createHash('sha256').update(v).digest('hex');
export function validatorFailure(error:unknown):never {
  const value=error&&typeof error==='object'?error as {code?:unknown,killed?:unknown,signal?:unknown,stderr?:unknown}:{};
  if(value.code!==1||value.killed||value.signal||String(value.stderr).includes('ModuleNotFoundError')) fault('i2_validator_unavailable','package','固定包校验服务暂不可用',503);
  fault('i2_invalid','package','交接包结构、摘要或资源校验未通过');
}
function validatorRoot() {
  // Python source is deliberately versioned alongside the feature. dist builds
  // retain the repository source; packaging must include this private directory.
  const roots = [resolve(__dirname, 'python'), resolve(__dirname, '../../../../src/features/teaching-content/i2-assessments/python')];
  const root = roots.find(p => existsSync(resolve(p, 'validator/i2.py')));
  if (!root) fault('i2_validator_unavailable', 'package', '固定包校验器未安装', 503);
  return root;
}
async function pythonCall(input: Buffer | string, python: string, mode: string): Promise<Buffer> {
  if (Buffer.byteLength(input) > MAX_BYTES) fault('i2_size', 'package', '交接包超过256MiB', 413);
  try {
    const args=mode==='validate'?['-X','utf8','-c',"import pypdf,lxml,matplotlib,numpy,runpy; runpy.run_module('validator.i2',run_name='__main__')",mode]:['-X','utf8','-m','validator.i2',mode];
    const process = exec(python, args, { cwd: validatorRoot(), windowsHide: true, encoding: 'buffer', timeout: 300000, maxBuffer: MAX_BYTES + 1024 });
    // A missing or failed interpreter can close stdin before the payload is written.
    // execFile's promise reports the process failure; prevent a second unhandled pipe error.
    process.child.stdin?.on('error', () => {});
    process.child.stdin?.end(input);
    return Buffer.from((await process).stdout);
  } catch (error) {
    validatorFailure(error);
  }
}
export async function strictParse(raw: Buffer, python: string): Promise<Record<string, unknown>> {
  return JSON.parse((await pythonCall(raw, python, 'canonical')).toString('utf8'));
}
export async function canonical(value: unknown, python: string): Promise<Buffer> {
  let raw:string|undefined;
  try {raw=JSON.stringify(value,(_key,v)=>{
    if(v===undefined||typeof v==='bigint'||typeof v==='function'||typeof v==='symbol'||(typeof v==='number'&&!Number.isFinite(v))) throw new Error();
    return v;
  });} catch {fault('i2_invalid','package','规范JSON值无效');}
  if(raw===undefined) fault('i2_invalid','package','规范JSON值无效');
  return pythonCall(raw, python, 'canonical');
}
export type I2Package = { payload: { assessmentRef: Envelope['assessmentRef']; releaseSnapshot: ReleaseSnapshot; resourceManifest: unknown[]; [key: string]: unknown }; payloadDigest: string; resources: Array<{ digest: string; bytesBase64: string }> };
export type ReleaseItem = { itemId: string; displayNumber: number; maxScore: number; questionRef: unknown; questionPublicationRef: unknown; classification: { type: string }; source: { payload: { question: { tags: { knowledge: string[] }; [key: string]: unknown }; [key: string]: unknown }; [key: string]: unknown }; [key: string]: unknown };
export type ReleaseSnapshot = { title: string; totalScore: number; items: ReleaseItem[]; [key: string]: unknown };
export async function validatePackage(pack: unknown, python: string): Promise<I2Package> {
  if (!exact(pack, ['payload','payloadDigest','resources'])) fault('i2_invalid','package','交接包结构无效');
  await pythonCall(JSON.stringify(pack), python, 'validate');
  return pack as unknown as I2Package;
}
