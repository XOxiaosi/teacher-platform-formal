import type { PrismaClient } from '@prisma/client';
import { err, internalError, ok } from '@teacher-platform/contracts';
import { decryptFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';

/** Resolve only a complete card actually delivered to the current binding.
 * Shared channel receipts and teacher-owned pending actions live in different
 * databases in routed deployments; never infer presentation from a draft. */
export function createWechatConfirmationPresentation(options: {
  prisma: PrismaClient; getClient: () => Promise<PrismaClient>; cipher?: FieldCipher;
}) {
  return async (input: { teacherId: string; conversationId: string; externalConversationId: string; channelIdentityId?: string; externalMessageId?: string }) => {
    try {
      if (!input.channelIdentityId || !input.externalMessageId || !options.cipher) return ok([] as string[]);
      const binding = await options.prisma.channelIdentity.findFirst({ where: { id: input.channelIdentityId,
        teacherId: input.teacherId, platform: 'wechat', externalUserId: input.externalConversationId }, select: { id: true } });
      if (!binding) return ok([] as string[]);
      const db = await options.getClient();
      // DSH shares the current teacher conversation across web and WeChat and
      // intentionally does not create a legacy ChannelConversation mapping.
      const conversation = await db.conversation.findFirst({ where: { teacherId: input.teacherId,
        id: input.conversationId, status: 'active' }, select: { id: true } });
      const confirmation = await options.prisma.channelMessage.findFirst({ where: {
        teacherId: input.teacherId, channel: 'wechat', direction: 'inbound', externalMessageId: input.externalMessageId,
        fromExternalUserId: input.externalConversationId, channelIdentityId: input.channelIdentityId,
      }, select: { id: true, createdAtTs: true } });
      if (!conversation || !confirmation) return ok([] as string[]);
      const recent = await options.prisma.channelMessage.findMany({ where: { teacherId: input.teacherId, channel: 'wechat',
        direction: 'inbound', fromExternalUserId: input.externalConversationId, channelIdentityId: input.channelIdentityId,
        createdAtTs: { lt: confirmation.createdAtTs } },
        orderBy: [{ createdAtTs: 'desc' }, { id: 'desc' }], take: 30, select: { externalMessageId: true } });
      for (const received of recent) {
        const prefix = `out:${received.externalMessageId}:`;
        const replies = (await options.prisma.channelMessage.findMany({ where: { teacherId: input.teacherId, channel: 'wechat',
          direction: 'outbound', toExternalUserId: input.externalConversationId, externalMessageId: { startsWith: prefix } },
          select: { externalMessageId: true, contentText: true, status: true, processedAtTs: true }, take: 101 }))
          .filter(row => /^\d+$/u.test(row.externalMessageId.slice(prefix.length)))
          .sort((a, b) => Number(a.externalMessageId.slice(prefix.length)) - Number(b.externalMessageId.slice(prefix.length)));
        if (!replies.length) continue;
        // An incomplete first part may contain no card marker at all. Do not
        // skip it and accidentally authorize an older card. Nor may a receipt
        // completed after the user's confirmation authorize that earlier reply.
        if (replies.length > 100 || replies.some((row, index) => row.status !== 'sent'
          || !row.processedAtTs || row.processedAtTs > confirmation.createdAtTs
          || Number(row.externalMessageId.slice(prefix.length)) !== index)) return ok([] as string[]);
        const total = replies.length;
        const bodies: string[] = [];
        for (const [index, row] of replies.entries()) {
          const marker = /^\[(\d+)\/(\d+)\]\n/u.exec(row.contentText);
          if (total > 1 && (!marker || Number(marker[1]) !== index + 1 || Number(marker[2]) !== total)
            || total === 1 && marker && (Number(marker[1]) !== 1 || Number(marker[2]) !== 1)) return ok([] as string[]);
          bodies.push(marker ? row.contentText.slice(marker[0].length) : row.contentText);
        }
        const text = bodies.join('');
        const ids = [...new Set([...text.matchAll(/^(?:操作编号：|操作附注：确认 )([A-Za-z0-9_-]{8,128})\s*$/gmu)].map(match => match[1]))];
        if (!ids.length) continue;
        const actions = await db.pendingAction.findMany({ where: { id: { in: ids }, teacherId: input.teacherId,
          conversationId: input.conversationId, batchTaskId: null }, select: { id: true, afterSummary: true } });
        // A partial, fabricated, or replaced card cannot authorize a bare reply.
        if (actions.length !== ids.length || actions.some(action => !text.includes(decryptFieldValue(options.cipher, action.afterSummary)))) return ok([] as string[]);
        return ok(ids);
      }
      return ok([] as string[]);
    } catch {
      return err(internalError('暂时无法核对已展示的确认内容，请稍后重试；本次未保存'));
    }
  };
}
