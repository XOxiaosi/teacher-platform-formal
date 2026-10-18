import { createHash } from 'node:crypto';
import { ok, err, internalError, type CommonError, type Result } from '@teacher-platform/contracts';
import type { TrustedClock } from '../../shared/trusted-clock/index.js';
import type { createWechatMediaReceiver } from './ilink-media.js';
interface ConversationCreator {
  createConversation(input: { teacherId: string }): Promise<Result<{ id: string }, CommonError>>;
  getOrCreateCurrentConversation?(input: { teacherId: string }): Promise<Result<{ id: string }, CommonError>>;
}

interface AgentConversePort {
  recordMaterial?(input: { teacherId: string; conversationId: string; clientRequestId: string; message: string; reply: string; assetIds: string[] }): Promise<Result<{ reply: string }, CommonError>>;
  execute(input: {
    teacherId: string;
    conversationId: string;
    message: string;
    clientRequestId?: string;
  }): Promise<Result<{ reply: string | null }, CommonError>>;
}

import type {
  ChannelConversationService,
  NormalizedInboundMessage,
  WechatAgentLoop,
  WechatConversationResolver,
  WechatConfirmationCommandPort,
} from './types.js';

/**
 * S3 Agent 闭环（P8 t16 S3 + t23 S5，设计 p7-wechat-ilink-design.md §5/§10）。
 *
 * - 会话解析（S5 多会话）：按外部会话（私聊=发送方 wxid；群聊=群 ID）经 ChannelConversation 映射
 *   解析平台 Conversation——查映射复用；无则创建平台 Conversation + 记录映射；touch lastMessageAtTs；
 * - 幂等：保留合法的历史 wechat: 键；供应商特殊字符/长编号使用 wechat-v2: 结构化摘要，
 *   agent-converse 内建 AgentExecution claim（unique(teacherId, clientRequestId)）——同消息重放返回既有结果
 *   （replayed=true），不重复执行工具/不追加 turn；
 * - runInTeacherContext：worker 在 HTTP 请求外运行，装配线注入教师库上下文（runWithRequestDb + pool.acquire）；
 *   缺省透传（单库测试形态）。
 */

export function deriveClientRequestId(externalMessageId: string, botId?: string | null): string {
  const legacy = botId ? `wechat:${botId}:${externalMessageId}` : `wechat:${externalMessageId}`;
  // Match the teaching-task request boundary without weakening its validation.
  // Keep accepted historical keys so recovery still finds the same execution.
  if (/^[A-Za-z0-9._:-]{8,128}$/.test(legacy)) return legacy;
  const digest = createHash('sha256').update(JSON.stringify([botId ?? '', externalMessageId])).digest('hex');
  // A distinct prefix cannot overlap any previously emitted wechat: key.
  return `wechat-v2:${digest}`;
}

