import type { PrismaClient } from '@prisma/client';

export interface WechatMessageActivity {
  id: string;
  receivedAt: string;
  text: string;
  contentType: string;
  processing: 'pending' | 'processed' | 'failed';
  delivery: 'not_confirmed' | 'sending' | 'sent' | 'failed';
}

/** Account-owned history deliberately excludes provider IDs, credentials and
 * raw transport errors. Teaching processing and reply delivery stay separate. */
export function createWechatMessageHistory(prisma: PrismaClient) {
  return async (teacherId: string): Promise<WechatMessageActivity[]> => {
    const received = await prisma.channelMessage.findMany({
      where: { channel: 'wechat', teacherId, direction: 'inbound' },
      orderBy: [{ createdAtTs: 'desc' }, { id: 'desc' }], take: 20,
    });
    return Promise.all(received.map(async row => {
      const prefix = `out:${row.externalMessageId}:`;
      const replies = (await prisma.channelMessage.findMany({
        where: { channel: 'wechat', teacherId, direction: 'outbound', externalMessageId: { startsWith: prefix } },
        select: { externalMessageId: true, status: true, contentText: true },
      })).filter(reply => /^\d+$/u.test(reply.externalMessageId.slice(prefix.length)));
      const expectedChunks = Math.max(1, ...replies.map(reply => {
        const matched = /^\[\d+\/(\d+)\]\n/u.exec(reply.contentText);
        return matched ? Number(matched[1]) : 1;
      }));
      const delivery = replies.some(reply => reply.status === 'failed') ? 'failed'
        : replies.some(reply => reply.status === 'sending') ? 'sending'
          : replies.length === expectedChunks && replies.every(reply => reply.status === 'sent') ? 'sent' : 'not_confirmed';
      return { id: row.id, receivedAt: row.createdAtTs.toISOString(), text: row.contentText, contentType: row.contentType,
        processing: row.status === 'processed' ? 'processed' : row.status === 'failed' ? 'failed' : 'pending', delivery };
    }));
  };
}
