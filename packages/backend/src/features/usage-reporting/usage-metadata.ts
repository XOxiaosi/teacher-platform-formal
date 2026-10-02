import type { PrismaClient } from '@prisma/client';

export const USAGE_UNCLASSIFIED = 'unclassified';
export type TeachingUsageChannel = 'web' | 'wechat' | typeof USAGE_UNCLASSIFIED;
export type TeachingUsageFunction = 'students' | 'scheduling' | 'records' | 'payments' | 'feedback' | 'memos' | 'materials' | 'teacher' | typeof USAGE_UNCLASSIFIED;

function functionForCapability(name: string): TeachingUsageFunction | undefined {
  if (name.startsWith('payments.')) return 'payments';
  if (name.startsWith('feedback.')) return 'feedback';
  if (name.startsWith('memos.')) return 'memos';
  if (name.startsWith('scheduling.')) return 'scheduling';
  if (name.startsWith('materials.')) return 'materials';
  if (name.startsWith('teacher.preferences.')) return 'teacher';
  if (name === 'students.records.capture.prepare' || name === 'lessons.updateRecord.prepare') return 'records';
  if (name.startsWith('lessons.backfill') || name.startsWith('lessons.complete') || name.startsWith('lessons.statusCorrection')) return 'scheduling';
  if (name.startsWith('students.')) return 'students';
  return undefined;
}

/** Categorize only the platform-admitted capability names; never infer from or persist teacher text. */
export function classifyTeachingFunction(capabilities: readonly string[]): TeachingUsageFunction {
  const categories = new Set(capabilities.map(functionForCapability).filter((value): value is TeachingUsageFunction => Boolean(value)));
  return categories.size === 1 ? [...categories][0] : USAGE_UNCLASSIFIED;
}

/** ChannelConversation is the trusted shared mapping for WeChat; unmapped task conversations are web-created. */
export async function resolveTeachingUsageChannel(
  prisma: Pick<PrismaClient, 'channelConversation'>,
  teacherId: string,
  conversationId: string,
): Promise<TeachingUsageChannel> {
  try {
    const rows = await prisma.channelConversation.findMany({
      where: { teacherId, OR: [{ conversationId }, { previousConversationId: conversationId }] },
      select: { channel: true }, take: 3,
    });
    if (rows.length >= 3) return USAGE_UNCLASSIFIED;
    if (rows.length === 0) return 'web';
    const channels = new Set(rows.map(row => row.channel).filter(value => /^[a-zA-Z0-9_-]{1,40}$/.test(value)));
    if (channels.size !== 1) return USAGE_UNCLASSIFIED;
    const channel = [...channels][0];
    return channel === 'web' || channel === 'wechat' ? channel : USAGE_UNCLASSIFIED;
  } catch {
    // Usage classification must not interrupt a teaching task when the shared
    // channel index is temporarily unavailable.
    return USAGE_UNCLASSIFIED;
  }
}
