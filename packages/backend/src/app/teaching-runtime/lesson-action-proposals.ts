import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { err, notFound, ok, validationError, versionConflict } from '@teacher-platform/contracts';
import { createPendingActionService, type ActionTokenSigner } from '../../features/pending-action/index.js';
import { createLessonLedgerService } from '../../features/payments/index.js';
import { createScheduleService } from '../../features/scheduling/index.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import type { FieldCipher } from '../../shared/field-encryption/index.js';
import type { ToolRegistry } from '../../shared/tool-registry/types.js';

const ACTION = 'scheduling.complete' as const;
const TOOL = 'lessons.complete.prepare';
const MAX_LEDGER_UNITS = 2_147_483_647;

interface Options {
  getClient: () => Promise<PrismaClient>;
  teacherId: string;
  conversationId: string;
  signer: ActionTokenSigner;
  cipher: FieldCipher;
}

interface AttendanceRequest {
  studentId: string;
  status: 'attended' | 'absent';
  deductionUnits: number;
}

function plain(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseRequest(value: unknown): AttendanceRequest[] | null {
  if (!plain(value) || Object.keys(value).some(key => key !== 'scheduleId' && key !== 'attendance')
    || typeof value.scheduleId !== 'string' || !value.scheduleId.trim() || value.scheduleId.length > 128
    || !Array.isArray(value.attendance) || value.attendance.length < 1 || value.attendance.length > 100) return null;
  const items: AttendanceRequest[] = [];
  const seen = new Set<string>();
  for (const raw of value.attendance) {
    if (!plain(raw) || Object.keys(raw).some(key => !['studentId', 'status', 'deductionUnits'].includes(key))
      || typeof raw.studentId !== 'string' || !raw.studentId.trim() || raw.studentId.length > 128 || seen.has(raw.studentId)
      || (raw.status !== 'attended' && raw.status !== 'absent')
      || !Number.isSafeInteger(raw.deductionUnits) || (raw.deductionUnits as number) < 0 || (raw.deductionUnits as number) > MAX_LEDGER_UNITS
      || (raw.status === 'absent' && raw.deductionUnits !== 0)) return null;
    seen.add(raw.studentId);
    items.push({ studentId: raw.studentId, status: raw.status, deductionUnits: raw.deductionUnits as number });
  }
  return items;
}

function scheduleWhen(start: Date, end: Date): string {
  const date = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium' }).format(start);
  const time = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return `${date} ${time.format(start)}–${time.format(end)}（北京时间）`;
}

function studentRows(schedule: { participantIds: string[] }, attendance: AttendanceRequest[], names: Map<string, string>, balances: Map<string, number>) {
  return schedule.participantIds.map(studentId => {
    const item = attendance.find(candidate => candidate.studentId === studentId)!;
    const before = balances.get(studentId)!;
    return `${names.get(studentId) ?? '学生'}${item.status === 'attended' ? '出勤' : '缺勤'}，本次扣 ${item.deductionUnits} 次，余额 ${before}→${before - item.deductionUnits}`;
  });
}

/** Creates one immutable, server-snapshotted proposal; it never writes course or ledger data. */
export function registerLessonActionProposals(registry: ToolRegistry, options: Options): void {
  registry.register({
    name: TOOL,
    sideEffect: 'create',
    description: '为一节现有课程准备完课确认卡；必须逐人给出出勤状态和本次明确扣课数，余额与课表版本由平台读取，确认前不写入',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        scheduleId: { type: 'string' },
        attendance: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', additionalProperties: false,
          properties: { studentId: { type: 'string' }, status: { type: 'string', enum: ['attended', 'absent'] },
            deductionUnits: { type: 'integer', minimum: 0, maximum: MAX_LEDGER_UNITS } },
          required: ['studentId', 'status', 'deductionUnits'] } },
      }, required: ['scheduleId', 'attendance'],
    },
  }, async (args, context) => {
    if (context.teacherId !== options.teacherId) return err(notFound('会话不存在'));
    const input = parseRequest(args);
    if (!input) return err(validationError('请提供课程编号，以及每位参与学生的出勤状态和本次明确扣课数', 'attendance'));
    const scheduleId = (args as Record<string, unknown>).scheduleId as string;
    const db = await options.getClient();
    const schedules = createScheduleService({ getClient: async () => db, cipher: options.cipher });
    const scheduleResult = await schedules.getOwnedSchedule({ teacherId: options.teacherId, scheduleId });
    if (!scheduleResult.ok) return scheduleResult;
    const schedule = scheduleResult.value;
    if (schedule.type !== 'lesson' || schedule.participantIds.length === 0) {
      return err(validationError('只有包含参与学生的待完课课程可以准备完课确认', 'scheduleId'));
    }
    if (schedule.participantIds.length !== input.length
      || new Set(input.map(item => item.studentId)).size !== schedule.participantIds.length
      || schedule.participantIds.some(id => !input.some(item => item.studentId === id))) {
      return err(validationError('出勤名单必须与当前课程的全部参与学生完全一致', 'attendance'));
    }
    if (schedule.status === 'completed') {
      const lessons = await db.lesson.findMany({ where: { teacherId: options.teacherId, scheduleId },
        include: { lessonLedgerEntries: { where: { entryType: { in: ['attendance_deduction', 'attendance_reversal'] } }, select: { lessonDelta: true } } } });
      const byStudent = new Map(lessons.map(lesson => [lesson.studentId, lesson]));
      if (lessons.length !== schedule.participantIds.length || schedule.participantIds.some(id => !byStudent.has(id))) {
        return err(validationError('该课程已有不完整的完课记录，请先在课时核对中处理', 'scheduleId'));
      }
      for (const item of input) {
        const lesson = byStudent.get(item.studentId)!;
        const netDeduction = lesson.lessonLedgerEntries.reduce((sum, entry) => sum + entry.lessonDelta, 0);
        if (lesson.status !== item.status || netDeduction !== -item.deductionUnits
          || lesson.billingExempt !== (item.status === 'attended' && item.deductionUnits === 0)) {
          return err(validationError('该课程已完课，但出勤或扣课与本次不同；请先核对课程详情', 'scheduleId'));
        }
      }
      const names = await db.student.findMany({ where: { teacherId: options.teacherId, id: { in: schedule.participantIds } },
        select: { id: true, name: true } });
      if (names.length !== schedule.participantIds.length) return err(notFound('课程参与学生不存在'));
      const nameById = new Map(names.map(student => [student.id, student.name]));
      const ledger = createLessonLedgerService({ getClient: async () => db, cipher: options.cipher });
      const rows: string[] = [];
      for (const item of input) {
        const balance = await ledger.calculateBalance({ teacherId: options.teacherId, studentId: item.studentId });
        if (!balance.ok) return balance;
        rows.push(`${nameById.get(item.studentId)}${item.status === 'attended' ? '出勤' : '缺勤'}，本次扣 ${item.deductionUnits} 次，当前余额 ${balance.value.remaining}`);
      }
      return ok({ status: 'already_saved', saved: true,
        summary: `这节课已有相同完课和账本记录 ${scheduleWhen(schedule.scheduledStart, schedule.scheduledEnd)}；${rows.join('；')}。未重复写入。` });
    }
    if (!['planned', 'extra'].includes(schedule.status)) return err(validationError('只有待完课课程可以准备完课确认', 'scheduleId'));
    const existingLessons = await db.lesson.findMany({ where: { teacherId: options.teacherId, scheduleId }, select: { id: true } });
    if (existingLessons.length > 0) return err(versionConflict());

    const students = await db.student.findMany({
      where: { teacherId: options.teacherId, id: { in: schedule.participantIds } }, select: { id: true, name: true },
    });
    if (students.length !== schedule.participantIds.length) return err(notFound('课程参与学生不存在'));
    const names = new Map(students.map(student => [student.id, student.name]));
    const ledger = createLessonLedgerService({ getClient: async () => db, cipher: options.cipher });
    const balances = new Map<string, number>();
    const orderedAttendance = schedule.participantIds.map(id => input.find(item => item.studentId === id)!);
    for (const item of orderedAttendance) {
      const balance = await ledger.calculateBalance({ teacherId: options.teacherId, studentId: item.studentId });
      if (!balance.ok) return balance;
      if (item.deductionUnits > balance.value.remaining) {
        return err(validationError(`${names.get(item.studentId)}当前剩余 ${balance.value.remaining} 次，本次拟扣 ${item.deductionUnits} 次，余额不足`, 'deductionUnits'));
      }
      balances.set(item.studentId, balance.value.remaining);
    }
    const clockResult = await createDatabaseTrustedClock(db).now();
    if (!clockResult.ok) return clockResult;
    const now = clockResult.value;
    if (!(now instanceof Date) || Number.isNaN(now.getTime())) return err(validationError('可信时间无效，请稍后重试'));

    const attendance = orderedAttendance.map(item => ({ ...item, expectedBalance: balances.get(item.studentId)! }));
    const parameters = {
      scheduleId,
      expectedScheduleUpdatedAt: schedule.updatedAt.toISOString(),
      participantIds: [...schedule.participantIds],
      attendance,
    };
    const candidateKey = `proposal:${createHash('sha256').update(JSON.stringify([options.teacherId, options.conversationId, ACTION, parameters])).digest('hex')}`;
    const previous = await db.pendingAction.findMany({ where: {
      teacherId: options.teacherId, conversationId: options.conversationId, toolCallId: { startsWith: candidateKey },
    }, orderBy: { createdAtTs: 'desc' }, select: { toolCallId: true, status: true, expiresAtTs: true } });
    const reusable = previous.find(row => row.status === 'consumed' || row.status === 'executing'
      || (row.status === 'pending' && row.expiresAtTs > now));
    const toolCallId = reusable?.toolCallId ?? `${candidateKey}:${previous.length}`;
    const summary = `完课 ${scheduleWhen(schedule.scheduledStart, schedule.scheduledEnd)}；${studentRows(schedule, input, names, balances).join('；')}`;
    if (summary.length > 1_000) return err(validationError('课程参与人较多，无法生成完整确认卡；请联系平台处理', 'attendance'));
    const pending = createPendingActionService({ prisma: db, cipher: options.cipher, actionTokenSigner: options.signer,
      conversationOwner: { async getOwnedConversation(owner) {
        const row = await db.conversation.findFirst({ where: { id: owner.conversationId, teacherId: owner.teacherId, status: 'active' } });
        return row ? ok({ id: row.id, status: row.status }) : err(notFound('会话不存在'));
      } },
    });
    const created = await pending.createPendingAction({
      teacherId: options.teacherId, conversationId: options.conversationId, toolCallId, actionName: ACTION,
      target: { type: 'Schedule', id: scheduleId }, parameters,
      beforeSummary: `待完课课程 ${scheduleWhen(schedule.scheduledStart, schedule.scheduledEnd)}；${schedule.participantIds.length} 位参与学生，出勤和课时账本尚未写入`,
      afterSummary: summary,
    });
    if (!created.ok) return created;
    return ok({ pendingActionId: created.value.pendingAction.id, toolCallId: created.value.pendingAction.toolCallId, summary,
      status: created.value.pendingAction.status === 'consumed' ? 'already_saved'
        : created.value.pendingAction.status === 'pending' ? 'pending_confirmation' : created.value.pendingAction.status,
      saved: created.value.pendingAction.status === 'consumed' });
  });
}
