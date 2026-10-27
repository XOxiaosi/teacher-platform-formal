import { describe, expect, it } from 'vitest';
import { assertStoredRestoreAuthorization } from '../../../src/app/routes/privacy-import-authorization.js';
const digest = 'a'.repeat(64);
const configured = JSON.stringify({ version: 'teacher-restore/1', bindings: [{ sourceTeacherId: 'source-a', targetTeacherId: 'target-b', bundleDigest: digest, active: true }] });
describe('server-controlled encrypted backup restoration authorization', () => {
  it('requires an exact source, destination and raw bundle digest', () => {
    expect(() => assertStoredRestoreAuthorization('source-a', 'target-b', digest, configured)).not.toThrow();
    for (const [source, target, hash] of [['other', 'target-b', digest], ['source-a', 'other', digest], ['source-a', 'target-b', 'b'.repeat(64)]]) {
      expect(() => assertStoredRestoreAuthorization(source, target, hash, configured)).toThrow('恢复授权');
    }
  });
  it('does not trust same-owner metadata, disabled bindings or malformed configuration', () => {
    expect(() => assertStoredRestoreAuthorization('target-b', 'target-b', digest, '')).toThrow('恢复授权');
    expect(() => assertStoredRestoreAuthorization('source-a', 'target-b', digest, configured.replace('true', 'false'))).toThrow('恢复授权');
    for (const raw of ['{broken', '{"version":"teacher-restore/1","bindings":[],"unknown":true}', configured.replace(digest, 'bad')]) {
      expect(() => assertStoredRestoreAuthorization('source-a', 'target-b', digest, raw)).toThrow('恢复授权');
    }
  });
});
