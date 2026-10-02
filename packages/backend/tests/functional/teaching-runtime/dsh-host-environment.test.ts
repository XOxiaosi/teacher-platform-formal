import { describe, expect, it } from 'vitest';
import { createDshHostEnvironment } from '../../../src/app/teaching-runtime/dsh-host-environment.js';

describe('DSH child environment credential isolation', () => {
  it('retains OS prerequisites and only explicitly supplied runtime credentials', () => {
    const env = createDshHostEnvironment({ runtimeRoot: '/synthetic/runtime', sessionRoot: '/synthetic/sessions', apiKey: 'synthetic-selected-key' }, {
      Path: 'synthetic-bin', SystemRoot: 'synthetic-windows', TMPDIR: '/synthetic/tmp', LANG: 'zh_CN.UTF-8',
      DATABASE_URL: 'synthetic-database-secret', SHARED_DATABASE_URL: 'synthetic-shared-secret',
      ENCRYPTION_KEY: 'synthetic-field-key', MEDIA_ENCRYPTION_KEY: 'synthetic-media-key',
      PROVIDER_KEY_ENCRYPTION_KEY: 'synthetic-provider-key', WECHAT_ILINK_BOT_TOKEN: 'synthetic-wechat-key',
      DEEPSEEK_API_KEY: 'ambient-key', DEEPSEEK_API_KEY_FILE: '/secret/key-file',
      NODE_OPTIONS: '--import /untrusted/module', NODE_PATH: '/untrusted/modules',
      HTTP_PROXY: 'http://synthetic-proxy-secret', AWS_SECRET_ACCESS_KEY: 'synthetic-storage-key',
      DSH_RUNTIME_ROOT: '/wrong-runtime', DSH_SESSION_ROOT: '/wrong-sessions',
    });
    expect(env).toEqual({ PATH: 'synthetic-bin', SYSTEMROOT: 'synthetic-windows', TMPDIR: '/synthetic/tmp', LANG: 'zh_CN.UTF-8',
      DSH_RUNTIME_ROOT: '/synthetic/runtime', DSH_SESSION_ROOT: '/synthetic/sessions', DEEPSEEK_API_KEY: 'synthetic-selected-key' });
  });

  it('does not copy arbitrary newly introduced secret names or undefined OS values', () => {
    expect(createDshHostEnvironment({ runtimeRoot: 'runtime', sessionRoot: 'sessions', apiKey: 'synthetic-key' }, {
      FUTURE_BUSINESS_SECRET: 'synthetic-future-secret', TEMP: undefined,
    })).toEqual({ DSH_RUNTIME_ROOT: 'runtime', DSH_SESSION_ROOT: 'sessions', DEEPSEEK_API_KEY: 'synthetic-key' });
  });
});
