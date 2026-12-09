import { MAX_HISTORY_SESSIONS } from './teaching-batch-limits.js';
import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { err, notFound, ok, validationError, versionConflict, type CommonError, type Result } from '@teacher-platform/contracts';
import { createPendingActionService, type ActionTokenSigner } from '../../features/pending-action/index.js';
import { createScheduleService } from '../../features/scheduling/index.js';
import { createLessonService } from '../../features/lessons/index.js';
import { advanceStudentLedgerRevision, createLessonLedgerService, type LessonLedgerBalance } from '../../features/payments/index.js';
import { createChangelogService, runWithAutomaticChangelogSuppressed } from '../../shared/changelog/index.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import { decryptFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import type { ToolRegistry } from '../../shared/tool-registry/types.js';
import { createScheduleCompleteUseCaseWithServices } from '../use-cases/schedule-complete/index.js';
import type { ConfirmableActionExecutor } from '../confirmation/types.js';

const ACTION = 'lessons.backfillComplete' as const;
const TOOL = 'lessons.backfillComplete.prepare';
const invalid = (message: string) => err(validationError(message, 'parameters'));
const datePattern = /^\d{4}-\d{2}-\d{2}$/u;
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;

interface ProposalOptions {
  getClient: () => Promise<PrismaClient>;
  teacherId: string;
  conversationId: string;
  signer: ActionTokenSigner;
  cipher: FieldCipher;
}

interface SessionInput {
  day: string;
  start: string;
  end: string;
}

interface SessionSnapshot {
  scheduleId: string;
  status: string;
  updatedAt: string;
  lessonId: string | null;
  lessonStatus: string | null;
  deductionEntryId: string | null;
}

interface PreparedSession extends SessionInput {
  scheduledStart: string;
  scheduledEnd: string;
  snapshot: SessionSnapshot | null;
}

interface HistoricalCompletionCandidate {
  studentId: string;
  expectedStudentUpdatedAt: string;
  expectedBalance: LessonLedgerBalance;
  expectedBalanceAfter: LessonLedgerBalance;
  sessions: PreparedSession[];
  format: '一对一' | '小班';
  location: string;
  note: string;
  deductionPerSession: 1;
}

type Db = PrismaClient | Prisma.TransactionClient;

