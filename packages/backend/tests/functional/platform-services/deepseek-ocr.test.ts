import sharp from 'sharp';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { AiBudgetService } from '../../../src/features/provider-usage/ai-budget-service.js';
import { createOcrBudgetRunner } from '../../../src/features/provider-usage/ocr-budget-runner.js';
import {
  DEEPSEEK_OCR_ENDPOINT,
  DEEPSEEK_OCR_MODEL,
  PLATFORM_OCR_API_KEY_ENV,
  createDeepSeekOcrAdapter,
  createPlatformServices,
  OcrProviderUsageError,
  readDeepSeekOcrConfig,
  type OcrBudgetRunner,
  type OcrRequest,
} from '../../../src/shared/platform-services/index.js';

let png: Buffer;
let request: OcrRequest;

beforeAll(async () => {
  png = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 20, g: 80, b: 140 } } }).png().toBuffer();
  request = {
    assetId: 'asset-1', sha256: 'a'.repeat(64), content: png, mimeType: 'image/png',
    budgetContext: { teacherId: 'teacher-1', taskId: 'capture-task-1', executionId: 'execution-1', channel: 'web' },
  };
});

async function createWidePng(): Promise<Buffer> {
  const width = 4097;
  const height = 4;
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 3;
      pixels[offset] = x % 256;
      pixels[offset + 1] = y * 40;
      pixels[offset + 2] = (x + y * 17) % 256;
    }
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function budgetRunner(events: string[] = []): OcrBudgetRunner {
  return async (_context, providerCall) => {
    events.push('reserved');
    try {
      const value = await providerCall({ maxOutputTokens: 321 });
      events.push(value.usage ? 'settled:reported' : 'settled:unknown');
      return value;
    } catch (error) {
      events.push(error instanceof OcrProviderUsageError ? 'settled:reported-error' : 'settled:unknown');
      throw error;
    }
  };
}

function successPayload(usage?: unknown) {
  return {
    choices: [{ message: { content: '第一行\n第二行' }, finish_reason: 'stop' }],
    ...(usage !== undefined ? { usage } : {}),
  };
}

