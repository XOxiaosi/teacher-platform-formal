import { afterEach, describe, expect, it, vi } from 'vitest';
import { onSessionExpired, publicRequest } from './client';

afterEach(() => vi.restoreAllMocks());

describe('limited public receipt transport', () => {
  it('invalid receipt omits cookies and never expires another logged-in account', async () => {
    const expire = vi.fn();
    const remove = onSessionExpired(expire);
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ status: 401, ok: false,
      json: async () => ({ ok: false, error: { code: 'PERMISSION_DENIED', message: '回执凭据无效或已过期' } }) } as Response);
    try {
      await expect(publicRequest('/privacy/deactivate/result', { method: 'POST', body: { credential: 'synthetic-only' } }))
        .rejects.toMatchObject({ status: 401 });
      expect(fetch).toHaveBeenCalledWith('/api/v1/privacy/deactivate/result', expect.objectContaining({
        credentials: 'omit', body: JSON.stringify({ credential: 'synthetic-only' }),
      }));
      expect(expire).not.toHaveBeenCalled();
    } finally { remove(); }
  });
});
