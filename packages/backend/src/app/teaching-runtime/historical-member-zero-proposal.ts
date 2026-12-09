import { MAX_HISTORY_SESSIONS } from './teaching-batch-limits.js';
import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { err, notFound, ok, validationError, versionConflict, type CommonError, type Result } from '@teacher-platform/contracts';
import { createPendingActionService, type ActionTokenSigner, type PendingActionData } from '../../features/pending-action/index.js';
import { createStudentService } from '../../features/students/index.js';
import { createScheduleService } from '../../features/scheduling/index.js';
import { createLessonLedgerService, type LessonLedgerBalance } from '../../features/payments/index.js';
import { createChangelogService } from '../../shared/changelog/index.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import type { FieldCipher } from '../../shared/field-encryption/index.js';
import { decryptJsonFieldValue } from '../../shared/field-encryption/index.js';
import type { ToolRegistry } from '../../shared/tool-registry/types.js';
import type { ConfirmableActionExecutionResult, ConfirmableActionExecutor } from '../confirmation/types.js';

const ACTION = 'lessons.backfillMemberZero' as const;
const TOOL = 'lessons.backfillMemberZero.prepare';
const invalid = (message: string) => err(validationError(message, 'parameters'));
type Db = PrismaClient | Prisma.TransactionClient;
type Session = { day: string; start: string; end: string; scheduledStart: string; scheduledEnd: string };
type CourseSnapshot = { id: string; updatedAt: string; participants: string[] } | null;
type Candidate = {
  studentName: string; studentGrade: string; anchorStudentId: string;
  anchorUpdatedAt: string; anchorBalance: LessonLedgerBalance;
  sessions: Array<Session & { snapshot: CourseSnapshot }>;
  location: string; note: string; deductionPerSession: 0;
};
interface Options {
  getClient: () => Promise<PrismaClient>; teacherId: string; conversationId: string;
  signer: ActionTokenSigner; cipher: FieldCipher;
}
const plain = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
function validDay(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(value)
    && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}
