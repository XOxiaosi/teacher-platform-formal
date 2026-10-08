import { describe, expect, it } from 'vitest';
import { resolveLocalSafeMode, resolveWechatEnabled } from '../../../src/app/composition/local-safe-mode.js';

describe('L0 local-safe mode resolution', () => {
  it('requires both strict WeChat switches for the narrow desktop exception', () => {
    expect(resolveWechatEnabled(true, { WECHAT_ILINK_ENABLED: 'true' })).toBe(false);
    expect(resolveWechatEnabled(true, { LOCAL_SAFE_WECHAT_ENABLED: 'true' })).toBe(false);
    expect(resolveWechatEnabled(true, { WECHAT_ILINK_ENABLED: 'true', LOCAL_SAFE_WECHAT_ENABLED: '1' })).toBe(false);
    expect(resolveWechatEnabled(true, { WECHAT_ILINK_ENABLED: 'true', LOCAL_SAFE_WECHAT_ENABLED: 'true' })).toBe(true);
    expect(resolveWechatEnabled(false, { WECHAT_ILINK_ENABLED: 'true' })).toBe(true);
    expect(resolveLocalSafeMode(true, { LOCAL_SAFE_WECHAT_ENABLED: 'true' })).toBe(true);
  });
  it('缺省开启，非严格 false 值也不能误关闭', () => {
    expect(resolveLocalSafeMode(undefined, {})).toBe(true);
    expect(resolveLocalSafeMode(undefined, { LOCAL_SAFE_MODE: 'FALSE' })).toBe(true);
    expect(resolveLocalSafeMode(undefined, { LOCAL_SAFE_MODE: '0' })).toBe(true);
  });

  it('只有显式 false 才关闭，调用参数优先于 env', () => {
    expect(resolveLocalSafeMode(false, {})).toBe(false);
    expect(resolveLocalSafeMode(undefined, { LOCAL_SAFE_MODE: 'false' })).toBe(false);
    expect(resolveLocalSafeMode(true, { LOCAL_SAFE_MODE: 'false' })).toBe(true);
  });
});
