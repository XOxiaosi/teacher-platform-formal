import { createCipheriv } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { ok } from '@teacher-platform/contracts';
import { createWechatMediaReceiver, trustedIlinkMediaUrl } from '../../../src/features/wechat/ilink-media.js';
import { parseIlinkInboundMessage } from '../../../src/features/wechat/ilink-long-poll-driver.js';
import { createWechatAgentLoop } from '../../../src/features/wechat/agent-loop.js';
import type { WechatMediaItem } from '../../../src/features/wechat/types.js';

const image = (source: WechatMediaItem['source']): WechatMediaItem => ({ kind: 'image', source });
const message = (media: WechatMediaItem[]) => ({ channel: 'wechat' as const, externalMessageId: 'media-1', fromExternalUserId: 'wx-a',
  messageType: 'media' as const, conversationType: 'private' as const, text: '微信材料（尚未识别）\n请保存家长反馈截图', media });
const mediaService = () => {
  const contents: Buffer[] = [];
  return { contents, uploadStream: vi.fn(async (input: { content: AsyncIterable<Uint8Array> }) => {
    const chunks: Buffer[] = []; for await (const chunk of input.content) chunks.push(Buffer.from(chunk));
    contents.push(Buffer.concat(chunks)); return ok({ id: 'asset-1' } as never);
  }) };
};