const validTime = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value);
function sameBalance(a: LessonLedgerBalance, b: LessonLedgerBalance): boolean {
  return a.purchased === b.purchased && a.attended === b.attended
    && a.adjustments === b.adjustments && a.remaining === b.remaining;
}
function sameCourseSnapshot(a: CourseSnapshot, b: CourseSnapshot): boolean {
  if (a === null || b === null) return a === b;
  return a.id === b.id && a.updatedAt === b.updatedAt
    && a.participants.length === b.participants.length
    && a.participants.every((id, index) => id === b.participants[index]);
}
function parseRequest(raw: unknown, now: Date): Result<{
  studentName: string; studentGrade: string; anchorStudentId: string;
  sessions: Session[]; location: string; note: string; deductionPerSession: 0;
}, CommonError> {
  if (!plain(raw) || Object.keys(raw).some(key => ![
    'studentName', 'studentGrade', 'anchorStudentId', 'sessions', 'location', 'note', 'deductionPerSession',
  ].includes(key))) return invalid('小班补录包含不支持的字段');
  if (typeof raw.studentName !== 'string' || !raw.studentName.trim() || raw.studentName.length > 100
    || typeof raw.studentGrade !== 'string' || !raw.studentGrade.trim() || raw.studentGrade.length > 50) {
    return invalid('请明确新学生姓名和年级');
  }
  if (typeof raw.anchorStudentId !== 'string' || !raw.anchorStudentId.trim() || raw.anchorStudentId.length > 128) {
    return invalid('请先查询已有小班学生');
  }
  if (raw.deductionPerSession !== 0) return invalid('本次必须明确每节零扣课');
  if (raw.location !== undefined && (typeof raw.location !== 'string' || raw.location.length > 200)) return invalid('上课地点无效');
  if (raw.note !== undefined && (typeof raw.note !== 'string' || raw.note.length > 1000)) return invalid('课程备注无效');
  if (!Array.isArray(raw.sessions) || raw.sessions.length < 1 || raw.sessions.length > MAX_HISTORY_SESSIONS) return invalid(`请提供 1 至 ${MAX_HISTORY_SESSIONS} 次历史小班课`);
  const sessions: Session[] = [];
  const seen = new Set<string>();
  for (const item of raw.sessions) {
    if (!plain(item) || Object.keys(item).some(key => !['day', 'start', 'end'].includes(key))
      || !validDay(item.day) || !validTime(item.start) || !validTime(item.end) || item.end <= item.start) {
      return invalid('请逐次提供有效的北京时间日期、开始和结束时间');
    }
    const scheduledStart = new Date(`${item.day}T${item.start}:00+08:00`);
    const scheduledEnd = new Date(`${item.day}T${item.end}:00+08:00`);
    if (scheduledEnd > now) return invalid('只能补录已经结束的小班课');
    const key = `${scheduledStart.toISOString()}|${scheduledEnd.toISOString()}`;
    if (seen.has(key)) return invalid('小班课次不能重复');
    seen.add(key);
    sessions.push({ day: item.day, start: item.start, end: item.end,
      scheduledStart: scheduledStart.toISOString(), scheduledEnd: scheduledEnd.toISOString() });
  }
  return ok({ studentName: raw.studentName.trim(), studentGrade: raw.studentGrade.trim(),
    anchorStudentId: raw.anchorStudentId.trim(), sessions,
    location: typeof raw.location === 'string' && raw.location.trim() ? raw.location.trim() : '待补充',
    note: typeof raw.note === 'string' ? raw.note.trim() : '', deductionPerSession: 0 });
}
async function courseSnapshot(db: Db, teacherId: string, anchorStudentId: string, session: Session):
  Promise<Result<CourseSnapshot, CommonError>> {
  const rows = await db.schedule.findMany({ where: { teacherId, type: 'lesson',
    scheduledStartTs: new Date(session.scheduledStart), scheduledEndTs: new Date(session.scheduledEnd) },
    include: { participants: { select: { studentId: true } } } });
  if (rows.length > 1) return invalid('同一时段有多条课程，请先核对');
  const row = rows[0];
  if (!row) return ok(null);
  const participants = [...new Set(row.participants.length
    ? row.participants.map(participant => participant.studentId)
    : row.studentId ? [row.studentId] : [])].sort();
  if (row.status !== 'completed' || row.classFormat !== 'small_group' || !participants.includes(anchorStudentId)) {
    return invalid('已有课程不是该学生的已完成小班，请先核对');
  }
  return ok({ id: row.id, updatedAt: row.updatedAtTs.toISOString(), participants });
}
function storedCandidate(raw: unknown): Result<Candidate, CommonError> {
  if (!plain(raw) || Object.keys(raw).some(key => key !== 'candidate') || !plain(raw.candidate)) return invalid('确认快照无效');
  const c = raw.candidate;
  if (typeof c.studentName !== 'string' || !c.studentName.trim() || typeof c.studentGrade !== 'string'
    || !c.studentGrade.trim() || typeof c.anchorStudentId !== 'string' || typeof c.anchorUpdatedAt !== 'string'
    || !plain(c.anchorBalance) || !Array.isArray(c.sessions) || !c.sessions.length || c.sessions.length > MAX_HISTORY_SESSIONS
    || typeof c.location !== 'string' || typeof c.note !== 'string' || c.deductionPerSession !== 0) return invalid('确认快照无效');
  for (const session of c.sessions) {
    if (!plain(session) || !validDay(session.day) || !validTime(session.start) || !validTime(session.end)
      || typeof session.scheduledStart !== 'string' || typeof session.scheduledEnd !== 'string'
      || !(session.snapshot === null || plain(session.snapshot))) return invalid('确认快照无效');
    if (session.snapshot && (typeof session.snapshot.id !== 'string'
      || typeof session.snapshot.updatedAt !== 'string'
      || !Array.isArray(session.snapshot.participants)
      || !session.snapshot.participants.every((id: unknown) => typeof id === 'string'))) return invalid('确认快照无效');
  }
  return ok(c as unknown as Candidate);
}

