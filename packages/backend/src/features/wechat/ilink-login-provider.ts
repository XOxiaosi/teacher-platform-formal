import { err, internalError, ok, validationError, type CommonError, type Result } from '@teacher-platform/contracts';
import { buildIlinkHeaders, ILINK_DEFAULT_BASE_URL } from './ilink-transport.js';

export interface IlinkSession {
  botToken: string;
  botId: string;
  externalUserId: string;
  baseUrl: string;
}
export type IlinkLoginPoll =
  | { status: 'pending' | 'scanned' | 'expired' | 'verification_required' | 'failed' }
  | { status: 'confirmed'; session: IlinkSession }
  | { status: 'redirect'; baseUrl: string };
export interface IlinkLoginProvider {
  create(): Promise<Result<{ qrcode: string; qrContent: string }, CommonError>>;
  poll(input: { qrcode: string; baseUrl?: string; verificationCode?: string }): Promise<Result<IlinkLoginPoll, CommonError>>;
}

/** Only provider-owned HTTPS origins may receive login polling or bearer credentials. */
export function trustedIlinkBaseUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port
      || !(url.hostname === 'ilinkai.weixin.qq.com' || url.hostname.endsWith('.ilinkai.weixin.qq.com'))
      || url.pathname !== '/' || url.search || url.hash) return null;
    return url.origin;
  } catch { return null; }
}

/** Protocol reference: Tencent/openclaw-weixin v2.4.9, MIT, docs/protocol.md.
 * This adapter implements the wire contract independently; no SDK code is copied. */
export function createIlinkLoginProvider(options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {}): IlinkLoginProvider {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  async function request(url: URL, method: 'GET' | 'POST'): Promise<Result<Record<string, unknown>, CommonError>> {
    try {
      const response = await fetchImpl(url, {
        method, redirect: 'error', signal: AbortSignal.timeout(options.timeoutMs ?? 35_000),
        headers: { ...(method === 'POST' ? buildIlinkHeaders('') : {}),
          'iLink-App-Id': 'bot', 'iLink-App-ClientVersion': String((2 << 16) | (4 << 8) | 9) },
        ...(method === 'POST' ? { body: JSON.stringify({ local_token_list: [] }) } : {}),
      });
      // QR status is a long poll. A temporary gateway outage must not discard a
      // still-valid scan; the connection service bounds retries by the QR TTL.
      if (method === 'GET' && [502, 503, 504].includes(response.status)) return ok({ status: 'wait' });
      if (!response.ok) return err(internalError('微信连接服务暂时不可用，请稍后重试'));
      const body: unknown = await response.json();
      if (!body || typeof body !== 'object' || Array.isArray(body)) return err(internalError('微信连接服务返回异常，请重新连接'));
      const data = body as Record<string, unknown>;
      if ((data.ret !== undefined && data.ret !== 0) || (data.errcode !== undefined && data.errcode !== 0)) {
        return err(internalError('微信连接请求未成功，请重新连接'));
      }
      return ok(data);
    } catch (error) {
      if (method === 'GET' && error instanceof Error && ['TimeoutError', 'AbortError', 'TypeError'].includes(error.name)) return ok({ status: 'wait' });
      // Never surface provider bodies, tokens, QR secrets or request URLs.
      return err(internalError('暂时无法连接微信，请检查网络后重试'));
    }
  }
  return {
    async create() {
      const response = await request(new URL('/ilink/bot/get_bot_qrcode?bot_type=3', ILINK_DEFAULT_BASE_URL), 'POST');
      if (!response.ok) return response;
      const { qrcode, qrcode_img_content: qrContent } = response.value;
      if (typeof qrcode !== 'string' || !qrcode || typeof qrContent !== 'string' || !qrContent || qrContent.length > 4096) {
        return err(internalError('微信二维码获取失败，请重试'));
      }
      return ok({ qrcode, qrContent });
    },
    async poll(input) {
      const baseUrl = trustedIlinkBaseUrl(input.baseUrl ?? ILINK_DEFAULT_BASE_URL);
      if (!baseUrl) return err(internalError('微信连接地址无效，请重新连接'));
      const url = new URL('/ilink/bot/get_qrcode_status', baseUrl);
      url.searchParams.set('qrcode', input.qrcode);
      if (input.verificationCode) url.searchParams.set('verify_code', input.verificationCode);
      const response = await request(url, 'GET');
      if (!response.ok) return response;
      const data = response.value;
      if (data.status === 'wait') return ok({ status: 'pending' });
      if (data.status === 'scaned') return ok({ status: 'scanned' });
      if (data.status === 'expired') return ok({ status: 'expired' });
      if (data.status === 'need_verifycode') return ok({ status: 'verification_required' });
      if (data.status === 'verify_code_blocked') return err(validationError('验证码尝试次数过多，请刷新二维码后重新连接'));
      if (data.status === 'binded_redirect') return err(validationError('此机器人已连接，请刷新连接状态；仍未连接时请在微信中重新选择机器人'));
      if (data.status === 'scaned_but_redirect' && typeof data.redirect_host === 'string') {
        const redirect = trustedIlinkBaseUrl(`https://${data.redirect_host}`);
        if (redirect) return ok({ status: 'redirect', baseUrl: redirect });
      }
      if (data.status === 'confirmed') {
        const sessionBase = typeof data.baseurl === 'string' ? trustedIlinkBaseUrl(data.baseurl) : baseUrl;
        if (sessionBase && [data.bot_token, data.ilink_bot_id, data.ilink_user_id].every(value => typeof value === 'string' && value.trim())) {
          return ok({ status: 'confirmed', session: { botToken: data.bot_token as string, botId: data.ilink_bot_id as string,
            externalUserId: data.ilink_user_id as string, baseUrl: sessionBase } });
        }
      }
      return ok({ status: 'failed' });
    },
  };
}