function plain(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validDay(value: unknown): value is string {
  return typeof value === 'string' && datePattern.test(value)
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

function parseRequest(raw: unknown, now: Date): Result<{
  studentId: string; sessions: Array<SessionInput & { scheduledStart: Date; scheduledEnd: Date }>;
  format: '一对一' | '小班'; location: string; note: string; deductionPerSession: 1;
}, CommonError> {
  if (!plain(raw) || Object.keys(raw).some(key => !['studentId', 'sessions', 'format', 'location', 'note', 'deductionPerSession'].includes(key))) {
    return invalid('历史完课信息包含不支持的字段');
  }
  if (typeof raw.studentId !== 'string' || !raw.studentId.trim() || raw.studentId.length > 128) return invalid('请先查询并明确学生');
  if (!Array.isArray(raw.sessions) || raw.sessions.length < 1 || raw.sessions.length > MAX_HISTORY_SESSIONS) return invalid(`请提供 1 至 ${MAX_HISTORY_SESSIONS} 次实际上课时间`);
  if (raw.format !== '一对一' && raw.format !== '小班') return invalid('请明确实际上课形式');
  if (raw.deductionPerSession !== 1) return invalid('本次必须明确每节课扣减 1 次');
  if (raw.location !== undefined && (typeof raw.location !== 'string' || raw.location.length > 200)) return invalid('上课地点格式无效或过长');
  if (raw.note !== undefined && (typeof raw.note !== 'string' || raw.note.length > 1000)) return invalid('课程备注格式无效或过长');
  const sessions: Array<SessionInput & { scheduledStart: Date; scheduledEnd: Date }> = [];
  const keys = new Set<string>();
  for (const item of raw.sessions) {
    if (!plain(item) || Object.keys(item).some(key => !['day', 'start', 'end'].includes(key))
      || !validDay(item.day) || typeof item.start !== 'string' || !timePattern.test(item.start)
      || typeof item.end !== 'string' || !timePattern.test(item.end) || item.end <= item.start) {
      return invalid('请逐次提供有效的北京时间日期、开始和结束时间');
    }
    const scheduledStart = new Date(`${item.day}T${item.start}:00+08:00`);
    const scheduledEnd = new Date(`${item.day}T${item.end}:00+08:00`);
    if (scheduledEnd.getTime() > now.getTime()) return invalid('历史完课只能补录已经结束的课程');
    const key = `${scheduledStart.toISOString()}|${scheduledEnd.toISOString()}`;
    if (keys.has(key)) return invalid('历史完课不能包含重复课次');
    if (sessions.some(session => session.scheduledStart < scheduledEnd && session.scheduledEnd > scheduledStart)) return invalid('历史完课不能包含互相重叠的课次');
    keys.add(key);
    sessions.push({ day: item.day, start: item.start, end: item.end, scheduledStart, scheduledEnd });
  }
  return ok({ studentId: raw.studentId.trim(), sessions,
    format: raw.format, location: typeof raw.location === 'string' && raw.location.trim() ? raw.location.trim() : '待补充',
    note: typeof raw.note === 'string' ? raw.note.trim() : '', deductionPerSession: 1 });
}

async function scheduleSnapshot(db: Db, teacherId: string, studentId: string, start: Date, end: Date, format: '一对一' | '小班'): Promise<Result<SessionSnapshot | null, CommonError>> {
  const rows = await db.schedule.findMany({
    where: { teacherId, type: 'lesson', status: { not: 'cancelled' }, scheduledStartTs: { lt: end }, scheduledEndTs: { gt: start } },
    include: { participants: true, lessons: { where: { studentId },
      include: { lessonLedgerEntries: { where: { entryType: 'attendance_deduction' }, orderBy: { createdAtTs: 'asc' } } } } },
  });
  if (rows.length > 1) return invalid('该时段存在多条重叠课程，请先核对原记录');
  const row = rows[0];
  if (!row) return ok(null);
  if (row.scheduledStartTs.getTime() !== start.getTime() || row.scheduledEndTs.getTime() !== end.getTime()) return invalid('该时段与已有课程重叠，请核对原记录');
  const participants = row.participants.length ? row.participants.map(item => item.studentId) : row.studentId ? [row.studentId] : [];
  if (participants.length !== 1 || participants[0] !== studentId) return invalid('已有课程包含其他学生，不能按单个学生批量结算');
  const expectedFormat = format === '小班' ? 'small_group' : 'one_to_one';
  if (row.classFormat !== expectedFormat) return invalid('已有课程的上课形式与本次补录不一致，请先核对课程详情');
  if (!['planned', 'extra', 'completed'].includes(row.status)) return invalid('已有课程当前状态不能补录完课');
  const lesson = row.lessons[0] ?? null;
  if (row.status === 'completed' && (!lesson || lesson.status !== 'attended')) {
    return invalid('已有完成课程的出勤记录不一致，请先在课程详情核对');
  }
  return ok({ scheduleId: row.id, status: row.status, updatedAt: row.updatedAtTs.toISOString(),
    lessonId: lesson?.id ?? null, lessonStatus: lesson?.status ?? null,
    deductionEntryId: lesson?.lessonLedgerEntries[0]?.id ?? null });
}

function sameBalance(left: LessonLedgerBalance, right: LessonLedgerBalance): boolean {
  return left.purchased === right.purchased && left.attended === right.attended
    && left.adjustments === right.adjustments && left.remaining === right.remaining;
}

function candidateFromStored(raw: unknown): Result<HistoricalCompletionCandidate, CommonError> {
  if (!plain(raw) || !plain(raw.candidate)) return invalid('历史完课确认快照无效');
  const value = raw.candidate as unknown as HistoricalCompletionCandidate;
  if (typeof value.studentId !== 'string' || !Array.isArray(value.sessions) || !value.sessions.length || value.sessions.length > MAX_HISTORY_SESSIONS
    || !plain(value.expectedBalance) || !plain(value.expectedBalanceAfter)
    || typeof value.expectedStudentUpdatedAt !== 'string' || value.deductionPerSession !== 1
    || !['一对一', '小班'].includes(value.format) || typeof value.location !== 'string' || typeof value.note !== 'string') {
    return invalid('历史完课确认快照无效');
  }
  for (const session of value.sessions) {
    if (!validDay(session.day) || !timePattern.test(session.start) || !timePattern.test(session.end)
      || typeof session.scheduledStart !== 'string' || typeof session.scheduledEnd !== 'string'
      || !(session.snapshot === null || plain(session.snapshot))) return invalid('历史完课确认快照无效');
  }
  return ok(value);
}

function afterBalance(before: LessonLedgerBalance, additionalAttendance: number): LessonLedgerBalance {
  return { ...before, attended: before.attended + additionalAttendance, remaining: before.remaining - additionalAttendance };
}

export function registerHistoricalCompletionProposal(registry: ToolRegistry, options: ProposalOptions): void {
  registry.register({ name: TOOL, sideEffect: 'create',
    description: `准备一张“补录历史完课并扣课”的确认卡，不直接写入。仅用于已结束、实际出勤且教师已明确每节扣 1 次的单个学生课次；确认后原子写入课表、出勤、扣课流水并回读余额。已有对应课程会复用，不重复建课。单批最多 ${MAX_HISTORY_SESSIONS} 堂。`,
    parameters: { type: 'object', additionalProperties: false, properties: {
      studentId: { type: 'string', description: '必须先用 students.list/get 查询得到的本教师学生 ID' },
      sessions: { type: 'array', minItems: 1, maxItems: MAX_HISTORY_SESSIONS, items: { type: 'object', additionalProperties: false,
        properties: { day: { type: 'string', description: '北京时间 YYYY-MM-DD' }, start: { type: 'string', description: 'HH:mm' }, end: { type: 'string', description: 'HH:mm' } },
        required: ['day', 'start', 'end'] } },
      format: { type: 'string', enum: ['一对一', '小班'] }, location: { type: 'string' }, note: { type: 'string' },
      deductionPerSession: { type: 'integer', enum: [1], description: '教师明确的每节课扣减次数；当前只接受明确的 1 次' },
    }, required: ['studentId', 'sessions', 'format', 'deductionPerSession'] },
  }, async (args, context) => {
    if (context.teacherId !== options.teacherId) return err(notFound('会话不存在'));
    const db = await options.getClient();
    const now = await createDatabaseTrustedClock(db).now();
    if (!now.ok) return now;
    const parsed = parseRequest(args, now.value);
    if (!parsed.ok) return parsed;
    const student = await db.student.findFirst({ where: { id: parsed.value.studentId, teacherId: options.teacherId },
      select: { id: true, name: true, updatedAtTs: true } });
    if (!student) return err(notFound('学生不存在'));
    const ledger = createLessonLedgerService({ getClient: async () => db, cipher: options.cipher });
    const balance = await ledger.calculateBalance({ teacherId: options.teacherId, studentId: student.id });
    if (!balance.ok) return balance;
    const sessions: PreparedSession[] = [];
    let additionalAttendance = 0;
    for (const item of parsed.value.sessions) {
      const snapshot = await scheduleSnapshot(db, options.teacherId, student.id, item.scheduledStart, item.scheduledEnd, parsed.value.format);
      if (!snapshot.ok) return snapshot;
      if (!snapshot.value || snapshot.value.status !== 'completed') additionalAttendance += 1;
      sessions.push({ day: item.day, start: item.start, end: item.end,
        scheduledStart: item.scheduledStart.toISOString(), scheduledEnd: item.scheduledEnd.toISOString(), snapshot: snapshot.value });
    }
    const alreadySettled = sessions.filter(item => item.snapshot?.status === 'completed' && item.snapshot.deductionEntryId).length;
    if (alreadySettled === sessions.length) {
      return ok({ status: 'already_saved', saved: true,
        summary: `${student.name}的这 ${sessions.length} 次课程已有完课和扣课流水；账本已上 ${balance.value.attended} 次，剩余 ${balance.value.remaining} 次，本次未重复写入。` });
    }
    const expectedBalanceAfter = afterBalance(balance.value, additionalAttendance);
    // Actual historical attendance remains a fact when prepaid lessons run out.
    // The explicit confirmation records the resulting debt; it never invents a
    // payment or waives the one-unit deduction for an attended lesson.
    const candidate: HistoricalCompletionCandidate = { studentId: student.id,
      expectedStudentUpdatedAt: student.updatedAtTs.toISOString(), expectedBalance: balance.value, expectedBalanceAfter,
      sessions, format: parsed.value.format, location: parsed.value.location, note: parsed.value.note, deductionPerSession: 1 };
    const parameters = { candidate };
    const key = `completion:${createHash('sha256').update(JSON.stringify([options.teacherId, options.conversationId, ACTION, parameters])).digest('hex')}`;
    const previous = await db.pendingAction.findMany({ where: { teacherId: options.teacherId, conversationId: options.conversationId,
      toolCallId: { startsWith: key } }, orderBy: { createdAtTs: 'desc' } });
    const reusable = previous.find(row => row.status === 'consumed' || row.status === 'executing'
      || (row.status === 'pending' && row.expiresAtTs > now.value));
    const toolCallId = reusable?.toolCallId ?? `${key}:${previous.length}`;
    const days = sessions.map(item => `${item.day} ${item.start}–${item.end}`).join('、');
    const debt = expectedBalanceAfter.remaining < 0 ? `，欠 ${-expectedBalanceAfter.remaining} 次课时` : '';
    const summary = `${student.name}：补录 ${sessions.length} 次已出勤${parsed.value.format}课（${days}），每次应扣 1 次，共 ${sessions.length} 次${alreadySettled ? `，其中 ${alreadySettled} 次已结算且不会重复扣` : ''}；账本剩余 ${balance.value.remaining} → ${expectedBalanceAfter.remaining} 次（已上 ${balance.value.attended} → ${expectedBalanceAfter.attended} 次${debt}）。`;
    const pending = createPendingActionService({ prisma: db, cipher: options.cipher, actionTokenSigner: options.signer,
      conversationOwner: { async getOwnedConversation(input) {
        const row = await db.conversation.findFirst({ where: { id: input.conversationId, teacherId: input.teacherId, status: 'active' } });
        return row ? ok({ id: row.id, status: row.status }) : err(notFound('会话不存在'));
      } } });
    const result = await pending.createPendingAction({ teacherId: options.teacherId, conversationId: options.conversationId,
      toolCallId, actionName: ACTION, target: { type: 'Student', id: student.id }, parameters,
      beforeSummary: `当前账本：已上 ${balance.value.attended} 次、剩余 ${balance.value.remaining} 次`, afterSummary: summary });
    if (!result.ok) return result;
    return ok({ pendingActionId: result.value.pendingAction.id, toolCallId: result.value.pendingAction.toolCallId, summary,
      status: result.value.pendingAction.status === 'consumed' ? 'already_saved' : 'pending_confirmation',
      saved: result.value.pendingAction.status === 'consumed' });
  });
}

export function createHistoricalCompletionExecutor(tx: Prisma.TransactionClient, cipher?: FieldCipher): ConfirmableActionExecutor {
  const schedules = createScheduleService({ getClient: async () => tx, cipher, insideTransaction: true });
  const lessons = createLessonService(tx);
  const changelog = createChangelogService(tx, cipher);
  const ledger = createLessonLedgerService({ getClient: async () => tx, cipher });
  const completion = createScheduleCompleteUseCaseWithServices({ transaction: async work => work({ scheduling: schedules, lessons, changelog }) });
  return { async execute(input) {
    const parsed = candidateFromStored(input.parameters);
    if (!parsed.ok) return parsed;
    const candidate = parsed.value;
    if (input.target.type !== 'Student' || input.target.id !== candidate.studentId) return invalid('历史完课学生引用不匹配');
    const student = await tx.student.findFirst({ where: { id: candidate.studentId, teacherId: input.teacherId }, select: { id: true, name: true, updatedAtTs: true } });
    if (!student) return err(notFound('学生不存在'));
    if (student.updatedAtTs.toISOString() !== candidate.expectedStudentUpdatedAt) return err(versionConflict());
    const revision = await advanceStudentLedgerRevision(tx, input.teacherId, student.id);
    if (!revision.ok) return revision;
    const currentBalance = await ledger.calculateBalance({ teacherId: input.teacherId, studentId: student.id });
    if (!currentBalance.ok) return currentBalance;
    if (!sameBalance(currentBalance.value, candidate.expectedBalance)) return err(versionConflict());

    for (const item of candidate.sessions) {
      const current = await scheduleSnapshot(tx, input.teacherId, student.id, new Date(item.scheduledStart), new Date(item.scheduledEnd), candidate.format);
      if (!current.ok) return current;
      if (JSON.stringify(current.value) !== JSON.stringify(item.snapshot)) return err(versionConflict());
    }

    const references: Array<{ type: 'Student' | 'Schedule'; id: string }> = [{ type: 'Student', id: student.id }];
    for (const [index, item] of candidate.sessions.entries()) {
      const balanceBefore = await ledger.calculateBalance({ teacherId: input.teacherId, studentId: student.id });
      if (!balanceBefore.ok) return balanceBefore;
      let scheduleId = item.snapshot?.scheduleId;
      if (!scheduleId) {
        const created = await schedules.createSchedule({ teacherId: input.teacherId,
          clientRequestId: `agent-confirmed:${input.pendingActionId}:${index}`, type: 'lesson', participantIds: [student.id],
          classFormat: candidate.format === '小班' ? 'small_group' : 'one_to_one', location: candidate.location,
          operationalNote: candidate.note || undefined, scheduledStart: new Date(item.scheduledStart), scheduledEnd: new Date(item.scheduledEnd),
          sourceInput: input.importSource === 'excel' ? 'Excel 导入历史完课' : input.executionSource === 'agent-autosave' ? 'AI 按教师指令补录历史完课' : 'AI 确认补录历史完课' });
        if (!created.ok) return created;
        scheduleId = created.value.schedule.id;
      }
      let lessonId = item.snapshot?.lessonId;
      if (item.snapshot?.status !== 'completed') {
        const completed = await runWithAutomaticChangelogSuppressed(() => completion.completeSchedule({
          teacherId: input.teacherId, scheduleId: scheduleId!, lessonStatus: 'attended',
        }));
        if (!completed.ok) return completed;
        lessonId = completed.value.lesson.id;
      }
      if (!lessonId) return invalid('完课记录写入失败');
      const deduction = await ledger.recordAttendanceDeduction({ teacherId: input.teacherId, lessonId });
      if (!deduction.ok) return deduction;
      if (!deduction.value) return invalid('出勤课次未产生扣课流水');
      const balanceAfter = await ledger.calculateBalance({ teacherId: input.teacherId, studentId: student.id });
      if (!balanceAfter.ok) return balanceAfter;
      if (!item.snapshot?.deductionEntryId) {
        await tx.scheduleCompletionSnapshot.create({ data: { teacherId: input.teacherId, scheduleId, studentId: student.id,
          lessonId, lessonLedgerEntryId: deduction.value.id, balanceBefore: balanceBefore.value.remaining,
          balanceAfter: balanceAfter.value.remaining } });
      }
      references.push({ type: 'Schedule', id: scheduleId });
    }
    const finalBalance = await ledger.calculateBalance({ teacherId: input.teacherId, studentId: student.id });
    if (!finalBalance.ok) return finalBalance;
    if (!sameBalance(finalBalance.value, candidate.expectedBalanceAfter)) return err(versionConflict());
    const debt = finalBalance.value.remaining < 0 ? `（欠 ${-finalBalance.value.remaining} 次课时）` : '';
    return ok({ summary: `已为${decryptFieldValue(cipher, student.name)}补录 ${candidate.sessions.length} 次完课并结算，每次扣 1 次；账本已上 ${finalBalance.value.attended} 次，剩余 ${finalBalance.value.remaining} 次${debt}。`, references });
  } };
}