export function registerHistoricalMemberZeroProposal(registry: ToolRegistry, options: Options): void {
  registry.register({ name: TOOL, sideEffect: 'create',
    description: `准备一张建档、补缺失历史小班、加入已有已完成小班并记录新学生出勤的确认卡。仅用于明确每节零扣课；确认前不写入，确认后两名学生账本不变。单批最多 ${MAX_HISTORY_SESSIONS} 堂。`,
    parameters: { type: 'object', additionalProperties: false, properties: {
      studentName: { type: 'string', description: '需要建档的新学生姓名' },
      studentGrade: { type: 'string', description: '新学生年级' },
      anchorStudentId: { type: 'string', description: '已有小班学生 ID，必须来自 students.list/get' },
      sessions: { type: 'array', minItems: 1, maxItems: MAX_HISTORY_SESSIONS, items: { type: 'object', additionalProperties: false,
        properties: { day: { type: 'string', description: '北京时间 YYYY-MM-DD' },
          start: { type: 'string', description: 'HH:mm' }, end: { type: 'string', description: 'HH:mm' } },
        required: ['day', 'start', 'end'] } },
      location: { type: 'string' }, note: { type: 'string' },
      deductionPerSession: { type: 'integer', enum: [0], description: '明确每节零扣课' },
    }, required: ['studentName', 'studentGrade', 'anchorStudentId', 'sessions', 'deductionPerSession'] },
  }, async (args, context) => {
    if (context.teacherId !== options.teacherId) return err(notFound('会话不存在'));
    const db = await options.getClient();
    const now = await createDatabaseTrustedClock(db).now();
    if (!now.ok) return now;
    const request = parseRequest(args, now.value);
    if (!request.ok) return request;
    const anchor = await db.student.findFirst({ where: { teacherId: options.teacherId,
      id: request.value.anchorStudentId }, select: { id: true, name: true, updatedAtTs: true } });
    if (!anchor) return err(notFound('已有小班学生不存在'));
    const ledger = createLessonLedgerService({ getClient: async () => db, cipher: options.cipher });
    const anchorBalance = await ledger.calculateBalance({ teacherId: options.teacherId, studentId: anchor.id });
    if (!anchorBalance.ok) return anchorBalance;
    const existingStudent = await db.student.findMany({ where: { teacherId: options.teacherId,
      name: request.value.studentName, grade: request.value.studentGrade }, select: { id: true } });
    if (existingStudent.length) {
      if (existingStudent.length !== 1) return invalid('已有同名同年级学生，请先核对身份');
      const student = existingStudent[0]!;
      const saved = await Promise.all(request.value.sessions.map(async session => {
        const snapshot = await courseSnapshot(db, options.teacherId, anchor.id, session);
        if (!snapshot.ok || !snapshot.value?.participants.includes(student.id)) return false;
        const lesson = await db.lesson.findFirst({ where: { teacherId: options.teacherId,
          scheduleId: snapshot.value.id, studentId: student.id, status: 'attended', billingExempt: true },
          include: { lessonLedgerEntries: true } });
        return Boolean(lesson && lesson.lessonLedgerEntries.length === 0);
      }));
      if (saved.every(Boolean)) return ok({ status: 'already_saved', saved: true,
        summary: `${request.value.studentName}已建档并有这 ${saved.length} 次小班出勤；本次未重复写入或扣课。` });
      return invalid('已有同名同年级学生，请先在学生页核对身份，不自动合并');
    }
    const sessions: Candidate['sessions'] = [];
    for (const session of request.value.sessions) {
      const snapshot = await courseSnapshot(db, options.teacherId, anchor.id, session);
      if (!snapshot.ok) return snapshot;
      sessions.push({ ...session, snapshot: snapshot.value });
    }
    const candidate: Candidate = { ...request.value, anchorUpdatedAt: anchor.updatedAtTs.toISOString(),
      anchorBalance: anchorBalance.value, sessions };
    const parameters = { candidate };
    const key = `member-zero:${createHash('sha256').update(JSON.stringify([
      options.teacherId, options.conversationId, ACTION, parameters,
    ])).digest('hex')}`;
    const previous = await db.pendingAction.findMany({ where: { teacherId: options.teacherId,
      conversationId: options.conversationId, toolCallId: { startsWith: key } }, orderBy: { createdAtTs: 'desc' } });
    const reusable = previous.find(row => row.status === 'consumed' || row.status === 'executing'
      || row.status === 'pending' && row.expiresAtTs > now.value);
    const toolCallId = reusable?.toolCallId ?? `${key}:${previous.length}`;
    const missing = sessions.filter(session => !session.snapshot).length;
    const days = sessions.map(session => `${session.day} ${session.start}–${session.end}`).join('、');
    const summary = `${request.value.studentName}（${request.value.studentGrade}）：建档，补录 ${sessions.length} 次历史小班出勤（${days}）；其中新建缺失课程 ${missing} 次，加入已有已完成小班 ${sessions.length - missing} 次。每节扣课 0 次；${anchor.name}原有出勤和账本（已上 ${anchorBalance.value.attended}、剩余 ${anchorBalance.value.remaining}）均保持不变；新学生账本为 0/0/0。一次确认后整批保存。`;
    const pending = createPendingActionService({ prisma: db, cipher: options.cipher,
      actionTokenSigner: options.signer, conversationOwner: { async getOwnedConversation(input) {
        const row = await db.conversation.findFirst({ where: { id: input.conversationId,
          teacherId: input.teacherId, status: 'active' } });
        return row ? ok({ id: row.id, status: row.status }) : err(notFound('会话不存在'));
      } } });
    const result = await pending.createPendingAction({ teacherId: options.teacherId,
      conversationId: options.conversationId, toolCallId, actionName: ACTION,
      target: { type: 'Student', id: key }, parameters,
      beforeSummary: `${anchor.name}账本剩余 ${anchorBalance.value.remaining}；新学生尚未建档`,
      afterSummary: summary });
    if (!result.ok) return result;
    return ok({ pendingActionId: result.value.pendingAction.id, toolCallId: result.value.pendingAction.toolCallId, summary,
      status: result.value.pendingAction.status === 'consumed' ? 'already_saved' : 'pending_confirmation',
      saved: result.value.pendingAction.status === 'consumed' });
  });
}

