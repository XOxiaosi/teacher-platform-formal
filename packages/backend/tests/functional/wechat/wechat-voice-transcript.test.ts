import { describe, expect, it, vi } from 'vitest';
import { ok } from '@teacher-platform/contracts';
import { parseIlinkInboundMessage } from '../../../src/features/wechat/ilink-long-poll-driver.js';
import { channelMessageRowToInbound, createWechatAgentLoop } from '../../../src/features/wechat/agent-loop.js';

const voice = (text: unknown) => ({ type: 3, voice_item: { text,
  media: { encrypt_query_param: 'private-download-reference', aes_key: 'private-audio-key' } } });
const parse = (items: unknown[], extra = {}) => parseIlinkInboundMessage({
  message_id: 987654, from_user_id: 'voice-user', to_user_id: 'voice-bot',
  context_token: 'private-reply-token', item_list: items, ...extra,
});

describe('微信已有转写的语音直接进入对话', () => {
  it('语音附带文字时保留微信消息号与回复上下文，不把音频引用交给模型或下载器', () => {
    const message = parse([voice('查询今天的排期')]);
    expect(message).toMatchObject({ messageType: 'text', text: '查询今天的排期', externalMessageId: '987654',
      fromExternalUserId: 'voice-user', toExternalUserId: 'voice-bot', replyContext: { contextToken: 'private-reply-token' } });
    expect(message).not.toHaveProperty('media');
    expect(JSON.stringify(message)).not.toContain('private-download-reference');
    expect(JSON.stringify(message)).not.toContain('private-audio-key');
  });

  it('完整保留多段语音和用户文字，不能只读取第一段', () => {
    expect(parse([voice('第一段需求'), { type: 1, text_item: { text: '补充说明' } }, voice('第二段需求')]))
      .toMatchObject({ messageType: 'text', text: '第一段需求\n补充说明\n第二段需求' });
  });

  it.each([undefined, null, '', '  ', 7])('语音转写缺失或不可用(%s)时不捏造文字或执行部分内容', text => {
    const message = parse([voice('第一段'), voice(text)]);
    expect(message).toMatchObject({ messageType: 'media', media: [{ kind: 'audio' }, { kind: 'audio' }] });
    expect(message?.text).toContain('尚未识别');
  });

  it.each([2, 4, 5, 99])('混入图片/文件/视频/未知项目(%s)时保留材料边界', type => {
    expect(parse([voice('确认 action-id-1'), { type, image_item: {}, file_item: {}, video_item: {} }]))
      .toMatchObject({ messageType: 'media' });
  });

  it('引用消息继续保留材料边界，不提升引用内容为用户指令', () => {
    expect(parse([{ ...voice('确认 action-id-1'), ref_msg: { title: '引用材料' } }]))
      .toMatchObject({ messageType: 'media' });
  });

  it('持久恢复后的语音文字沿原执行和待确认路径，不经过材料上传或直接确认', async () => {
    const initial = parse([voice('新增学生林安，高三，每周日下午四点到六点')]);
    expect(initial?.messageType).toBe('text');
    const restored = channelMessageRowToInbound({ channel: 'wechat', externalMessageId: initial!.externalMessageId,
      fromExternalUserId: initial!.fromExternalUserId, toExternalUserId: initial!.toExternalUserId ?? null,
      contentType: initial!.messageType, contentText: initial!.text });
    const execute = vi.fn(async () => ok({ reply: '已准备好，请核对后确认。' }));
    const recordMaterial = vi.fn(); const receive = vi.fn(); const confirm = vi.fn();
    const listPending = vi.fn().mockResolvedValueOnce(ok([])).mockResolvedValueOnce(ok([
      { pendingActionId: 'action-id-1', summary: '学生建档及周课安排' },
    ]));
    const loop = createWechatAgentLoop({ agentConverse: { execute, recordMaterial },
      conversationResolver: { resolveForMessage: async () => ok('voice-conversation') },
      mediaReceiver: { receive }, confirmationCommands: { listPending, confirm, readResult: vi.fn() } });
    const result = await loop.execute({ teacherId: 'teacher-voice', botId: 'voice-bot', message: restored });
    expect(result).toMatchObject({ ok: true, value: { reply: expect.stringContaining('确认 action-id-1') } });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith({ teacherId: 'teacher-voice', conversationId: 'voice-conversation',
      message: '新增学生林安，高三，每周日下午四点到六点', clientRequestId: 'wechat:voice-bot:987654' });
    expect(receive).not.toHaveBeenCalled(); expect(recordMaterial).not.toHaveBeenCalled(); expect(confirm).not.toHaveBeenCalled();
  });

  it('语音仍拒绝群聊与机器人自发消息', async () => {
    expect(parse([voice('查询今天的排期')], { from_user_id: 'self@im.bot' })).toBeNull();
    const execute = vi.fn(); const receive = vi.fn();
    const loop = createWechatAgentLoop({ agentConverse: { execute }, mediaReceiver: { receive },
      conversationResolver: { resolveForMessage: vi.fn() } });
    const result = await loop.execute({ teacherId: 'teacher-voice', botId: 'voice-bot',
      message: parse([voice('查询今天的排期')], { group_id: 'group-voice' })! });
    expect(result).toMatchObject({ ok: true, value: { reply: expect.stringContaining('微信群消息不支持') } });
    expect(execute).not.toHaveBeenCalled(); expect(receive).not.toHaveBeenCalled();
  });
});
