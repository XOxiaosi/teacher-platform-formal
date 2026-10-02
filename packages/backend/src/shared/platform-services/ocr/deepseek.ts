import { PLATFORM_OCR_API_KEY_ENV } from './tencent.js';
import { OcrProviderUsageError, ProviderError, providerError, type OcrAdapter, type OcrLayoutBlock, type OcrRequest, type OcrResponse, type OcrBudgetRunner } from '../types.js';
import { ImagePreparationError, prepareOcrImage, type PreparedOcrImageTile } from './image-preparation.js';

export const DEEPSEEK_OCR_MODEL = 'deepseek-flash';
export const DEEPSEEK_OCR_ENDPOINT = 'https://api.deepseek.com/chat/completions';
export const DEEPSEEK_OCR_TIMEOUT_MS = 120_000;
export const DEEPSEEK_OCR_MAX_INLINE_IMAGE_BYTES = 32 * 1024 * 1024;
export const DEEPSEEK_OCR_PENDING_BUDGET_CONTEXT_MESSAGE = 'OCR 额度上下文未就绪，未发送图片';

const OCR_PROMPT = '请按图片阅读顺序逐字识别其中可见文字，保留段落与表格的基本结构；无法辨认的部分明确标注，不要猜测补全、总结或添加图片外的信息。';

export interface DeepSeekOcrConfig {
  /** Platform-owned API key only; never sourced from teacher ProviderConfig. */
  apiKey?: string;
}

export interface DeepSeekOcrAdapterOptions extends DeepSeekOcrConfig {
  /** Mandatory gate. It must use AiBudgetService and call the provider callback only after reserve. */
  runBudgeted: OcrBudgetRunner;
  /** Test seam; production defaults to Node's fetch. */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export function readDeepSeekOcrConfig(env: NodeJS.ProcessEnv = process.env): DeepSeekOcrConfig {
  return { apiKey: (env[PLATFORM_OCR_API_KEY_ENV] ?? '').trim() || undefined };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateImage(input: OcrRequest): void {
  if (!Buffer.isBuffer(input.content) || input.content.length === 0) {
    throw providerError('invalid_request', 400, '图片内容为空或无效', false);
  }
  if (typeof input.mimeType !== 'string') {
    throw providerError('invalid_request', 415, 'DeepSeek OCR 当前适配仅接受内容与格式相符的 JPEG/PNG 图片', false);
  }
  const mimeType = input.mimeType.trim().toLowerCase();
  if (mimeType === 'image/jpeg' || mimeType === 'image/png') return;
  if (mimeType === 'image/heic' || mimeType === 'image/heif') {
    throw providerError('invalid_request', 415, 'HEIC/HEIF 解码尚未启用；当前只处理 JPEG/PNG，原件未修改', false);
  }
  throw providerError('invalid_request', 415, 'DeepSeek OCR 当前适配仅接受内容与格式相符的 JPEG/PNG 图片', false);
}

function providerErrorForPreparation(error: ImagePreparationError): ProviderError {
  switch (error.code) {
    case 'unsupported_format':
    case 'mime_type_mismatch':
    case 'multi_frame_image':
      return providerError('invalid_request', 415, error.message, false);
    case 'pixel_limit_exceeded':
    case 'tile_too_large':
      return providerError('invalid_request', 413, error.message, false);
    case 'tile_processing_failed':
      return providerError('invalid_request', 422, error.message, false);
    case 'invalid_options':
      return providerError('unknown', 500, 'DeepSeek OCR 图片预处理配置无效', false);
    case 'invalid_image':
      return providerError('invalid_request', 400, error.message, false);
  }
}

function providerErrorForStatus(status: number): ProviderError {
  if (status === 401 || status === 403) return providerError('auth', status, 'DeepSeek OCR 平台凭据无效或无权限', false);
  if (status === 408) return providerError('timeout', status, 'DeepSeek OCR 请求超时', true);
  if (status === 429) return providerError('rate_limited', status, 'DeepSeek OCR 请求频率受限', true);
  if (status === 404) return providerError('model_not_found', status, 'DeepSeek OCR 模型或接口不存在', false);
  if (status >= 500) return providerError('provider_down', status, 'DeepSeek OCR 服务暂不可用', true);
  if (status >= 400) return providerError('invalid_request', status, 'DeepSeek OCR 拒绝了图片请求', false);
  return providerError('unknown', status, 'DeepSeek OCR 返回了无法识别的状态', false);
}

function isTimeoutError(error: unknown): boolean {
  return isRecord(error) && (error.name === 'AbortError' || error.name === 'TimeoutError');
}

function parseUsage(value: unknown): OcrResponse['usage'] {
  if (!isRecord(value)) return undefined;
  const promptTokens = value.prompt_tokens;
  const completionTokens = value.completion_tokens;
  if (!Number.isSafeInteger(promptTokens) || !Number.isSafeInteger(completionTokens)
    || Number(promptTokens) < 0 || Number(completionTokens) < 0
    || !Number.isSafeInteger(Number(promptTokens) + Number(completionTokens))) return undefined;
  return { promptTokens: Number(promptTokens), completionTokens: Number(completionTokens) };
}

function parseResponse(value: unknown): OcrResponse {
  const usage = parseUsage(isRecord(value) ? value.usage : undefined);
  const failWithUsage = (kind: Parameters<typeof providerError>[0], status: number, message: string): never => {
    if (usage) throw new OcrProviderUsageError({ kind, status, message, retryable: false, usage });
    throw providerError(kind, status, message, false);
  };
  const firstChoice = isRecord(value) && Array.isArray(value.choices) ? value.choices[0] : undefined;
  if (!isRecord(firstChoice)) failWithUsage('provider_down', 502, 'DeepSeek OCR 响应格式无效');
  if (firstChoice.finish_reason === 'length') {
    failWithUsage('invalid_request', 502, 'OCR 输出达到额度上限，结果可能不完整；未保存部分识别内容');
  }
  if (firstChoice.finish_reason !== 'stop') {
    failWithUsage('provider_down', 502, 'OCR 未正常完成，未保存部分识别内容；请稍后重试');
  }
  const message = firstChoice.message;
  const content = isRecord(message) && typeof message.content === 'string' ? message.content.trim() : '';
  if (!content) failWithUsage('provider_down', 502, 'DeepSeek OCR 未返回可用识别文本');
  return { text: content, blocks: [], ...(usage ? { usage } : {}) };
}

async function callDeepSeek(
  input: OcrRequest,
  tile: PreparedOcrImageTile,
  apiKey: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  maxOutputTokens: number,
): Promise<OcrResponse> {
  if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1) {
    throw providerError('invalid_request', 400, '额度服务未提供有效的 OCR 输出预占上限', false);
  }
  const dataUrl = `data:${input.mimeType};base64,${input.content.toString('base64')}`;
  const tilePrompt = tile.totalTiles === 1 ? OCR_PROMPT
    : `${OCR_PROMPT}\n当前是原图第 ${tile.index + 1}/${tile.totalTiles} 个切片（第 ${tile.row + 1} 行、第 ${tile.column + 1} 列），左上角源图坐标为 (${tile.left}, ${tile.top})；只识别本切片中可见内容。`;
  let response: Response;
  try {
    response = await fetchImpl(DEEPSEEK_OCR_ENDPOINT, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        model: DEEPSEEK_OCR_MODEL,
        max_tokens: maxOutputTokens,
        stream: false,
        messages: [{ role: 'user', content: [
          { type: 'text', text: tilePrompt },
          { type: 'image_url', image_url: { url: dataUrl, detail: 'original' } },
        ] }],
      }),
    });
  } catch (error) {
    if (isTimeoutError(error)) throw providerError('timeout', 0, 'DeepSeek OCR 请求超时', true);
    throw providerError('provider_down', 0, '无法连接 DeepSeek OCR 服务', true);
  }
  if (!response.ok) throw providerErrorForStatus(response.status);
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw providerError('provider_down', 502, 'DeepSeek OCR 响应不是有效 JSON', false);
  }
  return parseResponse(payload);
}

