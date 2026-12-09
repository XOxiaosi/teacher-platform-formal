import { MAX_HISTORY_SESSIONS } from './teaching-batch-limits.js';
import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { err, notFound, ok, versionConflict } from '@teacher-platform/contracts';
import { createPendingActionService, type ActionTokenSigner } from '../../features/pending-action/index.js';
import { createLessonLedgerService } from '../../features/payments/index.js';
import { createSchedulingCommandService, SchedulingCommandRollback } from '../../features/scheduling-commands/scheduling-command-service.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import type { FieldCipher } from '../../shared/field-encryption/index.js';
import type { ToolRegistry } from '../../shared/tool-registry/types.js';
import type { ConfirmableActionExecutor, ConfirmationObjectReference } from '../confirmation/types.js';
import { createLessonCompletionUseCase } from '../use-cases/lesson-completion/index.js';
import { buildSharedHistoryCandidate, invalidSharedHistory, parseSharedHistory, readSharedCourse, storedSharedHistory, type SharedHistoryCandidate } from './shared-historical-completion-snapshot.js';

export const SHARED_HISTORICAL_COMPLETION_ACTION = 'lessons.backfillGroupComplete' as const;
export const SHARED_HISTORICAL_COMPLETION_TOOL = 'lessons.backfillGroupComplete.prepare';
export interface SharedHistoricalCompletionProposalOptions {
  getClient: () => Promise<PrismaClient>; teacherId: string; conversationId: string; signer: ActionTokenSigner; cipher: FieldCipher;
}

export function sharedHistorySummary(candidate: SharedHistoryCandidate): string {
  const names = new Map(candidate.students.map(s => [s.id, s.name]));
  const groups = new Map<string, { days: string[]; detail: string }>();
  for (const [index, session] of candidate.sessions.entries()) {
    const settled = candidate.snapshots[index]?.status === 'completed';
    const key = JSON.stringify([session.start, session.end, session.attendances, settled]);
    const existing = groups.get(key);
    if (existing) existing.days.push(session.day);
    else {
      const attendance = session.attendances.map(a => `${names.get(a.studentId)}${a.status === 'attended' ? '出勤' : '缺勤'}扣 ${a.deductionUnits} 次`).join('、');
      const detail = `${session.start}–${session.end} ${attendance}${settled ? '（已结算，不重复扣课）' : ''}`;
      groups.set(key, { days: [session.day], detail });
    }
  }
  const sessions = [...groups.values()].map(group => `${group.days.join('、')}\n${group.detail}`);
  const location = candidate.location === '待补充' ? '' : ` 地点 ${candidate.location}。`;
  const note = candidate.note ? ` 备注 ${candidate.note}。` : '';
  const balances = candidate.students.map(s => `${s.name}剩余 ${s.before.remaining} → ${s.after.remaining} 次`).join('、');
  return [`补录 ${candidate.sessions.length} 堂小班历史课（北京时间）。${location}${note}`, ...sessions, balances].join('\n');
}

export function registerSharedHistoricalCompletionProposal(registry: ToolRegistry, options: SharedHistoricalCompletionProposalOptions): void {
  registry.register({ name: SHARED_HISTORICAL_COMPLETION_TOOL, sideEffect: 'create',
    description: `准备一张多人历史小班补录确认卡，每批最多 ${MAX_HISTORY_SESSIONS} 堂，不直接写入。逐堂提供真实北京时间和当堂全部实际成员的明确出勤，不能从次数猜日期或缺勤。出勤默认扣1次、缺勤扣0次，可明确修改扣次；不同学生可参加不同堂数。已有同课复用，不重复扣课。`,
    parameters: { type: 'object', additionalProperties: false, properties: {
      sessions: { type: 'array', minItems: 1, maxItems: MAX_HISTORY_SESSIONS, items: { type: 'object', additionalProperties: false, properties: {
        day: { type: 'string', description: '教师明确提供的实际北京时间 YYYY-MM-DD' }, start: { type: 'string' }, end: { type: 'string' },
        attendances: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', additionalProperties: false, properties: {
          studentId: { type: 'string', description: '查询得到的本教师已有学生 ID；尚未加入该堂课程的学生不要列入' }, status: { type: 'string', enum: ['attended', 'absent'] },
          deductionUnits: { type: 'integer', minimum: 0, maximum: 2_147_483_647, description: '未提供时依既定业务：出勤1次、缺勤0次；确认卡显示实际扣次' },
        }, required: ['studentId', 'status'] } },
      }, required: ['day', 'start', 'end', 'attendances'] } }, location: { type: 'string' }, note: { type: 'string' },
    }, required: ['sessions'] },
  }, async (args, context) => {
    if (context.teacherId !== options.teacherId) return err(notFound('会话不存在'));
    const db = await options.getClient();
    const conversation = await db.conversation.findFirst({ where: { teacherId: options.teacherId, id: options.conversationId, status: 'active' }, select: { id: true } });
    if (!conversation) return err(notFound('会话不存在'));
    const clock = await createDatabaseTrustedClock(db).now(); if (!clock.ok) return clock;
    const parsed = parseSharedHistory(args, clock.value); if (!parsed.ok) return parsed;
    const built = await buildSharedHistoryCandidate(db, options.teacherId, parsed.value, options.cipher); if (!built.ok) return built;
    const candidate = built.value;
    if (candidate.snapshots.every(s => s?.status === 'completed')) return ok({ status: 'already_saved', saved: true,
      summary: `这些历史课程已有一致出勤和扣课记录，未重复写入；${candidate.students.map(s => `${s.name}剩余 ${s.before.remaining} 次`).join('；')}` });
    const parameters = { candidate };
    const key = `group-history:${createHash('sha256').update(JSON.stringify([options.teacherId, options.conversationId, parameters])).digest('hex')}`;
    const previous = await db.pendingAction.findMany({ where: { teacherId: options.teacherId, conversationId: options.conversationId, toolCallId: { startsWith: key } }, orderBy: { createdAtTs: 'desc' } });
    const reusable = previous.find(r => r.status === 'executing' || (r.status === 'pending' && r.expiresAtTs > clock.value));
    const toolCallId = reusable?.toolCallId ?? `${key}:${previous.length}`;
    const pending = createPendingActionService({ prisma: db, cipher: options.cipher, actionTokenSigner: options.signer, conversationOwner: {
      async getOwnedConversation(input) { const row = await db.conversation.findFirst({ where: { teacherId: input.teacherId, id: input.conversationId, status: 'active' } }); return row ? ok({ id: row.id, status: row.status }) : err(notFound('会话不存在')); },
    } });
    const text = sharedHistorySummary(candidate);
    const saved = await pending.createPendingAction({ teacherId: options.teacherId, conversationId: options.conversationId, toolCallId,
      actionName: SHARED_HISTORICAL_COMPLETION_ACTION, target: { type: 'Student', id: candidate.students[0]!.id }, parameters,
      beforeSummary: candidate.students.map(s => `${s.name}剩余 ${s.before.remaining} 次`).join('；'), afterSummary: text });
    if (!saved.ok) return saved;
    return ok({ status: 'pending_confirmation', saved: false, pendingActionId: saved.value.pendingAction.id, toolCallId: saved.value.pendingAction.toolCallId, summary: text });
  });
}

