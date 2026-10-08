import { describe, expect, it, vi } from 'vitest';
import { ok } from '@teacher-platform/contracts';
import { createWechatConnectionService } from '../../../src/features/wechat/wechat-connection-service.js';
import { createIlinkLoginProvider, trustedIlinkBaseUrl, type IlinkLoginPoll, type IlinkSession } from '../../../src/features/wechat/ilink-login-provider.js';
import type { WechatSessionRepository } from '../../../src/features/wechat/wechat-session-repository.js';
import { createIlinkHttpClient, isIlinkSessionExpiredError } from '../../../src/features/wechat/ilink-transport.js';
import { createWechatConnectionRouter } from '../../../src/features/wechat/wechat-connection.routes.js';
import express from 'express';
import request from 'supertest';

const session: IlinkSession = { botToken: 'synthetic-secret', botId: 'bot-1', externalUserId: 'wx-1', baseUrl: 'https://ilinkai.weixin.qq.com' };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
function fixture() {
  let bound = false; let clock = 0;
  const repository: WechatSessionRepository = { save: vi.fn(async () => { bound = true; return ok(undefined); }),
    remove: vi.fn(async () => { bound = false; return ok(undefined); }), list: vi.fn(async () => []), hasBinding: vi.fn(async () => bound), getBindingId: async () => bound ? 'binding-a' : null };
  const provider = { create: vi.fn(async () => ok({ qrcode: 'provider-secret', qrContent: 'https://weixin.qq.com/connect/synthetic' })),
    poll: vi.fn(async () => ok<IlinkLoginPoll>({ status: 'confirmed', session })) };
  const activate = vi.fn(async () => undefined); const deactivate = vi.fn(async () => undefined);
  const service = createWechatConnectionService({ repository, provider, ttlMs: 3000, now: () => clock, activate, deactivate,
    runtimeStatus: async () => bound ? 'connecting' : null });
  async function begin() { const result = await service.begin('teacher-a'); if (!result.ok) throw new Error('begin'); return result.value.state; }
  return { service, repository, provider, activate, deactivate, begin, advance: () => { clock = 4000; } };
}