describe('DeepSeek OCR adapter', () => {
  it('平台配置只读平台 OCR key，且平台服务默认关闭', () => {
    expect(readDeepSeekOcrConfig({ [PLATFORM_OCR_API_KEY_ENV]: '  platform-secret  ' } as NodeJS.ProcessEnv))
      .toEqual({ apiKey: 'platform-secret' });
    expect(createPlatformServices({ [PLATFORM_OCR_API_KEY_ENV]: 'platform-secret' } as NodeJS.ProcessEnv)).toEqual({});
  });

  it('单个切片由预算 runner 包住唯一 provider call，并返回切片范围与精确 usage', async () => {
    const events: string[] = [];
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      events.push('provider'); capturedUrl = String(url); capturedInit = init;
      return response(successPayload({ prompt_tokens: 1034, completion_tokens: 27, total_tokens: 1061 }));
    });
    const adapter = createDeepSeekOcrAdapter({ apiKey: 'platform-secret', fetchImpl, runBudgeted: budgetRunner(events) });

    const result = await adapter.ocr(request);
    const payload = JSON.parse(String(capturedInit?.body)) as {
      model: string; max_tokens: number; stream: boolean;
      messages: Array<{ role: string; content: Array<{ type: string; text?: string; image_url?: { url: string; detail: string } }> }>;
    };
    expect(events).toEqual(['reserved', 'provider', 'settled:reported']);
    expect(capturedUrl).toBe(DEEPSEEK_OCR_ENDPOINT);
    expect(capturedInit?.method).toBe('POST');
    expect((capturedInit?.headers as Record<string, string>).authorization).toBe('Bearer platform-secret');
    expect(payload).toMatchObject({ model: DEEPSEEK_OCR_MODEL, max_tokens: 321, stream: false });
    expect(payload.messages).toHaveLength(1);
    expect(payload.messages[0]?.role).toBe('user');
    const imageUrl = payload.messages[0]?.content[1]?.image_url?.url ?? '';
    expect(payload.messages[0]?.content[1]?.type).toBe('image_url');
    expect(imageUrl).toMatch(/^data:image\/png;base64,/);
    expect(await sharp(Buffer.from(imageUrl.slice(imageUrl.indexOf(',') + 1), 'base64')).metadata())
      .toMatchObject({ width: 4, height: 4, format: 'png' });
    expect(result).toEqual({
      text: '第一行\n第二行',
      blocks: [{ text: '第一行\n第二行', bbox: { x: 0, y: 0, w: 4, h: 4 } }],
      usage: { promptTokens: 1034, completionTokens: 27 },
    });
  });

  it('供应商缺 usage 时保留 unknown，不将识别文本作为成功结果返回', async () => {
    const events: string[] = [];
    const adapter = createDeepSeekOcrAdapter({ apiKey: 'key', runBudgeted: budgetRunner(events),
      fetchImpl: vi.fn(async () => response(successPayload())) });
    await expect(adapter.ocr(request)).rejects.toMatchObject({ kind: 'unknown', message: expect.stringContaining('未作为完整识别') });
    expect(events).toEqual(['reserved', 'settled:unknown']);
  });

  it('预算 hook 结算失败时不返回识别结果', async () => {
    const adapter = createDeepSeekOcrAdapter({ apiKey: 'key',
      runBudgeted: async (_context, providerCall) => {
        await providerCall({ maxOutputTokens: 321 });
        throw new Error('settlement unavailable');
      },
      fetchImpl: vi.fn(async () => response(successPayload({ prompt_tokens: 12, completion_tokens: 3 }))) });
    await expect(adapter.ocr(request)).rejects.toThrow('settlement unavailable');
  });

  it('没有 key、额度上下文或受支持的 JPEG/PNG 时不调用预算 hook 或供应商', async () => {
    const runBudgeted = vi.fn(budgetRunner());
    const fetchImpl = vi.fn(async () => response(successPayload()));
    const adapter = createDeepSeekOcrAdapter({ apiKey: '  ', runBudgeted, fetchImpl });
    await expect(adapter.ocr(request)).rejects.toMatchObject({ kind: 'auth' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(runBudgeted).not.toHaveBeenCalled();

    const configured = createDeepSeekOcrAdapter({ apiKey: 'key', runBudgeted, fetchImpl });
    await expect(configured.ocr({ ...request, budgetContext: undefined })).rejects.toMatchObject({ kind: 'invalid_request' });
    await expect(configured.ocr({ ...request, mimeType: 'image/jpeg' })).rejects.toMatchObject({ kind: 'invalid_request' });
    await expect(configured.ocr({ ...request, mimeType: 'image/heic' })).rejects.toMatchObject({
      kind: 'invalid_request', status: 415, message: expect.stringContaining('HEIC/HEIF 解码尚未启用'),
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(runBudgeted).not.toHaveBeenCalled();
  });

  it('JPEG 自动方向后以 PNG 切片发送并保留源图坐标', async () => {
    const jpeg = await sharp({ create: { width: 3, height: 2, channels: 3, background: { r: 130, g: 50, b: 80 } } })
      .jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      const imageUrl = body.messages[0].content[1].image_url.url as string;
      expect(imageUrl).toMatch(/^data:image\/png;base64,/);
      expect(await sharp(Buffer.from(imageUrl.slice(imageUrl.indexOf(',') + 1), 'base64')).metadata())
        .toMatchObject({ width: 2, height: 3, format: 'png' });
      return response(successPayload({ prompt_tokens: 5, completion_tokens: 2 }));
    });
    const adapter = createDeepSeekOcrAdapter({ apiKey: 'key', runBudgeted: budgetRunner(), fetchImpl });
    await expect(adapter.ocr({ ...request, content: jpeg, mimeType: 'image/jpeg' })).resolves.toMatchObject({
      blocks: [{ bbox: { x: 0, y: 0, w: 2, h: 3 } }],
      usage: { promptTokens: 5, completionTokens: 2 },
    });
  });

  it('每个重叠切片独立预占与结算，并按行优先汇总文本、位置和真实用量', async () => {
    const events: string[] = [];
    const sentTiles: Array<{ width: number | undefined; height: number | undefined; prompt: string }> = [];
    let call = 0;
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      events.push('provider');
      call += 1;
      const payload = JSON.parse(String(init?.body));
      const imageUrl = payload.messages[0].content[1].image_url.url as string;
      const tileMetadata = await sharp(Buffer.from(imageUrl.slice(imageUrl.indexOf(',') + 1), 'base64')).metadata();
      sentTiles.push({ width: tileMetadata.width, height: tileMetadata.height, prompt: payload.messages[0].content[0].text });
      return response({
        choices: [{ message: { content: `切片-${call}` }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10 + call, completion_tokens: call },
      });
    });
    const runBudgeted = vi.fn(budgetRunner(events));
    const adapter = createDeepSeekOcrAdapter({ apiKey: 'key', runBudgeted, fetchImpl });
    const result = await adapter.ocr({ ...request, content: await createWidePng() });

    expect(events).toEqual([
      'reserved', 'provider', 'settled:reported',
      'reserved', 'provider', 'settled:reported',
      'reserved', 'provider', 'settled:reported',
    ]);
    expect(runBudgeted).toHaveBeenCalledTimes(3);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(sentTiles.map(({ width, height }) => [width, height])).toEqual([[2048, 4], [2048, 4], [2048, 4]]);
    expect(sentTiles.map(({ prompt }) => prompt)).toEqual([
      expect.stringContaining('第 1/3 个切片'),
      expect.stringContaining('第 2/3 个切片'),
      expect.stringContaining('第 3/3 个切片'),
    ]);
    expect(result).toEqual({
      text: '切片-1\n切片-2\n切片-3',
      blocks: [
        { text: '切片-1', bbox: { x: 0, y: 0, w: 2048, h: 4 } },
        { text: '切片-2', bbox: { x: 1024, y: 0, w: 2048, h: 4 } },
        { text: '切片-3', bbox: { x: 2049, y: 0, w: 2048, h: 4 } },
      ],
      usage: { promptTokens: 36, completionTokens: 6 },
    });
  });

  it('与正式 OCR 预算 runner 联用时为每个物理请求创建独立预占并逐片结算用量', async () => {
    const policy = {
      model: DEEPSEEK_OCR_MODEL,
      teacherDailyTokens: 100_000,
      platformDailyTokens: 200_000,
      teacherDailyCostMicroCny: 100_000,
      platformDailyCostMicroCny: 200_000,
      maxInputTokens: 2048,
      maxOutputTokens: 321,
      inputMicroCnyPerMillion: 1_000_000,
      outputMicroCnyPerMillion: 1_000_000,
      version: 7,
    } as NonNullable<Awaited<ReturnType<AiBudgetService['policy']>>>;
    const reservations: Array<Parameters<AiBudgetService['reserve']>[0]> = [];
    const settlements: Array<{ id: string; teacherId: string; usage: Parameters<AiBudgetService['settle']>[2] }> = [];
    const service: Pick<AiBudgetService, 'policy' | 'reserve' | 'settle'> = {
      policy: vi.fn(async () => policy),
      reserve: vi.fn(async (input) => {
        reservations.push(input);
        return {} as Awaited<ReturnType<AiBudgetService['reserve']>>;
      }),
      settle: vi.fn(async (id, teacherId, usage) => {
        settlements.push({ id, teacherId, usage });
        return { state: 'reported' } as Awaited<ReturnType<AiBudgetService['settle']>>;
      }),
    };
    let call = 0;
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      call += 1;
      expect(JSON.parse(String(init?.body)).max_tokens).toBe(policy.maxOutputTokens);
      return response({
        choices: [{ message: { content: `片段-${call}` }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 100 + call, completion_tokens: 10 + call },
      });
    });
    const adapter = createDeepSeekOcrAdapter({ apiKey: 'key', runBudgeted: createOcrBudgetRunner(service), fetchImpl });
    const result = await adapter.ocr({ ...request, content: await createWidePng() });

    expect(service.policy).toHaveBeenCalledTimes(3);
    expect(reservations).toHaveLength(3);
    expect(new Set(reservations.map(({ id }) => id)).size).toBe(3);
    expect(reservations.map(({ teacherId, model, settingsVersion }) => ({ teacherId, model, settingsVersion })))
      .toEqual(Array.from({ length: 3 }, () => ({ teacherId: 'teacher-1', model: DEEPSEEK_OCR_MODEL, settingsVersion: 7 })));
    expect(settlements).toEqual(reservations.map(({ id, teacherId }, index) => ({
      id, teacherId, usage: { promptTokens: 101 + index, completionTokens: 11 + index },
    })));
    expect(result.usage).toEqual({ promptTokens: 306, completionTokens: 36 });
  });

  it('中间切片识别失败时只结算已调用切片并拒绝整张图片', async () => {
    const events: string[] = [];
    let call = 0;
    const fetchImpl = vi.fn(async () => {
      events.push('provider');
      call += 1;
      if (call === 2) {
        return response({
          choices: [{ message: { content: '部分文本' }, finish_reason: 'length' }],
          usage: { prompt_tokens: 17, completion_tokens: 3 },
        });
      }
      return response({
        choices: [{ message: { content: '切片-1' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 11, completion_tokens: 2 },
      });
    });
    const adapter = createDeepSeekOcrAdapter({ apiKey: 'key', runBudgeted: budgetRunner(events), fetchImpl });

    await expect(adapter.ocr({ ...request, content: await createWidePng() })).rejects.toMatchObject({
      name: 'OcrProviderUsageError',
      usage: { promptTokens: 17, completionTokens: 3 },
    });
    expect(events).toEqual([
      'reserved', 'provider', 'settled:reported',
      'reserved', 'provider', 'settled:reported-error',
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('生成后续切片解码失败时保留已结算调用但拒绝返回部分 OCR', async () => {
    const events: string[] = [];
    const widePng = await createWidePng();
    const fetchImpl = vi.fn(async () => {
      events.push('provider');
      // Simulate the source becoming unreadable between lazy tile iterations.
      widePng.fill(0);
      return response(successPayload({ prompt_tokens: 11, completion_tokens: 2 }));
    });
    const adapter = createDeepSeekOcrAdapter({ apiKey: 'key', runBudgeted: budgetRunner(events), fetchImpl });

    await expect(adapter.ocr({ ...request, content: widePng })).rejects.toMatchObject({
      kind: 'invalid_request', status: 422,
    });
    expect(events).toEqual(['reserved', 'provider', 'settled:reported']);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('中间切片额度预占失败时不发送后续切片，也不返回前序部分文本', async () => {
    const events: string[] = [];
    let reservations = 0;
    const budgetRunnerOnceThenFail: OcrBudgetRunner = async (context, providerCall) => {
      reservations += 1;
      if (reservations === 2) {
        events.push('reserve:failed');
        throw new Error('quota unavailable');
      }
      return budgetRunner(events)(context, providerCall);
    };
    const fetchImpl = vi.fn(async () => {
      events.push('provider');
      return response(successPayload({ prompt_tokens: 11, completion_tokens: 2 }));
    });
    const adapter = createDeepSeekOcrAdapter({ apiKey: 'key', runBudgeted: budgetRunnerOnceThenFail, fetchImpl });

    await expect(adapter.ocr({ ...request, content: await createWidePng() })).rejects.toThrow('quota unavailable');
    expect(reservations).toBe(2);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['reserved', 'provider', 'settled:reported', 'reserve:failed']);
  });

  it.each([
    [401, 'auth', false],
    [429, 'rate_limited', true],
    [500, 'provider_down', true],
  ] as const)('HTTP %i 映射明确错误，并让额度 runner 看见无 usage 的失败', async (status, kind, retryable) => {
    const events: string[] = [];
    const adapter = createDeepSeekOcrAdapter({ apiKey: 'key', runBudgeted: budgetRunner(events),
      fetchImpl: vi.fn(async () => response({ error: 'provider detail must not leak' }, status)) });
    await expect(adapter.ocr(request)).rejects.toMatchObject({ kind, retryable });
    expect(events).toEqual(['reserved', 'settled:unknown']);
  });

  it('带有真实 usage 的截断或无效结果可供预算结算，但仍拒绝 OCR 成功', async () => {
    const usage = { prompt_tokens: 44, completion_tokens: 9, total_tokens: 53 };
    const events: string[] = [];
    const truncated = createDeepSeekOcrAdapter({ apiKey: 'key', runBudgeted: budgetRunner(events),
      fetchImpl: vi.fn(async () => response({ choices: [{ message: { content: '部分文本' }, finish_reason: 'length' }], usage })) });
    await expect(truncated.ocr(request)).rejects.toMatchObject({
      name: 'OcrProviderUsageError', kind: 'invalid_request', message: expect.stringContaining('不完整'),
      usage: { promptTokens: 44, completionTokens: 9 },
    });
    expect(events).toEqual(['reserved', 'settled:reported-error']);

    const malformed = createDeepSeekOcrAdapter({ apiKey: 'key', runBudgeted: budgetRunner(),
      fetchImpl: vi.fn(async () => response({ choices: [], usage })) });
    await expect(malformed.ocr(request)).rejects.toMatchObject({
      name: 'OcrProviderUsageError', kind: 'provider_down', usage: { promptTokens: 44, completionTokens: 9 },
    });

    const emptyText = createDeepSeekOcrAdapter({ apiKey: 'key', runBudgeted: budgetRunner(),
      fetchImpl: vi.fn(async () => response({ choices: [{ message: { content: '   ' }, finish_reason: 'stop' }], usage })) });
    await expect(emptyText.ocr(request)).rejects.toMatchObject({
      name: 'OcrProviderUsageError', kind: 'provider_down', usage: { promptTokens: 44, completionTokens: 9 },
    });

    const noUsage = createDeepSeekOcrAdapter({ apiKey: 'key', runBudgeted: budgetRunner(),
      fetchImpl: vi.fn(async () => response({ choices: [{ message: { content: '部分文本' }, finish_reason: 'length' }] })) });
    await expect(noUsage.ocr(request)).rejects.toMatchObject({
      name: 'ProviderError', kind: 'invalid_request',
    });

    const timeout = createDeepSeekOcrAdapter({ apiKey: 'key', runBudgeted: budgetRunner(),
      fetchImpl: vi.fn(async () => { throw new DOMException('timeout', 'TimeoutError'); }) });
    await expect(timeout.ocr(request)).rejects.toMatchObject({ kind: 'timeout', retryable: true });
  });
});