export function createWechatConversationResolver(options: {
  conversationService: ConversationCreator;
  channelConversations: ChannelConversationService;
  clock: TrustedClock;
  runtimeOwner?: 'legacy' | 'dsh-v1';
}): WechatConversationResolver {
  const { conversationService, channelConversations, clock } = options;
  const runtimeOwner = options.runtimeOwner ?? 'legacy';

  async function resolveForMessage(input: {
    teacherId: string;
    externalConversationId: string;
  }) {
    // Formal web and WeChat use one durable current conversation. Historical
    // channel mappings remain intact for audit and are never silently migrated.
    if (runtimeOwner === 'dsh-v1' && conversationService.getOrCreateCurrentConversation) {
      const current = await conversationService.getOrCreateCurrentConversation({ teacherId: input.teacherId });
      return current.ok ? ok(current.value.id) : current;
    }
    // 1. 查映射：外部会话 → 平台 Conversation（复用；多发送方各自独立会话）
    const found = await channelConversations.findMapping({
      channel: 'wechat',
      teacherId: input.teacherId,
      externalConversationId: input.externalConversationId,
    });
    if (!found.ok) return found;
    if (found.value) {
      if (runtimeOwner === 'dsh-v1' && found.value.runtimeOwner !== runtimeOwner) {
        const created = await conversationService.createConversation({ teacherId: input.teacherId });
        if (!created.ok) return created;
        const now = await clock.now();
        if (!now.ok) return err(now.error);
        if (!(now.value instanceof Date) || Number.isNaN(now.value.getTime())) {
          return err(internalError('TrustedClock 返回无效时间'));
        }
        const replaced = await channelConversations.replaceMappingRuntime({
          id: found.value.id,
          channel: 'wechat',
          teacherId: input.teacherId,
          externalConversationId: input.externalConversationId,
          expectedConversationId: found.value.conversationId,
          expectedRuntimeOwner: found.value.runtimeOwner,
          conversationId: created.value.id,
          runtimeOwner: 'dsh-v1',
          lastMessageAt: now.value,
        });
        return replaced.ok ? ok(replaced.value.conversationId) : replaced;
      }
      // 2a. 命中：touch lastMessageAtTs（TrustedClock）
      const now = await clock.now();
      if (now.ok && now.value instanceof Date && !Number.isNaN(now.value.getTime())) {
        await channelConversations.touchLastMessage({ id: found.value.id, lastMessageAt: now.value });
      }
      return ok(found.value.conversationId);
    }
    // 2b. 未命中：创建平台 Conversation（教师库）→ 记录映射（共享库）
    const created = await conversationService.createConversation({
      teacherId: input.teacherId,
    });
    if (!created.ok) return created;
    const now = await clock.now();
    if (!now.ok) return err(now.error);
    if (!(now.value instanceof Date) || Number.isNaN(now.value.getTime())) {
      return err(internalError('TrustedClock 返回无效时间'));
    }
    const recorded = await channelConversations.recordMapping({
      channel: 'wechat',
      teacherId: input.teacherId,
      externalConversationId: input.externalConversationId,
      conversationId: created.value.id,
      runtimeOwner,
      lastMessageAt: now.value,
    });
    if (!recorded.ok) return recorded;
    // Concurrent first messages may both create a conversation, while the
    // shared mapping unique key selects only one. Always follow the persisted
    // mapping returned by recordMapping so this message cannot fork history.
    return ok(recorded.value.conversationId);
  }

  return { resolveForMessage };
}

export interface CreateWechatAgentLoopOptions {
  agentConverse: AgentConversePort;
  conversationResolver: WechatConversationResolver;
  confirmationCommands?: WechatConfirmationCommandPort;
  mediaReceiver?: ReturnType<typeof createWechatMediaReceiver>;
  /** worker 在 HTTP 请求外运行：装配线注入教师库上下文（缺省透传）。 */
  runInTeacherContext?: <T>(teacherId: string, fn: () => Promise<T>) => Promise<T>;
}