describe('real provider QR protocol without network', () => {
  it('uses official client headers and refuses HTTP redirects carrying message credentials', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ ret: 0 })));
    const client = createIlinkHttpClient({ apiBaseUrl: session.baseUrl, botToken: session.botToken, fetchImpl });
    expect((await client.post('ilink/bot/getupdates', { get_updates_buf: 'synthetic-cursor' })).ok).toBe(true);
    expect(fetchImpl.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error', headers: {
      'iLink-App-Id': 'bot', 'iLink-App-ClientVersion': '132105', Authorization: 'Bearer synthetic-secret',
    } });
  });
  it.each(['verify_code_blocked', 'binded_redirect'])('explains terminal login state %s without manufacturing a binding', async status => {
    const provider = createIlinkLoginProvider({ fetchImpl: vi.fn(async () => new Response(JSON.stringify({ status }))) });
    const result = await provider.poll({ qrcode: 'qr-secret' });
    expect(result.ok).toBe(false); expect(JSON.stringify(result)).not.toContain('qr-secret');
  });
  it.each([502, 503, 504])('keeps a QR status poll alive after HTTP %s without hiding QR creation failures', async status => {
    const fetchImpl = vi.fn(async () => new Response('synthetic upstream body', { status }));
    const provider = createIlinkLoginProvider({ fetchImpl });
    expect(await provider.poll({ qrcode: 'qr' })).toEqual(ok({ status: 'pending' }));
    expect((await provider.create()).ok).toBe(false);
  });
  it('resumes polling after a network interruption and still requires provider confirmation', async () => {
    const fetchImpl = vi.fn().mockRejectedValueOnce(new TypeError('synthetic network failure with qr-secret'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'scaned' })));
    const provider = createIlinkLoginProvider({ fetchImpl });
    expect(await provider.poll({ qrcode: 'qr-secret' })).toEqual(ok({ status: 'pending' }));
    expect(await provider.poll({ qrcode: 'qr-secret' })).toEqual(ok({ status: 'scanned' }));
  });
  it.each([
    { body: 'not authorized', status: 401 },
    { body: JSON.stringify({ ret: -1 }), status: 200 },
    { body: 'invalid JSON', status: 200 },
  ])('does not turn authentication, business or protocol failures into pending', async ({ body, status }) => {
    const provider = createIlinkLoginProvider({ fetchImpl: vi.fn(async () => new Response(body, { status })) });
    expect((await provider.poll({ qrcode: 'qr' })).ok).toBe(false);
  });
  it.each([
    { body: JSON.stringify({ ret: 0, errcode: -14, errmsg: 'synthetic-secret context_token=secret' }), status: 200 },
    { body: 'synthetic-secret', status: 500 },
    { body: 'null', status: 200 },
    { body: '[]', status: 200 },
  ])('rejects malformed/error transport replies without retaining credential-bearing bodies', async ({ body, status }) => {
    const client = createIlinkHttpClient({ apiBaseUrl: session.baseUrl, botToken: session.botToken,
      fetchImpl: vi.fn(async () => new Response(body, { status })) });
    const result = await client.post('ilink/bot/getupdates', {});
    expect(result.ok).toBe(false); expect(JSON.stringify(result)).not.toContain(session.botToken);
    expect(JSON.stringify(result)).not.toContain('context_token');
    if (!result.ok && body.includes('-14')) expect(isIlinkSessionExpiredError(result.error)).toBe(true);
  });
  it('uses server QR content, POST creation, GET polling and keeps returned credentials server-side', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ qrcode: 'qr-key', qrcode_img_content: 'https://weixin.qq.com/real-provider-value' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'confirmed', bot_token: session.botToken, ilink_bot_id: session.botId, ilink_user_id: session.externalUserId, baseurl: session.baseUrl })));
    const provider = createIlinkLoginProvider({ fetchImpl });
    expect(await provider.create()).toEqual(ok({ qrcode: 'qr-key', qrContent: 'https://weixin.qq.com/real-provider-value' }));
    expect(fetchImpl.mock.calls[0][1]).toMatchObject({ method: 'POST', body: JSON.stringify({ local_token_list: [] }), redirect: 'error' });
    expect(await provider.poll({ qrcode: 'qr-key' })).toEqual(ok({ status: 'confirmed', session }));
    expect(fetchImpl.mock.calls[1][0].searchParams.get('qrcode')).toBe('qr-key');
    expect(fetchImpl.mock.calls[1][1]).toMatchObject({ method: 'GET', redirect: 'error' });
  });
  it.each(['http://ilinkai.weixin.qq.com', 'https://ilinkai.weixin.qq.com.evil.test', 'https://evil.test', 'https://user:secret@ilinkai.weixin.qq.com', 'https://ilinkai.weixin.qq.com:8443', 'https://ilinkai.weixin.qq.com/path'])('rejects credential destination %s', value => {
    expect(trustedIlinkBaseUrl(value)).toBeNull();
  });
  it('rejects a malicious provider redirect without requesting it', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ status: 'scaned_but_redirect', redirect_host: 'evil.test' })));
    expect(await createIlinkLoginProvider({ fetchImpl }).poll({ qrcode: 'qr' })).toEqual(ok({ status: 'failed' }));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it('does not expose provider bodies or exception messages containing secrets', async () => {
    const fetchImpl = vi.fn(async () => new Response(session.botToken, { status: 500 }));
    const result = await createIlinkLoginProvider({ fetchImpl }).create();
    expect(result.ok).toBe(false); expect(JSON.stringify(result)).not.toContain(session.botToken);
  });
});