/**
 * JPEG/PNG DeepSeek adapter. It auto-orients and processes row-major overlapping
 * tiles, each through a distinct invocation of the injected budget runner. Any
 * failed tile rejects the full OCR result; prior physical calls stay settled.
 * This factory is intentionally not registered in the default-off platform facade.
 */
export function createDeepSeekOcrAdapter(options: DeepSeekOcrAdapterOptions): OcrAdapter {
  const apiKey = options.apiKey?.trim();
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEEPSEEK_OCR_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error('DeepSeek OCR timeoutMs must be a positive integer');
  return {
    provider: 'deepseek',
    async ocr(input): Promise<OcrResponse> {
      if (!apiKey) throw providerError('auth', 0, `缺少平台配置 ${PLATFORM_OCR_API_KEY_ENV}，DeepSeek OCR 未发送图片`, false);
      validateImage(input);
      if (!input.budgetContext || !input.budgetContext.teacherId.trim()) {
        throw providerError('invalid_request', 409, DEEPSEEK_OCR_PENDING_BUDGET_CONTEXT_MESSAGE, false);
      }

      const textSegments: string[] = [];
      const blocks: OcrLayoutBlock[] = [];
      let promptTokens = 0;
      let completionTokens = 0;
      try {
        const prepared = await prepareOcrImage({ content: input.content, mimeType: input.mimeType }, {
          maxTileBytes: DEEPSEEK_OCR_MAX_INLINE_IMAGE_BYTES,
        });
        // Each tile is a separate physical provider call and therefore receives
        // its own reservation/settlement. The row-major loop preserves reading order.
        for await (const tile of prepared.tiles()) {
          const tileRequest: OcrRequest = { ...input, content: tile.content, mimeType: tile.mimeType };
          const result = await options.runBudgeted(input.budgetContext, limits =>
            callDeepSeek(tileRequest, tile, apiKey, fetchImpl, timeoutMs, limits.maxOutputTokens));
          if (!result.usage) {
            throw providerError('unknown', 502, 'DeepSeek OCR 用量无法核验，结果未作为完整识别返回', false);
          }
          const nextPromptTokens = promptTokens + result.usage.promptTokens;
          const nextCompletionTokens = completionTokens + result.usage.completionTokens;
          if (!Number.isSafeInteger(nextPromptTokens) || !Number.isSafeInteger(nextCompletionTokens)) {
            throw providerError('unknown', 502, 'DeepSeek OCR 汇总用量超出安全整数范围，识别结果未返回', false);
          }
          promptTokens = nextPromptTokens;
          completionTokens = nextCompletionTokens;
          textSegments.push(result.text);
          // DeepSeek returns text rather than word-level geometry; this coarse
          // box records the source-image region read for this ordered segment.
          blocks.push({
            text: result.text,
            bbox: { x: tile.left, y: tile.top, w: tile.width, h: tile.height },
          });
        }
      } catch (error) {
        if (error instanceof ImagePreparationError) throw providerErrorForPreparation(error);
        throw error;
      }

      return {
        text: textSegments.join('\n'),
        blocks,
        usage: { promptTokens, completionTokens },
      };
    },
  };
}