export function createHistoricalMemberZeroExecutor(tx: Prisma.TransactionClient, cipher?: FieldCipher): ConfirmableActionExecutor {
  const schedules = createScheduleService({ getClient: async () => tx, cipher, insideTransaction: true });
  const students = createStudentService({ getClient: async () => tx });
  const ledger = createLessonLedgerService({ getClient: async () => tx, cipher });
  return { async execute(input) {
    const parsed = storedCandidate(input.parameters);
    if (!parsed.ok) return parsed;
    const c = parsed.value;
    if (input.target.type !== 'Student' || !input.target.id.startsWith('member-zero:')) return invalid('确认学生引用不匹配');
    const anchor = await tx.student.findFirst({ where: { teacherId: input.teacherId,
      id: c.anchorStudentId }, select: { id: true, name: true, updatedAtTs: true } });
    if (!anchor) return err(notFound('已有小班学生不存在'));
    if (anchor.updatedAtTs.toISOString() !== c.anchorUpdatedAt) return err(versionConflict());
    const before = await ledger.calculateBalance({ teacherId: input.teacherId, studentId: anchor.id });
    if (!before.ok) return before;
    if (!sameBalance(before.value, c.anchorBalance)) return err(versionConflict());
    if (await tx.student.count({ where: { teacherId: input.teacherId,
      name: c.studentName, grade: c.studentGrade } })) return err(versionConflict());
    for (const session of c.sessions) {
      const current = await courseSnapshot(tx, input.teacherId, anchor.id, session);
      if (!current.ok) return current;
      if (!sameCourseSnapshot(current.value, session.snapshot)) return err(versionConflict());
    }
    const writeTime = await createDatabaseTrustedClock(tx).now();
    if (!writeTime.ok) return writeTime;
    const created = await students.createStudent({ teacherId: input.teacherId,
      name: c.studentName, grade: c.studentGrade });
    if (!created.ok) return created;
    const studentId = created.value.id;
    const references: Array<{ type: 'Student' | 'Schedule'; id: string }> = [{ type: 'Student', id: studentId }];
    for (const [index, session] of c.sessions.entries()) {
      let scheduleId = session.snapshot?.id;
      if (!scheduleId) {
        const saved = await schedules.createSchedule({ teacherId: input.teacherId,
          clientRequestId: `agent-confirmed:${input.pendingActionId}:${index}`, type: 'lesson',
          participantIds: [anchor.id, studentId], classFormat: 'small_group',
          location: c.location, operationalNote: c.note || undefined,
          scheduledStart: new Date(session.scheduledStart), scheduledEnd: new Date(session.scheduledEnd),
          sourceInput: input.executionSource === 'agent-autosave' ? 'AI 按教师指令补录历史小班，零扣课' : 'AI 确认补录历史小班，零扣课' });
        if (!saved.ok) return saved;
        scheduleId = saved.value.schedule.id;
        await tx.schedule.update({ where: { id: scheduleId }, data: { status: 'completed' } });
      } else {
        // Legacy schedules can carry only Schedule.studentId. Materialize the
        // original member before adding the new one so reads never hide them.
        if (await tx.scheduleParticipant.count({ where: { teacherId: input.teacherId, scheduleId } }) === 0) {
          await tx.scheduleParticipant.create({ data: { teacherId: input.teacherId,
            scheduleId, studentId: anchor.id } });
        }
        await tx.scheduleParticipant.create({ data: { teacherId: input.teacherId, scheduleId, studentId } });
        await tx.schedule.update({ where: { id: scheduleId }, data: { updatedAtTs: writeTime.value } });
      }
      await tx.lesson.create({ data: { teacherId: input.teacherId, studentId, scheduleId,
        dateTs: new Date(session.scheduledStart), status: 'attended', billingExempt: true } });
      references.push({ type: 'Schedule', id: scheduleId });
    }
    const targetBalance = await ledger.calculateBalance({ teacherId: input.teacherId, studentId });
    const anchorAfter = await ledger.calculateBalance({ teacherId: input.teacherId, studentId: anchor.id });
    if (!targetBalance.ok) return targetBalance;
    if (!anchorAfter.ok) return anchorAfter;
    if (!sameBalance(anchorAfter.value, c.anchorBalance)
      || !sameBalance(targetBalance.value, { purchased: 0, attended: 0, adjustments: 0, remaining: 0 })) {
      return err(versionConflict());
    }
    const audited = await createChangelogService(tx, cipher).recordChange({ teacherId: input.teacherId,
      module: 'teaching-runtime', action: 'create', targetType: 'Student', targetId: studentId,
      before: null, after: { pendingActionId: input.pendingActionId, studentName: c.studentName, studentGrade: c.studentGrade,
        sessions: references.filter(ref => ref.type === 'Schedule').map(ref => ref.id),
        deductionPerSession: 0, anchorStudentId: anchor.id }, source: input.executionSource ?? 'agent-confirmed' });
    if (!audited.ok) return audited;
    const readback = await tx.lesson.findMany({ where: { teacherId: input.teacherId, studentId,
      scheduleId: { in: references.filter(ref => ref.type === 'Schedule').map(ref => ref.id) }, status: 'attended' } });
    if (readback.length !== c.sessions.length) return err(versionConflict());
    return ok({ summary: `已为${c.studentName}建档并记录 ${readback.length} 次小班出勤；每节扣课 0 次。新学生账本已上 0、剩余 0；${anchor.name}账本已上 ${anchorAfter.value.attended}、剩余 ${anchorAfter.value.remaining}，均未改变。`,
      references });
  } };
}

