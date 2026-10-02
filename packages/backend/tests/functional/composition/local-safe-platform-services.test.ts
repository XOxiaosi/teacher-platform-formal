import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPlatformServicesForMode } from '../../../src/app/composition/platform-services-assembly.js';
import type { AiBudgetService } from '../../../src/features/provider-usage/ai-budget-service.js';

const EXTERNAL_PLATFORM_ENV = {
  PLATFORM_SERVICES_ENABLED: 'true',
  PLATFORM_ASR_PROVIDER: 'tencent',
  PLATFORM_OCR_PROVIDER: 'tencent',
  PLATFORM_MODERATION_PROVIDER: 'external',
  PLATFORM_SCAN_PROVIDER: 'clamav',
} as NodeJS.ProcessEnv;

describe('L0 local-safe platform service assembly', () => {
  afterEach(() => vi.restoreAllMocks());
  const image = { assetId: 'synthetic', sha256: 'synthetic', content: Buffer.from([0xff, 0xd8, 0xff]), mimeType: 'image/jpeg' };
  it('local-safe 忽略真实供应商 env，不联网、不伪造识别成功', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('禁止网络'));
    const services = createPlatformServicesForMode(true, EXTERNAL_PLATFORM_ENV);
    await expect(services.ocr!.ocr(image)).rejects.toMatchObject({ retryable: false });
    await expect(services.asr!.transcribe(image)).rejects.toMatchObject({ retryable: false });
    expect(services.moderation).toBeUndefined(); expect(services.scan).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('只有显式 opt-out 才按 env 装配平台供应商', () => {
    const services = createPlatformServicesForMode(false, EXTERNAL_PLATFORM_ENV);

    expect(services.asr?.provider).toBe('unavailable');
    expect(services.ocr?.provider).toBe('unavailable');
    expect(services.moderation?.provider).toBe('external');
    expect(services.scan?.provider).toBe('clamav');
  });
  it('真实OCR必须同时具备显式开关、DeepSeek配置、预算服务与可信账号上下文', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('禁止网络'));
    const budget = { policy: vi.fn() } as unknown as AiBudgetService;
    const env = { PLATFORM_SERVICES_ENABLED: 'true', PLATFORM_OCR_PROVIDER: 'deepseek', PLATFORM_OCR_API_KEY: 'synthetic-key' };
    expect(createPlatformServicesForMode(false, env).ocr?.provider).toBe('unavailable');
    expect(createPlatformServicesForMode(false, { ...env, PLATFORM_SERVICES_ENABLED: 'false' }, budget).ocr?.provider).toBe('unavailable');
    expect(createPlatformServicesForMode(true, env, budget).ocr?.provider).toBe('unavailable');
    const configured = createPlatformServicesForMode(false, env, budget);
    expect(configured.ocr?.provider).toBe('deepseek');
    await expect(configured.ocr!.ocr(image)).rejects.toMatchObject({ status: 409 });
    expect(budget.policy).not.toHaveBeenCalled(); expect(fetchSpy).not.toHaveBeenCalled();
  });
});
