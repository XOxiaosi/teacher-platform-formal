import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WechatMessageActivity } from './WechatMessageActivity';

const api = vi.hoisted(() => ({ messages: vi.fn() }));
vi.mock('../api/wechat', () => ({ getWechatMessages: api.messages }));

beforeEach(() => {
  api.messages.mockResolvedValue({ items: [{ id: 'failed-message', receivedAt: '2026-10-02T02:00:00Z',
    text: '一条处理失败的合成消息', contentType: 'text', processing: 'failed', delivery: 'not_confirmed' }] });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('WechatMessageActivity', () => {
  it('clearly shows a failed teaching request separately from its unconfirmed reply delivery', async () => {
    render(<WechatMessageActivity />);
    expect(await screen.findByText('教学请求处理失败 · 回复尚未确认发送')).toBeInTheDocument();
    expect(screen.getByText('一条处理失败的合成消息')).toBeInTheDocument();
  });
});
