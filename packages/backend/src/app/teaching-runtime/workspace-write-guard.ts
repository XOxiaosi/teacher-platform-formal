import type { Prisma } from '@prisma/client';
import { memorySourcesCurrent, parseSourceRefs, sourceRefsCurrent } from '../../features/teaching-tasks/teaching-task-sources.js';
import type { TeachingSourceAccess } from '../../features/teaching-tasks/types.js';

/** Lock the same task row as cancellation/recovery before an automatic draft write. */
export function workspaceWriteGuard(scope: {
  teacherId: string; conversationId: string; taskId: string; executionId: string;
  leaseToken: string; leaseEpoch: number;
}, sourceAccess?: TeachingSourceAccess) {
  return async (tx: Prisma.TransactionClient) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "TaskRuntime"
      WHERE id = ${scope.taskId} AND "teacherId" = ${scope.teacherId}
        AND "conversationId" = ${scope.conversationId} AND "currentExecutionId" = ${scope.executionId}
        AND "leaseToken" = ${scope.leaseToken} AND "leaseEpoch" = ${scope.leaseEpoch}
        AND "leaseExpiresAtTs" > clock_timestamp() AND status = 'running'
      FOR UPDATE`;
    if (rows.length !== 1) throw new Error('教学任务已失效，本次成果未保存，请重新发起');
    if (!(await memorySourcesCurrent(tx, scope.teacherId, scope.executionId, sourceAccess))) throw new Error('历史依据已变化，请重新核对后生成');
    const receipts = await tx.stepReceipt.findMany({ where: { teacherId: scope.teacherId, executionId: scope.executionId, status: 'succeeded' }, select: { sourceRefs: true } });
    for (const receipt of receipts) {
      const sources = (parseSourceRefs(receipt.sourceRefs) ?? []).filter(ref => ref.type === 'TeachingContentDocument');
      if (!(await sourceRefsCurrent(tx, scope.teacherId, sources, sourceAccess))) throw new Error('参考资料已变化，请重新读取后生成');
    }
  };
}
