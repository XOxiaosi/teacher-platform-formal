import { Prisma, type PrismaClient } from '@prisma/client';
import {
  err,
  internalError,
  notFound,
  ok,
  validationError,
  versionConflict,
  type CommonError,
  type Result,
} from '@teacher-platform/contracts';
import type { ChannelMessageDto, ChannelMessageService, ChannelMessageStatus } from './types.js';

export const CHANNEL_MESSAGE_PROCESSING_LEASE_MS = 60_000;
export const CHANNEL_MESSAGE_PROCESSING_HEARTBEAT_MS = 15_000;
export const CHANNEL_MESSAGE_QUEUE_RECOVERY_DELAY_MS = 30_000;

/**
 * 入站消息持久化服务（P8 t13，设计 p7-wechat-ilink-design.md §4.2/§4.3）。
 *
 * - 持久幂等：@@unique([channel, externalMessageId])——claim 时同消息重投返回 duplicate=true，
 *   不重复落行（重放防护持久层，与 ChannelMessage 唯一约束配套）；
 * - 状态机：new → queued → processing（带数据库租约）→ processed | failed；
 *   处理中租约过期后，扫描器先核对教师库的持久执行收据，再决定是否安全恢复；
 *   未绑定消息由 worker 回置 new（markPending，S3 恢复扫描再处理）；
 * - processedAtTs 由调用方传入 TrustedClock 时间（业务时间纪律，本服务不取墙钟）。
 */

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object'
    && error !== null
    && (error as { code?: unknown }).code === 'P2002'
  );
}

function toDto(row: {
  id: string;
  teacherId: string | null;
  channelIdentityId: string | null;
  channel: string;
  externalMessageId: string;
  fromExternalUserId: string;
  toExternalUserId: string | null;
  direction: string;
  contentType: string;
  contentText: string;
  status: string;
  errorMsg: string | null;
  processingStartedAtTs: Date | null;
  processingLeaseUntilTs: Date | null;
  processedAtTs: Date | null;
  createdAtTs: Date;
}): ChannelMessageDto {
  return {
    id: row.id,
    teacherId: row.teacherId,
    channelIdentityId: row.channelIdentityId,
    channel: row.channel,
    externalMessageId: row.externalMessageId,
    fromExternalUserId: row.fromExternalUserId,
    toExternalUserId: row.toExternalUserId,
    direction: row.direction,
    contentType: row.contentType,
    contentText: row.contentText,
    status: row.status as ChannelMessageStatus,
    errorMsg: row.errorMsg,
    processingStartedAtTs: row.processingStartedAtTs,
    processingLeaseUntilTs: row.processingLeaseUntilTs,
    processedAtTs: row.processedAtTs,
    createdAtTs: row.createdAtTs,
  };
}

