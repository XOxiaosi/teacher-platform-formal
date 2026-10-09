import { describe, expect, it } from 'vitest';
import { deriveClientRequestId } from '../../../src/features/wechat/agent-loop.js';

describe('clientRequestId 派生（幂等键）', () => {
  it('有 botId → wechat:<botId>:<externalMessageId>；无 botId → wechat:<externalMessageId>', () => {
    expect(deriveClientRequestId('msg-1', 'bot-1')).toBe('wechat:bot-1:msg-1');
    expect(deriveClientRequestId('msg-1', null)).toBe('wechat:msg-1');
    expect(deriveClientRequestId('msg-1', undefined)).toBe('wechat:msg-1');
  });

  it('同一 externalMessageId 派生稳定（agent-converse claim 幂等前提）', () => {
    expect(deriveClientRequestId('msg-x', 'bot-9')).toBe(deriveClientRequestId('msg-x', 'bot-9'));
  });

  it.each([
    ['m'.repeat(113), 'sample@im.bot'],
    ['m'.repeat(200), 'bot-1'],
    ['消息/编号', 'bot-1'],
  ])('将供应商标识转换为任务服务接受的稳定键：%s', (messageId, botId) => {
    const key = deriveClientRequestId(messageId, botId);
    expect(key).toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
    expect(key).toMatch(/^wechat-v2:[a-f0-9]{64}$/);
    expect(deriveClientRequestId(messageId, botId)).toBe(key);
    expect(deriveClientRequestId(`${messageId}x`, botId)).not.toBe(key);
    expect(deriveClientRequestId(messageId, `${botId}x`)).not.toBe(key);
    expect(deriveClientRequestId(key.slice('wechat-v2:'.length), 'v2')).not.toBe(key);
  });

  it('摘要使用完整结构化标识，避免分隔符和截断碰撞', () => {
    expect(deriveClientRequestId('c', 'a@:b')).not.toBe(deriveClientRequestId('b:c', 'a@'));
    expect(deriveClientRequestId('m'.repeat(200) + '1', 'bot')).not.toBe(deriveClientRequestId('m'.repeat(200) + '2', 'bot'));
    const boundary = 'm'.repeat(121);
    expect(deriveClientRequestId(boundary)).toBe(`wechat:${boundary}`);
    expect(deriveClientRequestId(boundary + 'm')).toMatch(/^wechat-v2:/);
  });
});