/** A consumed confirmation can be safely replayed from committed records. */
export async function readHistoricalMemberZeroReceipt(tx: Prisma.TransactionClient, action: PendingActionData,
  cipher?: FieldCipher): Promise<ConfirmableActionExecutionResult | null> {
  const parsed = storedCandidate(action.parameters);
  if (!parsed.ok || action.actionName !== ACTION || action.targetType !== 'Student') return null;
  const c = parsed.value;
  const students = await tx.student.findMany({ where: { teacherId: action.teacherId,
    name: c.studentName, grade: c.studentGrade }, select: { id: true } });
  if (students.length !== 1) return null;
  const studentId = students[0]!.id;
  const audit = await tx.changeLog.findFirst({ where: { teacherId: action.teacherId,
    module: 'teaching-runtime', action: 'create', targetType: 'Student', targetId: studentId,
    source: { in: ['agent-confirmed', 'agent-autosave'] } }, orderBy: { createdAtTs: 'desc' } });
  if (!audit || !plain(decryptJsonFieldValue(cipher, audit.after))
    || (decryptJsonFieldValue(cipher, audit.after) as Record<string, unknown>).pendingActionId !== action.id) return null;
  const references: ConfirmableActionExecutionResult['references'] = [{ type: 'Student', id: studentId }];
  for (const [index, session] of c.sessions.entries()) {
    const schedule = session.snapshot
      ? await tx.schedule.findFirst({ where: { id: session.snapshot.id, teacherId: action.teacherId } })
      : await tx.schedule.findFirst({ where: { teacherId: action.teacherId,
        clientRequestId: `agent-confirmed:${action.id}:${index}` } });
    if (!schedule || schedule.status !== 'completed') return null;
    const [member, lesson] = await Promise.all([
      tx.scheduleParticipant.findFirst({ where: { teacherId: action.teacherId,
        scheduleId: schedule.id, studentId } }),
      tx.lesson.findFirst({ where: { teacherId: action.teacherId, scheduleId: schedule.id,
        studentId, status: 'attended', billingExempt: true }, include: { lessonLedgerEntries: true } }),
    ]);
    if (!member || !lesson || lesson.lessonLedgerEntries.length) return null;
    references.push({ type: 'Schedule', id: schedule.id });
  }
  return { summary: `已为${c.studentName}建档并记录 ${c.sessions.length} 次小班出勤；每节扣课 0 次。确认时原学生账本已上 ${c.anchorBalance.attended}、剩余 ${c.anchorBalance.remaining}，未因本次操作改变。`, references };
}
