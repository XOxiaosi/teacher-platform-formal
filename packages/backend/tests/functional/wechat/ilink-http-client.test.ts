import { describe, expect, it, vi } from 'vitest';
import { internalError } from '@teacher-platform/contracts';
import {
  buildIlinkHeaders,
  createIlinkHttpClient,
  isAbortError,
  isIlinkSessionExpiredError,
  randomWechatUin,
  type IlinkHttpClient,
} from '../../../src/features/wechat/index.js';

/** HTTP 协议边界：合成响应验证请求形状、错误脱敏与超时；不调用真实服务。 */
const BASE_URL = 'https://ilinkai.weixin.qq.com';

function jsonResponse(body: unknown) {
  return { ok: true, status: 200, text: async () => JSON.stringify(body) };
}

function httpErrorResponse(status: number, text: string) {
  return { ok: false, status, text: async () => text };
}

function hangingFetchAbortable(_url: string, init?: { signal?: AbortSignal }) {
  return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener(
      'abort',
      () => reject(new DOMException('The operation was aborted.', 'AbortError')),
      { once: true },
    );
  });
}

function makeClient(fetchImpl: typeof fetch, botToken = 'wx-bot-token'): IlinkHttpClient {
  return createIlinkHttpClient({ apiBaseUrl: BASE_URL, botToken, fetchImpl });
}

describe('W0 契约：iLink HTTP client（请求形状/响应解析/错误归一）', () => {
  it('POST 请求形状：URL 拼接、方法、W0 冻结头（AuthorizationType/X-WECHAT-UIN/Bearer）、JSON body', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ret: 0 }));
    const client = makeClient(fetchMock as unknown as typeof fetch);
    const result = await client.post('ilink/bot/sendmessage', { msg: { hello: 1 } });

    expect(result.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(`${BASE_URL}/ilink/bot/sendmessage`);
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(init.headers['AuthorizationType']).toBe('ilink_bot_token');
    expect(init.headers['Authorization']).toBe('Bearer wx-bot-token');
    expect(typeof init.headers['X-WECHAT-UIN']).toBe('string');
    expect(init.headers['X-WECHAT-UIN'].length).toBeGreaterThan(0);
    expect(JSON.parse(init.body)).toEqual({ msg: { hello: 1 } });
  });

  it('请求头：无 bot_token 时不带 Authorization（登录端点形态，W0 冻结）', async () => {
    const headers = buildIlinkHeaders('');
    expect(headers.Authorization).toBeUndefined();
    expect(headers.AuthorizationType).toBe('ilink_bot_token');
    const withToken = buildIlinkHeaders('tok-1');
    expect(withToken.Authorization).toBe('Bearer tok-1');
  });

  it('randomWechatUin：uint32 → base64 非空串', () => {
    const uin = randomWechatUin();
    expect(typeof uin).toBe('string');
    expect(uin.length).toBeGreaterThan(0);
    expect(() => Buffer.from(uin, 'base64')).not.toThrow();
  });

  it('成功响应：ret=0 → ok(响应 JSON)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ret: 0, get_updates_buf: 'buf-1', msgs: [] }));
    const client = makeClient(fetchMock as unknown as typeof fetch);
    const result = await client.post('ilink/bot/getupdates', {});
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toMatchObject({ ret: 0, get_updates_buf: 'buf-1' });
    }
  });

  it('HTTP 非 2xx → INTERNAL_ERROR（消息含端点 + 状态码，不包含响应正文）', async () => {
    const fetchMock = vi.fn().mockResolvedValue(httpErrorResponse(500, 'internal boom'));
    const client = makeClient(fetchMock as unknown as typeof fetch);
    const result = await client.post('ilink/bot/getupdates', {});
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('INTERNAL_ERROR');
    expect(result.error.message).toContain('ilink/bot/getupdates HTTP 500');
    expect(result.error.message).not.toContain('internal boom');
  });

  it('业务错误：HTTP 200 但 ret≠0 → INTERNAL_ERROR（仅保留 ret/errcode，忽略 errmsg）', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ret: -1, errcode: 40001, errmsg: 'invalid token' }));
    const client = makeClient(fetchMock as unknown as typeof fetch);
    const result = await client.post('ilink/bot/getupdates', {});
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('INTERNAL_ERROR');
    expect(result.error.message).toContain('ret=-1');
    expect(result.error.message).toContain('errcode=40001');
    expect(result.error.message).not.toContain('invalid token');
  });

  it('响应不是合法 JSON → INTERNAL_ERROR', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => 'not-json' });
    const client = makeClient(fetchMock as unknown as typeof fetch);
    const result = await client.post('ilink/bot/getupdates', {});
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain('不是合法 JSON');
  });

  it('网络错误（fetch reject）→ INTERNAL_ERROR（网络错误归一）', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('ECONNRESET'));
    const client = makeClient(fetchMock as unknown as typeof fetch);
    const result = await client.post('ilink/bot/getupdates', {});
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('INTERNAL_ERROR');
    expect(result.error.message).toContain('网络连接失败');
  });

  it('超时（客户端 timer abort）→ 抛 AbortError（长轮询 40s 正常语义，调用方续拉）', async () => {
    const fetchMock = vi.fn().mockImplementation(hangingFetchAbortable);
    const client = makeClient(fetchMock as unknown as typeof fetch);
    const promise = client.post('ilink/bot/getupdates', {}, { timeoutMs: 50 });
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(isAbortError(new DOMException('aborted', 'AbortError'))).toBe(true);
    expect(isAbortError(new Error('boom'))).toBe(false);
  });

  it('外部 signal 中止（driver stop 场景）→ 抛 AbortError', async () => {
    const fetchMock = vi.fn().mockImplementation(hangingFetchAbortable);
    const client = makeClient(fetchMock as unknown as typeof fetch);
    const controller = new AbortController();
    const promise = client.post('ilink/bot/getupdates', {}, { signal: controller.signal });
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('isIlinkSessionExpiredError：ret/errcode=-14 → true（W0 冻结），其它 → false', () => {
    expect(isIlinkSessionExpiredError(internalError('ilink/bot/getupdates ret=-14 errcode=-14 errmsg=session'))).toBe(true);
    expect(isIlinkSessionExpiredError(internalError('ilink/bot/getupdates errcode=-14'))).toBe(true);
    expect(isIlinkSessionExpiredError(internalError('ilink/bot/getupdates ret=-1 errcode=40001'))).toBe(false);
  });
});