export function createChannelMessageService(options: { prisma: PrismaClient }): ChannelMessageService {
  const { prisma } = options;

  async function claim(input: {
    channel: string;
    teacherId?: string;
    externalMessageId: string;
    fromExternalUserId: string;
    channelIdentityId?: string;
    toExternalUserId?: string;
    contentType?: string;
    contentText: string;
  }): Promise<Result<{ row: ChannelMessageDto; duplicate: boolean }, CommonError>> {
    if (!input.channel.trim()) return err(validationError('渠道平台不能为空', 'channel'));
    if (!input.externalMessageId.trim()) return err(validationError('消息 ID 不能为空', 'externalMessageId'));
    if (!input.fromExternalUserId.trim()) return err(validationError('发送方标识不能为空', 'fromExternalUserId'));
    if (!input.contentText.trim()) return err(validationError('消息内容不能为空', 'contentText'));
    try {
      const created = await prisma.channelMessage.create({
        data: {
          channel: input.channel,
          teacherId: input.teacherId,
          externalMessageId: input.externalMessageId,
          fromExternalUserId: input.fromExternalUserId,
          channelIdentityId: input.channelIdentityId,
          ...(input.toExternalUserId ? { toExternalUserId: input.toExternalUserId } : {}),
          contentType: input.contentType ?? 'text',
          contentText: input.contentText,
          status: 'new',
        },
      });
      return ok({ row: toDto(created), duplicate: false });
    } catch (error) {
      if (isUniqueViolation(error)) {
        const existing = await prisma.channelMessage.findUnique({
          where: {
            channel_externalMessageId: {
              channel: input.channel,
              externalMessageId: input.externalMessageId,
            },
          },
        });
        if (existing) return ok({ row: toDto(existing), duplicate: true });
        return err(internalError('消息幂等冲突但记录不存在'));
      }
      const message = error instanceof Error ? error.message : String(error);
      return err(internalError(`入站消息落库失败：${message}`));
    }
  }

  async function readMessage(id: string): Promise<Result<ChannelMessageDto, CommonError>> {
    try {
      const row = await prisma.channelMessage.findUnique({ where: { id } });
      return row ? ok(toDto(row)) : err(notFound('入站消息不存在'));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return err(internalError(`入站消息状态读取失败：${message}`));
    }
  }

  return {
    claim,

    async markQueued(id) {
      try {
        const changed = await prisma.channelMessage.updateMany({
          where: { id, direction: 'inbound', status: 'new' },
          data: { status: 'queued', errorMsg: null, processingStartedAtTs: null, processingLeaseUntilTs: null },
        });
        const row = await prisma.channelMessage.findUnique({ where: { id } });
        if (!row) return err(notFound('入站消息不存在'));
        if (changed.count !== 1 && row.status !== 'queued') return err(versionConflict());
        return ok(toDto(row));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return err(internalError(`入站消息状态更新失败：${message}`));
      }
    },

    async claimProcessing(id, leaseMs) {
      if (!Number.isSafeInteger(leaseMs) || leaseMs < 1 || leaseMs > 10 * 60_000) {
        return err(validationError('微信处理租约时长无效', 'leaseMs'));
      }
      try {
        return await prisma.$transaction(async (tx) => {
          const claimed = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            UPDATE "ChannelMessage"
            SET "status" = 'processing',
                "processingStartedAtTs" = clock_timestamp(),
                "processingLeaseUntilTs" = clock_timestamp() + (${leaseMs} * INTERVAL '1 millisecond'),
                "errorMsg" = NULL
            WHERE "id" = ${id} AND "direction" = 'inbound' AND "status" = 'queued'
            RETURNING "id"
          `);
          const row = await tx.channelMessage.findUnique({ where: { id } });
          if (!row) return err(notFound('入站消息不存在'));
          return ok({ row: toDto(row), claimed: claimed.length === 1 });
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return err(internalError(`入站消息认领失败：${message}`));
      }
    },

    async heartbeatProcessing(id, processingStartedAtTs, leaseMs) {
      if (!Number.isSafeInteger(leaseMs) || leaseMs < 1 || leaseMs > 10 * 60_000) {
        return err(validationError('微信处理租约时长无效', 'leaseMs'));
      }
      try {
        const renewed = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          UPDATE "ChannelMessage"
          SET "processingLeaseUntilTs" = clock_timestamp() + (${leaseMs} * INTERVAL '1 millisecond')
          WHERE "id" = ${id} AND "direction" = 'inbound' AND "status" = 'processing'
            AND "processingStartedAtTs" = ${processingStartedAtTs}
            AND "processingLeaseUntilTs" > clock_timestamp()
          RETURNING "id"
        `);
        return ok(renewed.length === 1);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return err(internalError(`微信处理租约续期失败：${message}`));
      }
    },

    async recoverProcessing(id, processingStartedAtTs, now) {
      try {
        const recovered = await prisma.channelMessage.updateMany({
          where: { id, direction: 'inbound', status: 'processing', processingStartedAtTs, processingLeaseUntilTs: { lte: now } },
          data: { status: 'queued', processingStartedAtTs: null, processingLeaseUntilTs: null, errorMsg: null },
        });
        return ok(recovered.count === 1);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return err(internalError(`微信消息恢复排队失败：${message}`));
      }
    },

    async markPending(id, processingStartedAtTs) {
      try {
        const updated = await prisma.channelMessage.updateMany({
          where: { id, direction: 'inbound', status: 'processing', processingStartedAtTs },
          data: { status: 'new', processingStartedAtTs: null, processingLeaseUntilTs: null },
        });
        if (updated.count !== 1) return err(versionConflict());
        return readMessage(id);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return err(internalError(`入站消息挂起失败：${message}`));
      }
    },

    async markProcessed(id, input) {
      try {
        const updated = await prisma.channelMessage.updateMany({
          where: { id, direction: 'inbound', status: 'processing', processingStartedAtTs: input.processingStartedAtTs },
          data: { status: 'processed', teacherId: input.teacherId, processedAtTs: input.processedAt,
            processingStartedAtTs: null, processingLeaseUntilTs: null, errorMsg: null },
        });
        if (updated.count !== 1) return err(versionConflict());
        return readMessage(id);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return err(internalError(`入站消息处理结果保存失败：${message}`));
      }
    },

    async markFailed(id, input) {
      if (input.expectedStatus === 'processing' && input.processingStartedAtTs === undefined) {
        return err(validationError('处理中消息失败收口缺少处理租约'));
      }
      try {
        const updated = await prisma.channelMessage.updateMany({
          where: { id, direction: 'inbound', status: input.expectedStatus,
            ...(input.expectedStatus === 'processing' ? { processingStartedAtTs: input.processingStartedAtTs ?? null } : {}) },
          data: { status: 'failed', errorMsg: input.errorMsg, processingStartedAtTs: null, processingLeaseUntilTs: null },
        });
        if (updated.count !== 1) return err(versionConflict());
        return readMessage(id);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return err(internalError(`入站消息失败状态保存失败：${message}`));
      }
    },

    async getByExternalMessageId(channel, externalMessageId) {
      const row = await prisma.channelMessage.findUnique({
        where: { channel_externalMessageId: { channel, externalMessageId } },
      });
      return ok(row ? toDto(row) : null);
    },

    async claimOutbound(input) {
      if (!input.channel.trim()) return err(validationError('渠道平台不能为空', 'channel'));
      if (!input.teacherId.trim()) return err(validationError('教师 ID 不能为空', 'teacherId'));
      if (!input.correlationId.trim()) return err(validationError('关联消息 ID 不能为空', 'correlationId'));
      if (!input.toExternalUserId.trim()) return err(validationError('接收方标识不能为空', 'toExternalUserId'));
      if (!input.contentText.trim()) return err(validationError('消息内容不能为空', 'contentText'));
      const externalMessageId = `out:${input.correlationId}:${input.chunkIndex}`;
      try {
        const created = await prisma.channelMessage.create({
          data: {
            teacherId: input.teacherId,
            channel: input.channel,
            externalMessageId,
            fromExternalUserId: input.fromExternalUserId,
            toExternalUserId: input.toExternalUserId,
            direction: 'outbound',
            contentType: 'text',
            contentText: input.contentText,
            status: 'sending',
          },
        });
        return ok({ row: toDto(created), state: 'claimed' as const });
      } catch (error) {
        if (!isUniqueViolation(error)) {
          const message = error instanceof Error ? error.message : String(error);
          return err(internalError(`出站消息占位失败：${message}`));
        }
        const existing = await prisma.channelMessage.findUnique({
          where: { channel_externalMessageId: { channel: input.channel, externalMessageId } },
        });
        if (!existing) return err(internalError('出站消息幂等冲突但记录不存在'));
        const samePayload = existing.direction === 'outbound'
          && existing.teacherId === input.teacherId
          && existing.fromExternalUserId === input.fromExternalUserId
          && existing.toExternalUserId === input.toExternalUserId
          && existing.contentText === input.contentText;
        if (!samePayload) {
          return err(validationError('出站幂等键已绑定其他消息载荷', 'correlationId'));
        }
        return ok({
          row: toDto(existing),
          state: existing.status === 'sent' ? 'sent' as const : 'uncertain' as const,
        });
      }
    },

    async completeOutbound(input) {
      try {
        const updated = await prisma.channelMessage.updateMany({
          where: { id: input.id, direction: 'outbound', status: 'sending' },
          data: {
            status: input.status,
            errorMsg: input.errorMsg ?? null,
            processedAtTs: input.processedAt,
          },
        });
        if (updated.count !== 1) {
          const existing = await prisma.channelMessage.findUnique({ where: { id: input.id } });
          if (existing?.direction === 'outbound' && existing.status === input.status) return ok(toDto(existing));
          return err(validationError('出站消息不再处于可收口状态', 'status'));
        }
        const row = await prisma.channelMessage.findUnique({ where: { id: input.id } });
        return row ? ok(toDto(row)) : err(notFound('出站消息不存在'));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return err(internalError(`出站消息结果保存失败：${message}`));
      }
    },

    async listPending(input) {
      const rows = await prisma.channelMessage.findMany({
        where: { direction: 'inbound', OR: [
          { status: 'new' },
          { status: 'queued', createdAtTs: { lte: input.queuedBefore } },
          { status: 'processing', OR: [
            { processingLeaseUntilTs: null },
            { processingLeaseUntilTs: { lte: input.now } },
          ] },
        ] },
        orderBy: { createdAtTs: 'asc' },
        take: 100,
      });
      return ok(rows.map(toDto));
    },
  };
}
