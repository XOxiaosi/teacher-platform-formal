import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ok } from '@teacher-platform/contracts';
import { createWechatConnectionRouter } from '../../../backend/src/features/wechat/wechat-connection.routes';
import { createWechatConnectionService } from '../../../backend/src/features/wechat/wechat-connection-service';
import { createIlinkLoginProvider } from '../../../backend/src/features/wechat/ilink-login-provider';
import type { WechatSessionRepository } from '../../../backend/src/features/wechat/wechat-session-repository';
import { WechatConnection } from './WechatConnection';

let flushRequests: () => Promise<void> = async () => undefined;
// Real UI, HTTP client, router, connection service and provider adapter. Only the
// login cookie, credential store, transport status and upstream replies are synthetic.
function fixture() {
  let bound = false;
  let clock = 0;
  let transport: 'connecting' | 'connected' | null = null;
  const repository: WechatSessionRepository = {
    save: vi.fn(async () => { bound = true; return ok(undefined); }),
    remove: vi.fn(async () => { bound = false; return ok(undefined); }),
    list: async () => [], hasBinding: async () => bound,
    getBindingId: async () => bound ? 'synthetic-binding' : null,
  };
  const providerFetch = vi.fn<typeof fetch>();
  const service = createWechatConnectionService({
    provider: createIlinkLoginProvider({ fetchImpl: providerFetch }), repository, ttlMs: 300_000, now: () => clock,
    activate: async () => { transport = 'connecting'; },
    deactivate: async () => { transport = null; }, runtimeStatus: async () => transport,
  });
  const app = express(); app.use(express.json());
  app.use('/api/v1', createWechatConnectionRouter({
    validateToken: async token => token === 'synthetic-session' ? ok({ teacherId: 'synthetic-teacher' })
      : { ok: false, error: { code: 'PERMISSION_DENIED', message: '请先登录教师账号' } },
  }, service, async () => []));
  const pending = new Set<Promise<unknown>>();
  const responses: unknown[] = [];
  vi.stubGlobal('fetch', vi.fn((input: string | URL | Request, init?: RequestInit) => {
    const path = String(input);
    if (!path.startsWith('/api/v1/auth/wechat/')) throw new Error('Unexpected request outside the local WeChat test');
    expect(init?.credentials).toBe('include');
    const req = init?.method === 'POST' ? request(app).post(path) : request(app).get(path);
    req.set('Cookie', 'sessionToken=synthetic-session');
    if (init?.body) req.set('Content-Type', 'application/json').send(String(init.body));
    const result = req.then(response => {
      responses.push(response.body);
      return new Response(JSON.stringify(response.body), { status: response.status, headers: { 'Content-Type': 'application/json' } });
    });
    pending.add(result); void result.finally(() => pending.delete(result)); return result;
  }));
  async function flush() {
    await act(async () => {
      // HTTP completion precedes Response.json() and the caller's follow-up GET.
      for (let pass = 0; pass < 10; pass += 1) { await Promise.all([...pending]); await Promise.resolve(); }
    });
  }
  async function advance(ms: number) {
    await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); await flush();
  }
  flushRequests = flush;
  return { repository, providerFetch, responses, flush, advance, connect: () => { transport = 'connected'; }, expire: () => { clock = 300_001; } };
}

afterEach(async () => { cleanup(); await flushRequests(); vi.unstubAllGlobals(); vi.useRealTimers(); });
const reply = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });

describe('WeChat UI through the formal route and provider protocol', () => {
  it('stops retrying an unavailable upstream when the existing QR expires without creating another QR or binding', async () => {
    vi.useFakeTimers(); const f = fixture();
    f.providerFetch.mockResolvedValueOnce(reply({ qrcode: 'synthetic-expiring-qr', qrcode_img_content: 'https://weixin.qq.com/synthetic-qr' }))
      .mockImplementation(async () => new Response('synthetic gateway outage', { status: 502 }));
    render(<WechatConnection />); await f.flush();
    fireEvent.click(screen.getByRole('button', { name: '打开连接二维码' })); await f.flush();
    await f.advance(300); f.expire(); await f.advance(2000);
    expect(screen.getByText('二维码已过期')).toBeInTheDocument();
    expect(screen.queryByTitle('使用手机微信扫描连接二维码')).not.toBeInTheDocument();
    await f.advance(10_000);
    expect(f.providerFetch).toHaveBeenCalledTimes(2);
    expect(f.repository.save).not.toHaveBeenCalled();
  });
  it('keeps the same QR after a temporary gateway failure, then verifies, binds and waits for message transport', async () => {
    vi.useFakeTimers(); const f = fixture();
    f.providerFetch.mockResolvedValueOnce(reply({ qrcode: 'synthetic-private-qr', qrcode_img_content: 'https://weixin.qq.com/synthetic-qr' }))
      .mockResolvedValueOnce(new Response('synthetic gateway outage', { status: 503 }))
      .mockResolvedValueOnce(reply({ status: 'need_verifycode' }))
      .mockResolvedValueOnce(reply({ status: 'confirmed', bot_token: 'synthetic-bot-secret', ilink_bot_id: 'synthetic-bot',
        ilink_user_id: 'synthetic-user', baseurl: 'https://ilinkai.weixin.qq.com' }));
    render(<WechatConnection />); await f.flush();
    fireEvent.click(screen.getByRole('button', { name: '打开连接二维码' })); await f.flush();
    expect(screen.getByTitle('使用手机微信扫描连接二维码')).toBeInTheDocument();
    await f.advance(300);
    expect(screen.queryByText('连接失败')).not.toBeInTheDocument();
    expect(screen.getByTitle('使用手机微信扫描连接二维码')).toBeInTheDocument();
    expect(f.repository.save).not.toHaveBeenCalled();
    await f.advance(2000);
    fireEvent.change(screen.getByLabelText('手机微信显示的验证码'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: '提交验证码' })); await f.flush();
    expect(new URL(String(f.providerFetch.mock.calls[3][0])).searchParams.get('verify_code')).toBe('123456');
    expect(f.repository.save).toHaveBeenCalledWith('synthetic-teacher', {
      botToken: 'synthetic-bot-secret', botId: 'synthetic-bot', externalUserId: 'synthetic-user', baseUrl: 'https://ilinkai.weixin.qq.com',
    });
    expect(screen.getByText('正在连接')).toBeInTheDocument();
    expect(screen.queryByText('已连接')).not.toBeInTheDocument();
    f.connect(); await f.advance(2300);
    expect(screen.getByText('已连接')).toBeInTheDocument();
    expect(f.providerFetch).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(f.responses)).not.toMatch(/synthetic-private-qr|synthetic-bot-secret/);
    fireEvent.click(screen.getByRole('button', { name: '解除关联' }));
    expect(f.repository.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '确认解除关联' })); await f.flush();
    expect(f.repository.remove).toHaveBeenCalledWith('synthetic-teacher');
    expect(screen.getByText('尚未连接')).toBeInTheDocument();
  });
});
