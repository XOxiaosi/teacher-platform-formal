import { randomUUID } from 'node:crypto';
import { AiBudgetError } from './ai-budget-policy.js';
import type { AiBudgetService } from './ai-budget-service.js';
import { DEEPSEEK_OCR_MODEL } from '../../shared/platform-services/ocr/deepseek.js';
import { OcrProviderUsageError, type OcrBudgetRunner, type OcrResponse } from '../../shared/platform-services/types.js';

type BudgetPort = Pick<AiBudgetService, 'policy' | 'reserve' | 'settle'>;

// One image is bounded by the provider's 1024 image tokens. Reserve headroom for
// the fixed prompt/envelope as well; actual billing always uses returned usage.
export const MIN_OCR_INPUT_RESERVATION = 2048;

/** Applies the same persisted teacher AND platform allowance to each OCR attempt. */
export function createOcrBudgetRunner(service: BudgetPort): OcrBudgetRunner {
  return async (context, providerCall) => {
    if (!context.teacherId.trim()) throw new AiBudgetError('invalid', '图片识别缺少有效账号');
    const policy = await service.policy();
    if (!policy) throw new AiBudgetError('unconfigured', '图片识别额度尚未配置，图片尚未发送');
    if (policy.model !== DEEPSEEK_OCR_MODEL || policy.maxInputTokens < MIN_OCR_INPUT_RESERVATION) {
      throw new AiBudgetError('invalid', '图片识别模型或单次额度尚未就绪，图片尚未发送');
    }
    const id = `ocr:${randomUUID()}`;
    await service.reserve({ id, teacherId: context.teacherId, model: policy.model,
      settingsVersion: policy.version, metadata: { taskId: context.taskId, executionId: context.executionId,
        channel: context.channel, functionCategory: 'material_ocr' } });

    let response: OcrResponse;
    try {
      response = await providerCall({ maxOutputTokens: policy.maxOutputTokens });
    } catch (error) {
      // Once the request may have left the process, failures never imply zero use.
      await service.settle(id, context.teacherId, error instanceof OcrProviderUsageError ? error.usage : null);
      throw error;
    }
    const settled = await service.settle(id, context.teacherId, response.usage ?? null);
    if (!response.usage || settled.state === 'unknown') {
      throw new AiBudgetError('unknown', '图片识别用量待核对，识别内容尚未保存');
    }
    if (settled.state === 'overrun') {
      throw new AiBudgetError('unknown', '图片识别用量超过单次额度，识别内容尚未保存');
    }
    return response;
  };
}