describe('teacher-owned QR connection lifecycle', () => {
  it('requires cookie authentication for message history and ignores caller-supplied teacher identifiers', async () => {
    const f = fixture(); const listMessages = vi.fn(async () => []); const app = express();
    app.use(createWechatConnectionRouter({ validateToken: async () => ok({ teacherId: 'teacher-a' }) }, f.service, listMessages));
    expect((await request(app).get('/auth/wechat/messages').set('x-teacher-id', 'teacher-b')).status).toBe(401);
    expect(listMessages).not.toHaveBeenCalled();
    const response = await request(app).get('/auth/wechat/messages?teacherId=teacher-b').set('Cookie', 'sessionToken=valid');
    expect(response.status).toBe(200); expect(response.headers['cache-control']).toBe('no-store');
    expect(listMessages).toHaveBeenCalledWith('teacher-a'); expect(response.body).toEqual({ ok: true, data: { items: [] } });
  });
  it('requires a valid session cookie even when dev teacher headers are supplied', async () => {
    const f = fixture(); const app = express(); app.use(express.json());
    app.use(createWechatConnectionRouter({ validateToken: async token => token === 'valid' ? ok({ teacherId: 'teacher-a' }) : { ok: false, error: { code: 'PERMISSION_DENIED', message: 'invalid' } } }, f.service));
    expect((await request(app).post('/auth/wechat/qrcode').set('x-teacher-id', 'teacher-a')).status).toBe(401);
    expect(f.provider.create).not.toHaveBeenCalled();
    const response = await request(app).post('/auth/wechat/qrcode').set('Cookie', 'sessionToken=valid');
    expect(response.status).toBe(200); expect(response.headers['cache-control']).toBe('no-store');
    expect(JSON.stringify(response.body)).not.toContain('provider-secret');
  });
  it('rejects other teachers, requires provider confirmation, and reports connecting until transport is ready', async () => {
    const f = fixture(); const state = await f.begin();
    expect((await f.service.poll('teacher-b', state)).ok).toBe(false);
    expect(f.provider.poll).not.toHaveBeenCalled();
    expect(await f.service.poll('teacher-a', state)).toEqual(ok({ status: 'connecting', bound: true }));
    expect(f.repository.save).toHaveBeenCalledWith('teacher-a', session);
    expect(JSON.stringify(await f.service.read('teacher-a'))).not.toContain(session.botToken);
  });
  it('cancels an outstanding provider poll without saving its eventual confirmation', async () => {
    const f = fixture(); const pending = deferred<ReturnType<typeof ok<IlinkLoginPoll>>>();
    f.provider.poll.mockImplementationOnce(() => pending.promise);
    const state = await f.begin(); const polling = f.service.poll('teacher-a', state);
    expect(await f.service.cancel('teacher-a', state)).toEqual(ok({ cancelled: true, bound: false }));
    pending.resolve(ok({ status: 'confirmed', session }));
    expect(await polling).toEqual(ok({ status: 'expired', bound: false }));
    expect(f.repository.save).not.toHaveBeenCalled(); expect(f.activate).not.toHaveBeenCalled();
  });
  it('serializes cancel after a committed provider result and reports the binding that already won', async () => {
    const f = fixture(); const saving = deferred<void>(); const entered = deferred<void>();
    const original = f.repository.save;
    f.repository.save = async (...args) => { entered.resolve(); await saving.promise; return original(...args); };
    const state = await f.begin(); const polling = f.service.poll('teacher-a', state); await entered.promise;
    const cancellation = f.service.cancel('teacher-a', state); saving.resolve(); await polling;
    expect(await cancellation).toEqual(ok({ cancelled: false, bound: true }));
  });
  it.each(['pending', 'scanned', 'verification_required', 'expired', 'failed'] as const)('retains existing binding during reconnect status %s and after cancellation', async status => {
    const f = fixture();
    await f.service.poll('teacher-a', await f.begin());
    const reconnect = await f.begin(); f.provider.poll.mockResolvedValueOnce(ok({ status }));
    expect(await f.service.poll('teacher-a', reconnect)).toEqual(ok({ status, bound: true }));
    expect(await f.service.cancel('teacher-a', reconnect)).toEqual(ok({ cancelled: true, bound: true }));
    expect(await f.service.poll('teacher-a', reconnect)).toEqual(ok({ status: 'expired', bound: true }));
    expect(await f.service.read('teacher-a')).toEqual(ok({ status: 'connecting', bound: true }));
    expect(f.repository.remove).not.toHaveBeenCalled();
  });
  it('retains existing binding when a reconnect QR reaches its local expiry', async () => {
    const f = fixture(); await f.service.poll('teacher-a', await f.begin());
    const reconnect = await f.begin(); f.advance();
    expect(await f.service.poll('teacher-a', reconnect)).toEqual(ok({ status: 'expired', bound: true }));
  });
  it('does not claim cancellation after credentials persisted but activation failed', async () => {
    const f = fixture(); f.activate.mockRejectedValueOnce(new Error('synthetic startup failure'));
    const state = await f.begin(); await f.service.poll('teacher-a', state);
    expect(await f.service.poll('teacher-a', state)).toEqual(ok({ status: 'failed', bound: true }));
    expect(await f.service.cancel('teacher-a', state)).toEqual(ok({ cancelled: false, bound: true }));
    expect(f.repository.remove).not.toHaveBeenCalled();
  });
  it('serializes refresh and unbind behind an in-flight save; unbind leaves no live session', async () => {
    const f = fixture(); const saving = deferred<void>(); const entered = deferred<void>();
    const original = f.repository.save;
    f.repository.save = async (...args) => { entered.resolve(); await saving.promise; return original(...args); };
    const state = await f.begin(); const polling = f.service.poll('teacher-a', state); await entered.promise;
    const refresh = f.service.begin('teacher-a'); const unbind = f.service.unbind('teacher-a');
    saving.resolve(); await polling; await refresh; expect((await unbind).ok).toBe(true);
    expect(await f.service.read('teacher-a')).toEqual(ok({ status: 'disconnected', bound: false }));
    expect(f.deactivate).toHaveBeenCalledWith('teacher-a');
    expect(await f.service.poll('teacher-a', state)).toEqual(ok({ status: 'expired', bound: false }));
  });
  it('expires QR attempts and rejects invalid verification input before provider requests', async () => {
    const f = fixture(); const state = await f.begin();
    expect((await f.service.poll('teacher-a', state, 'abc')).ok).toBe(false);
    f.advance(); expect(await f.service.poll('teacher-a', state)).toEqual(ok({ status: 'expired', bound: false }));
    expect(f.repository.save).not.toHaveBeenCalled();
  });
});