export function createWechatAgentLoop(options: CreateWechatAgentLoopOptions): WechatAgentLoop {
  const runInTeacherContext = options.runInTeacherContext
    ?? (async <T>(_teacherId: string, fn: () => Promise<T>): Promise<T> => fn());
  const displayCards = (items: Array<{ pendingActionId: string; summary: string }>, total = items.length) => items.map(item =>
    `${item.summary}\n\n${total === 1 ? '核对后回复“确认”即可。' : '有多项待确认，请使用下方指令选择这一项。'}\n操作附注：确认 ${item.pendingActionId}\n回看结果：查看 ${item.pendingActionId}`).join('\n\n');

  return {
    async execute(input) {
      const { teacherId, message, botId } = input;
      return runInTeacherContext(teacherId, async () => {
        if (message.conversationType !== 'private') return ok({ reply: '微信群消息不支持教学操作，请在与教师助手的私聊中继续。' });
        // S5 多会话：外部会话标识 = 私聊发送方 wxid（群聊=群 ID，S6）
        const conversation = await options.conversationResolver.resolveForMessage({
          teacherId,
          externalConversationId: message.fromExternalUserId,
        });
        if (!conversation.ok) return conversation;
        if (message.messageType === 'media') {
          if (!options.mediaReceiver || !options.agentConverse.recordMaterial) return ok({ reply: '微信材料接收暂不可用，图片和语音尚未识别或保存。请保留原件，并在网页提交或补充文字继续。' });
          const received = await options.mediaReceiver.receive(teacherId, message);
          if (!received.ok) return received;
          return options.agentConverse.recordMaterial({ teacherId, conversationId: conversation.value,
            clientRequestId: deriveClientRequestId(message.externalMessageId, botId), ...received.value });
        }
        const command = message.messageType === 'text' ? message.text.trim().match(/^(待确认|确认|查看)(?:\s+([A-Za-z0-9_-]{8,128}))?$/u) : null;
        if (command) {
          if (command[1] === '待确认') {
            if (command[2]) return ok({ reply: '“待确认”不需要操作号。' });
            if (!options.confirmationCommands) return ok({ reply: '微信确认服务当前不可用，请在网页端查看待确认卡片。' });
            const items = await options.confirmationCommands.listPending({ teacherId, conversationId: conversation.value });
            if (!items.ok) return ok({ reply: '暂时无法读取待确认事项，请稍后重试。' });
            const reply = items.value.length ? displayCards(items.value) : '当前私聊没有有效的待确认操作。';
            return ok({ reply });
          }
          if (!options.confirmationCommands) return ok({ reply: '微信确认服务当前不可用，操作未执行。请在网页端核对待确认卡片。' });
          let pendingActionId = command[2];
          if (!pendingActionId) {
            if (command[1] === '查看') return ok({ reply: '请使用卡片附注中的“查看 操作编号”回看保存结果。' });
            const selected = await options.confirmationCommands.resolvePresentedSelection?.({ teacherId, conversationId: conversation.value,
              externalConversationId: message.fromExternalUserId, externalMessageId: message.externalMessageId,
              ...(message.channelIdentityId ? { channelIdentityId: message.channelIdentityId } : {}) });
            if (selected && !selected.ok) return ok({ reply: selected.error.message });
            if (!selected?.ok || !selected.value) return ok({ reply: '当前没有可直接确认的已展示事项。请回复“待确认”查看完整内容后再确认；本次未保存。' });
            pendingActionId = selected.value.pendingActionId;
          }
          const result = command[1] === '查看'
            ? await options.confirmationCommands.readResult({ teacherId, conversationId: conversation.value, pendingActionId })
            : await options.confirmationCommands.confirm({ teacherId, conversationId: conversation.value, pendingActionId });
          if (!result.ok) return ok({ reply: `未能完成该请求：${result.error.message}。教学资料未因这条命令重复写入。` });
          return ok({ reply: `${command[1] === '查看' ? '操作结果' : '已确认并完成'}：${result.value.summary}` });
        }
        if (options.confirmationCommands && message.messageType === 'text' && /^(待确认|确认|查看)(?:\s|$)/u.test(message.text.trim())) {
          return ok({ reply: '命令格式无效。请使用“确认 操作编号”或“查看 操作编号”；没有匹配操作号时不会执行写入。' });
        }
        const beforePending = options.confirmationCommands
          ? await options.confirmationCommands.listPending({ teacherId, conversationId: conversation.value }) : null;
        if (beforePending && !beforePending.ok) return beforePending;
        const clientRequestId = deriveClientRequestId(message.externalMessageId, botId);
        const agentResult = await options.agentConverse.execute({
          teacherId,
          conversationId: conversation.value,
          message: message.text,
          clientRequestId,
        });
        if (!agentResult.ok) return agentResult;
        let reply = agentResult.value.reply;
        if (options.confirmationCommands && beforePending?.ok) {
          const afterPending = await options.confirmationCommands.listPending({ teacherId, conversationId: conversation.value });
          if (!afterPending.ok) return afterPending;
          const previous = new Set(beforePending.value.map(item => item.pendingActionId));
          const cards = afterPending.value.filter(item => !previous.has(item.pendingActionId));
          if (cards.length) {
            const instructions = displayCards(cards, afterPending.value.length);
            reply = [reply, instructions].filter(Boolean).join('\n\n');
          }
        }
        return ok({ reply });
      });
    },
  };
}

/** 供恢复扫描/测试使用的消息重建（行 → 标准化入站消息）。 */
export function channelMessageRowToInbound(row: {
  channel: string;
  externalMessageId: string;
  fromExternalUserId: string;
  toExternalUserId: string | null;
  contentText: string;
  contentType?: string;
  channelIdentityId?: string | null;
}): NormalizedInboundMessage {
  return {
    channel: 'wechat',
    externalMessageId: row.externalMessageId,
    fromExternalUserId: row.fromExternalUserId,
    ...(row.channelIdentityId ? { channelIdentityId: row.channelIdentityId } : {}),
    ...(row.toExternalUserId ? { toExternalUserId: row.toExternalUserId } : {}),
    conversationType: 'private',
    messageType: row.contentType === 'media' ? 'media' : 'text',
    text: row.contentText,
  };
}
