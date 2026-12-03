import { Prisma, type PrismaClient } from '@prisma/client';
import { runAsTeacher } from '../../shared/ai-client/index.js';
import { getRequestDb, runWithRequestDb, type DatabaseClientPool } from '../../shared/database-pool/index.js';
import type { TeachingTaskRuntimeWake } from './teaching-task-runtime-worker.js';
import type { TeachingTaskService } from '../../features/teaching-tasks/index.js';

export interface TeachingTaskRecovery {
  scan(limit: number): Promise<TeachingTaskRuntimeWake[]>;
  runInTeacherContext<T>(teacherId: string, action: () => Promise<T>): Promise<T>;
}

/** Reconcile interrupted work; only the runner may acquire a fenced execution lease. */
export function createTeachingTaskRuntimeRecovery(options: {
  prisma: PrismaClient;
  tasks: Pick<TeachingTaskService, 'recoverInterrupted'>;
  runtimeVersion?: string;
  pool?: DatabaseClientPool;
  /** Only isolated synthetic fixtures may omit registry identities. */
  allowUnregisteredTeachers?: boolean;
  onError?: () => void;
}): TeachingTaskRecovery {
  let teacherCursor: string | undefined;
  const taskCursors = new Map<string, string>();

  async function runInTeacherContext<T>(teacherId: string, action: () => Promise<T>): Promise<T> {
    if (!options.pool && options.allowUnregisteredTeachers) {
      return runWithRequestDb({ client: options.prisma, dbName: 'single-database' }, () => runAsTeacher(teacherId, action));
    }
    const teacher = await options.prisma.teacherRegistry.findFirst({
      where: { id: teacherId, status: 'active' }, select: { databaseName: true },
    });
    if (!teacher) throw new Error('教学任务所属教师当前不可用');
    if (!options.pool) {
      return runWithRequestDb({ client: options.prisma, dbName: teacher.databaseName }, () => runAsTeacher(teacherId, action));
    }
    const client = await options.pool.acquire(teacher.databaseName);
    try {
      return await runWithRequestDb({ client, dbName: teacher.databaseName }, () => runAsTeacher(teacherId, action));
    } finally {
      options.pool.release(teacher.databaseName);
    }
  }

  async function candidates(db: PrismaClient, teacherId: string | undefined, limit: number) {
    const clock = await db.$queryRaw<Array<{ now: Date }>>(Prisma.sql`SELECT clock_timestamp() AS "now"`);
    const now = clock[0]?.now;
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new Error('数据库可信时间不可用');
    const cursorKey = teacherId ?? 'single-database';
    const cursor = taskCursors.get(cursorKey);
    const rows = await db.taskRuntime.findMany({
      where: {
        ...(teacherId ? { teacherId } : {}),
        ...(cursor ? { id: { gt: cursor } } : {}),
        runtimeVersion: options.runtimeVersion ?? 'dsh-v1', currentExecutionId: { not: null },
        conversation: { status: 'active', runtimeOwner: 'dsh-v1' },
        OR: [{ status: 'queued' }, { status: 'running', leaseExpiresAtTs: { lte: now } }],
      },
      select: {
        id: true, teacherId: true, currentExecutionId: true, status: true,
        steps: { where: { OR: [{ status: { not: 'succeeded' } }, { kind: { not: 'query' } }] },
          take: 1, select: { id: true } },
        conversation: { select: { turns: {
          where: { role: 'user', redactedAtTs: null, invalidatedAtTs: null, seq: { not: null } },
          orderBy: { seq: 'desc' }, take: 1, select: { executionId: true },
        } } },
      },
      orderBy: { id: 'asc' }, take: limit,
    });
    if (rows.length === limit) taskCursors.set(cursorKey, rows.at(-1)!.id);
    else taskCursors.delete(cursorKey);
    for (const row of rows) {
      if (row.steps.length || row.conversation.turns[0]?.executionId !== row.currentExecutionId) {
        // A lost process can hide a committed side effect. Publish a visible
        // review state without replaying the tool or confirming its proposal.
        const marked = await options.tasks.recoverInterrupted({ teacherId: row.teacherId, taskId: row.id });
        if (!marked.ok) options.onError?.();
      }
    }
    // Recovery cannot revive an old goal after the teacher has changed topics,
    // nor can it replay an unsettled receipt discovered before reconciliation.
    return rows.filter(row => !row.steps.length && row.conversation.turns[0]?.executionId === row.currentExecutionId)
      .map(row => ({ teacherId: row.teacherId, taskId: row.id }));
  }

  return {
    runInTeacherContext,
    async scan(limit) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('恢复批量必须在 1–100 之间');
      if (!options.pool && options.allowUnregisteredTeachers) return runWithRequestDb({ client: options.prisma, dbName: 'single-database' },
        () => candidates(options.prisma, undefined, limit));
      const teachers = await options.prisma.teacherRegistry.findMany({
        where: { status: 'active', ...(teacherCursor ? { id: { gt: teacherCursor } } : {}) },
        select: { id: true }, orderBy: { id: 'asc' }, take: limit,
      });
      teacherCursor = teachers.length === limit ? teachers.at(-1)!.id : undefined;
      const discovered: TeachingTaskRuntimeWake[] = [];
      for (const teacher of teachers) {
        try {
          // One candidate per teacher per pass keeps one backlog from starving
          // all other teachers; the cursor advances even past obsolete tasks.
          const tasks = await runInTeacherContext(teacher.id, async () => {
            return candidates(getRequestDb()!.client, teacher.id, 1);
          });
          discovered.push(...tasks);
        } catch {
          // One unavailable tenant DB must not stop recovery of other tenants.
          options.onError?.();
        }
      }
      return discovered;
    },
  };
}