/** Runs only inside the shared confirmation transaction; failed readback rolls the entire batch back. */
export function createSharedHistoricalCompletionExecutor(tx: Prisma.TransactionClient, cipher?: FieldCipher): ConfirmableActionExecutor {
  const ledger = createLessonLedgerService({ getClient: async () => tx, cipher });
  const completion = createLessonCompletionUseCase({ getClient: async () => tx, cipher });
  const scheduling = createSchedulingCommandService({ getClient: async () => tx, cipher, completionFactory: options => createLessonCompletionUseCase(options) });
  return { async execute(input) {
    const clock = await createDatabaseTrustedClock(tx).now(); if (!clock.ok) return clock;
    const stored = storedSharedHistory(input.parameters, clock.value); if (!stored.ok) return stored;
    const candidate = stored.value;
    if (!input.pendingActionId?.trim() || input.target.type !== 'Student' || input.target.id !== candidate.students[0]?.id) return invalidSharedHistory('多人历史确认目标不一致');
    const refreshed = await buildSharedHistoryCandidate(tx, input.teacherId, { sessions: candidate.sessions, location: candidate.location, note: candidate.note }, cipher);
    if (!refreshed.ok) return refreshed;
    if (JSON.stringify(refreshed.value) !== JSON.stringify(candidate)) return err(versionConflict());
    const references: ConfirmationObjectReference[] = candidate.students.map(s => ({ type: 'Student', id: s.id }));
    for (const [index, session] of candidate.sessions.entries()) {
      let scheduleId = candidate.snapshots[index]?.id;
      if (candidate.snapshots[index]?.status !== 'completed') {
        const attendance = [];
        for (const member of session.attendances) {
          const balance = await ledger.calculateBalance({ teacherId: input.teacherId, studentId: member.studentId }); if (!balance.ok) return balance;
          attendance.push({ ...member, expectedBalance: balance.value.remaining });
        }
        if (scheduleId) {
          const completed = await completion.completeLesson({ teacherId: input.teacherId, scheduleId, attendance }); if (!completed.ok) return completed;
        } else {
          try {
            const created = await scheduling.saveCompletedOnce(input.teacherId, { day: session.day, start: session.start, end: session.end,
              format: '小班', location: candidate.location, note: candidate.note, participants: session.attendances.map(a => a.studentId), attendance,
              clientRequestId: `agent-group-history:${input.pendingActionId}:${index}` });
            if (!created.ok) return created;
          } catch (caught) {
            if (caught instanceof SchedulingCommandRollback && !caught.result.ok) return err(caught.result.error);
            throw caught;
          }
        }
      }
      const readback = await readSharedCourse(tx, input.teacherId, session); if (!readback.ok) return readback;
      if (!readback.value || readback.value.status !== 'completed') return invalidSharedHistory('历史完课回读不一致');
      scheduleId = readback.value.id;
      references.push({ type: 'Schedule', id: scheduleId });
    }
    const balances: string[] = [];
    for (const student of candidate.students) {
      const balance = await ledger.calculateBalance({ teacherId: input.teacherId, studentId: student.id }); if (!balance.ok) return balance;
      if (JSON.stringify(balance.value) !== JSON.stringify(student.after)) return err(versionConflict());
      balances.push(`${student.name}已扣 ${balance.value.attended} 次，剩余 ${balance.value.remaining} 次`);
    }
    return ok({ summary: `已保存 ${candidate.sessions.length} 堂历史小班课及逐人出勤；${balances.join('；')}。已存在的相同完课未重复扣课。`, references });
  } };
}
