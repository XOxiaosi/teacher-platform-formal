import type { Prisma } from '@prisma/client';
import { err, internalError, notFound, ok, validationError, versionConflict } from '@teacher-platform/contracts';
import { createChangelogService } from '../../shared/changelog/index.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import type { ConfirmableActionExecutor } from './types.js';

/** Status is a separate confirmed write from editing memo text. Recheck the
 * memo version inside the confirmation transaction before changing it. */
export function createMemoStatusActionExecutor(tx: Prisma.TransactionClient): ConfirmableActionExecutor {
  return { async execute(input) {
    const p = input.parameters;
    if (input.target.type !== 'Memo' || !p || typeof p !== 'object' || Array.isArray(p)) {
      return err(validationError('待确认备忘状态参数不合法', 'parameters'));
    }
    const args = p as Record<string, unknown>;
    if (Object.keys(args).length !== 3 || ['memoId', 'status', 'expectedUpdatedAt'].some(key => !Object.hasOwn(args, key))
      || args.memoId !== input.target.id || typeof args.memoId !== 'string'
      || !['active', 'done', 'archived'].includes(args.status as string)
      || typeof args.expectedUpdatedAt !== 'string' || Number.isNaN(Date.parse(args.expectedUpdatedAt))) {
      return err(validationError('待确认备忘状态参数不合法', 'parameters'));
    }
    const existing = await tx.memo.findFirst({ where: { id: input.target.id, teacherId: input.teacherId } });
    if (!existing) return err(notFound('备忘不存在'));
    if (existing.updatedAtTs.toISOString() !== args.expectedUpdatedAt) return err(versionConflict());
    if (existing.status === args.status) return err(validationError('备忘已经是目标状态', 'status'));
    const now = await createDatabaseTrustedClock(tx).now(); if (!now.ok) return now;
    const changed = await tx.memo.updateMany({ where: { id: existing.id, teacherId: input.teacherId,
      status: existing.status, updatedAtTs: existing.updatedAtTs }, data: { status: args.status as string, updatedAtTs: now.value } });
    if (changed.count !== 1) return err(versionConflict());
    const audit = await createChangelogService(tx).recordChange({ teacherId: input.teacherId,
      module: 'memos', action: 'update', targetType: 'Memo', targetId: existing.id,
      before: { status: existing.status }, after: { status: args.status }, source: input.executionSource ?? 'agent-confirmed' });
    if (!audit.ok) return err(internalError('备忘状态变更记录写入失败'));
    return ok({ summary: '备忘状态已更新', references: [{ type: 'Memo', id: existing.id }] });
  } };
}