describe('微信材料安全接收与真实状态', () => {
  it.each(['http://novac2c.cdn.weixin.qq.com/x', 'https://evil.test/x', 'https://novac2c.cdn.weixin.qq.com.evil.test/x',
    'https://user:secret@novac2c.cdn.weixin.qq.com/x', 'https://novac2c.cdn.weixin.qq.com:444/x'])('拒绝非官方或带认证下载地址 %s', async fullUrl => {
    expect(trustedIlinkMediaUrl({ fullUrl })).toBeNull();
    const fetchImpl = vi.fn(); const media = mediaService();
    const result = await createWechatMediaReceiver({ media, fetchImpl }).receive('teacher-a', message([image({ fullUrl })]));
    expect(result).toMatchObject({ ok: true, value: { assetIds: [], reply: expect.stringContaining('原件未保存') } });
    expect(fetchImpl).not.toHaveBeenCalled(); expect(media.uploadStream).not.toHaveBeenCalled();
  });
  it.each(['raw', 'hex'] as const)('解密官方 %s key 原件并通过既有教师媒体服务保存，不请求识别', async encoding => {
    const key = Buffer.alloc(16, 9); const content = Buffer.from('synthetic-image');
    const encrypt = createCipheriv('aes-128-ecb', key, null); const encrypted = Buffer.concat([encrypt.update(content), encrypt.final()]);
    const fetchImpl = vi.fn(async () => new Response(encrypted)); const media = mediaService();
    const aesKey = encoding === 'raw' ? key.toString('base64') : Buffer.from(key.toString('hex')).toString('base64');
    const result = await createWechatMediaReceiver({ media, fetchImpl }).receive('teacher-a', message([image({ encryptedQuery: 'opaque-secret', aesKey })]));
    expect(result).toMatchObject({ ok: true, value: { assetIds: ['asset-1'], reply: expect.stringContaining('尚未进行图片识别或语音转写') } });
    expect(media.uploadStream).toHaveBeenCalledWith(expect.objectContaining({ teacherId: 'teacher-a', mediaType: 'image', clientRequestId: expect.stringMatching(/^[a-f\d]{64}$/u) }));
    expect(media.contents).toEqual([content]);
    expect(fetchImpl.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error' });
    expect(JSON.stringify(result)).not.toContain('opaque-secret'); expect(JSON.stringify(result)).not.toContain(aesKey);
  });
  it('下载失败保持随附文字和明确未保存状态，不泄漏服务错误', async () => {
    const result = await createWechatMediaReceiver({ media: mediaService(), fetchImpl: vi.fn(async () => { throw new Error('secret-token'); }) })
      .receive('teacher-a', message([image({ encryptedQuery: 'secret-param' })]));
    expect(result).toMatchObject({ ok: true, value: { assetIds: [], message: expect.stringContaining('家长反馈截图'), reply: expect.stringContaining('原件未保存') } });
    expect(JSON.stringify(result)).not.toContain('secret-');
  });
  it('逐块解密后保留原件并进入同一教师收件箱，损坏的尾块不报告保存成功', async () => {
    const key = Buffer.alloc(16, 9); const content = Buffer.from('synthetic-image'.repeat(10));
    const encrypt = createCipheriv('aes-128-ecb', key, null); const encrypted = Buffer.concat([encrypt.update(content), encrypt.final()]);
    const createMaterial = vi.fn(async () => ok({} as never));
    const stream = (bytes: Buffer) => new ReadableStream({ start(controller) {
      for (let offset = 0; offset < bytes.length; offset += 7) controller.enqueue(bytes.subarray(offset, offset + 7)); controller.close();
    } });
    const media = mediaService(); const source = { encryptedQuery: 'synthetic', aesKey: key.toString('base64') };
    const received = await createWechatMediaReceiver({ media, capture: { createMaterial }, fetchImpl: async () => new Response(stream(encrypted)) })
      .receive('teacher-a', message([image(source)]));
    expect(received).toMatchObject({ ok: true, value: { assetIds: ['asset-1'], reply: expect.stringContaining('已放入待核对收件箱') } });
    expect(media.contents).toEqual([content]);
    expect(createMaterial).toHaveBeenCalledWith(expect.objectContaining({ teacherId: 'teacher-a', assetIds: ['asset-1'], sourceChannel: 'wechat' }));
    const damaged = mediaService();
    const failed = await createWechatMediaReceiver({ media: damaged, fetchImpl: async () => new Response(stream(encrypted.subarray(0, -1))) })
      .receive('teacher-a', message([image(source)]));
    expect(failed).toMatchObject({ ok: true, value: { assetIds: [], reply: expect.stringContaining('原件未保存') } });
    expect(damaged.contents).toEqual([]);
  });
  it('无转写语音和视频也产生明确材料输入；群聊保持拒绝边界', () => {
    const parsed = parseIlinkInboundMessage({ from_user_id: 'wx-a', message_id: 123, group_id: 'group-1',
      item_list: [{ type: 3, voice_item: {} }, { type: 5, video_item: {} }] });
    expect(parsed).toMatchObject({ externalMessageId: '123', conversationType: 'group', messageType: 'media', media: [{ kind: 'audio' }, { kind: 'video' }] });
  });
  it('材料只保存待补充任务，随附“确认”不执行命令也不唤醒模型', async () => {
    const execute = vi.fn(); const recordMaterial = vi.fn(async input => ok({ reply: input.reply })); const confirm = vi.fn();
    const loop = createWechatAgentLoop({ agentConverse: { execute, recordMaterial },
      conversationResolver: { resolveForMessage: async () => ok('shared-conversation') },
      confirmationCommands: { confirm, listPending: vi.fn(), readResult: vi.fn() },
      mediaReceiver: { receive: async () => ok({ assetIds: ['asset-1'], message: '确认 pending-action-1', reply: '原件已保存，尚未识别。' }) } });
    expect(await loop.execute({ teacherId: 'teacher-a', botId: 'bot-1', message: message([image({})]) })).toEqual(ok({ reply: '原件已保存，尚未识别。' }));
    expect(recordMaterial).toHaveBeenCalledWith({ teacherId: 'teacher-a', conversationId: 'shared-conversation', clientRequestId: 'wechat:bot-1:media-1',
      assetIds: ['asset-1'], message: '确认 pending-action-1', reply: '原件已保存，尚未识别。' });
    expect(execute).not.toHaveBeenCalled(); expect(confirm).not.toHaveBeenCalled();
  });
});
