import { createPlatformServices, providerError, type PlatformServices } from '../../shared/platform-services/index.js';
import { createDeepSeekOcrAdapter, readDeepSeekOcrConfig } from '../../shared/platform-services/ocr/deepseek.js';
import { parsePlatformServicesEnv } from '../../shared/platform-services/config.js';
import type { AiBudgetService } from '../../features/provider-usage/ai-budget-service.js';
import { createOcrBudgetRunner } from '../../features/provider-usage/ocr-budget-runner.js';
import { createAppStorage } from '../../shared/storage/index.js';

/** Local-safe storage shares the same environment isolation as other services. */
export function createAppStorageForMode(
  localSafeMode: boolean,
  env: NodeJS.ProcessEnv = process.env,
  rootDir = '.data',
) {
  return createAppStorage(localSafeMode ? {} : env, rootDir);
}

/** Production OCR receives the platform budget; local-safe ignores all provider env. */
export function createPlatformServicesForMode(
  localSafeMode: boolean,
  env: NodeJS.ProcessEnv = process.env,
  budgetService?: AiBudgetService,
): PlatformServices {
  const effectiveEnv = localSafeMode ? {} : env;
  const services = createPlatformServices(effectiveEnv);
  // Missing adapters previously returned development placeholder text as success.
  // Formal jobs must fail without fabricating a transcript or recognition result.
  services.asr = { provider: 'unavailable', async transcribe() {
    throw providerError('provider_down', 503, '语音识别当前不可用，原件尚未转成文字；可继续补充文字', false);
  } };
  services.ocr = { provider: 'unavailable', async ocr() {
    throw providerError('provider_down', 503, '图片识别当前不可用，原件尚未识别；可继续补充文字', false);
  } };
  const config = parsePlatformServicesEnv(effectiveEnv);
  if (!localSafeMode && config.enabled && config.ocrProvider === 'deepseek' && budgetService) {
    services.ocr = createDeepSeekOcrAdapter({
      ...readDeepSeekOcrConfig(env), runBudgeted: createOcrBudgetRunner(budgetService),
    });
  }
  return services;
}
