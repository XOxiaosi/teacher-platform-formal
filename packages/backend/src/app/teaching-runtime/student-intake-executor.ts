import type { Prisma } from '@prisma/client';
import { err, notFound, ok, versionConflict } from '@teacher-platform/contracts';
import type { FieldCipher } from '../../shared/field-encryption/index.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import { createLessonLedgerService } from '../../features/payments/index.js';
import { createStudentProfileEditor } from '../../features/students/index.js';
import { createChangelogService } from '../../shared/changelog/index.js';
import { createUpdateStudentProfileUseCaseWithServices } from '../use-cases/update-student-profile/index.js';
import { createTeachingCreateExecutors } from '../confirmation/teaching-create-actions.js';
import { createPaymentsCreateActionExecutor } from '../confirmation/payments-create-action-executor.js';
import type { ConfirmableActionExecutor, ConfirmationObjectReference } from '../confirmation/types.js';
import { SchedulingCommandRollback } from '../../features/scheduling-commands/scheduling-command-service.js';
import { executeIntakeHistory } from './student-intake-history.js';
import { validateIntakeIdentities } from './student-intake-identity.js';
import { buildStudentIntakeSnapshot, intakeActualSessions } from './student-intake-snapshot.js';
import { intakeWeeklySchedules, invalidIntake, parseStudentIntake, plainIntake, studentIntakeIntent, validateStudentIntakeAuthorization, type StudentIntakeAuthorization } from './student-intake-parser.js';

/** Every dependency is transaction-bound; the central confirmation owns rollback and receipt. */
export function createStudentIntakeExecutor(tx: Prisma.TransactionClient, cipher?: FieldCipher): ConfirmableActionExecutor {
  return { async execute(input) {
    const p = input.parameters;
    if (!plainIntake(p) || Object.keys(p).some(k => !['request', 'snapshot', 'authorization'].includes(k))
      || !plainIntake(p.request) || !plainIntake(p.snapshot) || !plainIntake(p.authorization)
      || !Array.isArray(p.authorization.students) || !p.authorization.students.every(s => plainIntake(s) && Object.keys(s).every(k => ['name', 'grade', 'studentId', 'unitPriceCents'].includes(k)) && typeof s.name === 'string' && typeof s.grade === 'string' && (s.studentId === undefined || typeof s.studentId === 'string') && (s.unitPriceCents === undefined || Number.isSafeInteger(s.unitPriceCents) && (s.unitPriceCents as number) >= 0))
      || !Array.isArray(p.authorization.writes) || !p.authorization.writes.every(s => typeof s === 'string')
      || !Array.isArray(p.request.historySessions) || !p.request.historySessions.every(s => plainIntake(s) && Array.isArray(s.attendances) && s.attendances.every(plainIntake))) return invalidIntake('复合确认快照无效');
    const requestRaw = p.request;
    const historyRows = requestRaw.historySessions as Array<Record<string, unknown>>;
    const clock = await createDatabaseTrustedClock(tx).now(); if (!clock.ok) return clock;
    const parsed = parseStudentIntake({ ...requestRaw, historySessions: historyRows.length ? historyRows.map(s => ({ ...s,
      attendances: (s.attendances as Array<Record<string, unknown>>).map(a => ({ studentKey: a.studentId, status: a.status, deductionUnits: a.deductionUnits })) })) : undefined }, clock.value);
    if (!parsed.ok) return parsed;
    const request = parsed.value;
    if (JSON.stringify(request) !== JSON.stringify(requestRaw)) return invalidIntake('复合请求不是规范化的确认快照');
    const authorized = validateStudentIntakeAuthorization(request, p.authorization as unknown as StudentIntakeAuthorization); if (!authorized.ok) return authorized;
    const identities = await validateIntakeIdentities(tx, input.teacherId, request, p.authorization as unknown as StudentIntakeAuthorization); if (!identities.ok) return identities;
    const pending = await tx.pendingAction.findFirst({ where: { id: input.pendingActionId, teacherId: input.teacherId, actionName: 'students.intake', status: 'executing' }, select: { conversationId: true } });
    if (!pending || input.target.type !== 'Student' || input.target.id !== studentIntakeIntent(input.teacherId, pending.conversationId, request)) return err(notFound('复合确认目标不一致'));
    const before = await buildStudentIntakeSnapshot(tx, input.teacherId, request, cipher, clock.value); if (!before.ok) return before;
    if (JSON.stringify(before.value) !== JSON.stringify(p.snapshot)) return err(versionConflict());
    const create = createTeachingCreateExecutors(tx, cipher);
    const payments = createPaymentsCreateActionExecutor({ tx, cipher });
    const profile = createUpdateStudentProfileUseCaseWithServices({
      transaction: work => work({ students: createStudentProfileEditor({ prisma: tx, trustedClock: createDatabaseTrustedClock(tx) }), changelog: createChangelogService(tx) }),
    });
    const ids = new Map<string, string>();
    const references: ConfirmationObjectReference[] = [];
    try {
      for (const s of request.students) {
        let id = before.value.students.find(row => row.key === s.key)!.id;
        if (!id) {
          const saved = await create['students.create'].execute({ ...input, target: { type: 'Student', id: `proposal:intake:${input.pendingActionId}:${s.key}` },
            parameters: { candidate: { name: s.name, grade: s.grade }, studentVersions: {} } });
          if (!saved.ok) return saved;
          id = saved.value.references.find(r => r.type === 'Student')?.id ?? null;
          if (!id) return invalidIntake('建档回执缺失');
        }
        ids.set(s.key, id); references.push({ type: 'Student', id });
      }
      for (const s of request.students) {
        if (s.unitPriceCents === undefined) continue;
        const state = before.value.students.find(row => row.key === s.key)!;
        if (state.unitPrice?.beforeCents === s.unitPriceCents) continue;
        const student = await tx.student.findFirst({ where: { teacherId: input.teacherId, id: ids.get(s.key)! }, select: { updatedAtTs: true } });
        if (!student) return err(notFound('学生不存在'));
        const saved = await profile.updateStudentProfile({ teacherId: input.teacherId, studentId: ids.get(s.key)!, expectedUpdatedAt: student.updatedAtTs.toISOString(),
          changes: { unitPriceCents: s.unitPriceCents }, source: input.executionSource ?? 'agent-confirmed' });
        if (!saved.ok) return saved;
      }
      for (const s of request.students) {
        if (!s.payment) continue;
        const snapshot = before.value.students.find(row => row.key === s.key)!;
        if (snapshot.paymentId) { references.push({ type: 'Payment', id: snapshot.paymentId }); continue; }
        const studentId = ids.get(s.key)!;
        const student = await tx.student.findFirst({ where: { teacherId: input.teacherId, id: studentId }, select: { updatedAtTs: true } });
        if (!student) return err(notFound('学生不存在'));
        const saved = await payments.execute({ ...input, pendingActionId: `${input.pendingActionId}:payment:${s.key}`, target: { type: 'Student', id: studentId },
          parameters: { studentId, amount: s.payment.amount, lessonCount: s.payment.units, paidAt: s.payment.paidAt, expectedUpdatedAt: student.updatedAtTs.toISOString() } });
        if (!saved.ok) return saved;
        references.push(...saved.value.references);
      }
      const weeklySchedules = intakeWeeklySchedules(request);
      for (const [index, w] of weeklySchedules.entries()) {
        const existingRule = request.weeklySchedules !== undefined ? before.value.rules?.[index] : before.value.rule;
        if (existingRule) references.push({ type: 'RecurrenceRule', id: existingRule.id });
        else {
          const participants = w.participants.map(k => ids.get(k)!);
          const owned = await tx.student.findMany({ where: { teacherId: input.teacherId, id: { in: participants } }, select: { id: true, updatedAtTs: true } });
          const saved = await create['scheduling.create'].execute({ ...input, target: { type: 'Schedule', id: `proposal:intake:${input.pendingActionId}:rule:${index}` },
            parameters: { candidate: { day: w.startDate, start: w.start, end: w.end, location: w.location, participants, format: w.format, note: request.note,
              recurrence: 'weekly', weekdays: w.weekdays, ...(w.endDate ? { endDate: w.endDate } : {}) }, studentVersions: Object.fromEntries(owned.map(s => [s.id, s.updatedAtTs.toISOString()])) } });
          if (!saved.ok) return saved;
          references.push(...saved.value.references);
        }
      }
      const o = request.onceSchedule;
      if (o) {
        if (before.value.once) references.push({ type: 'Schedule', id: before.value.once.id });
        else {
          const participants = o.participants.map(k => ids.get(k)!);
          const owned = await tx.student.findMany({ where: { teacherId: input.teacherId, id: { in: participants } }, select: { id: true, updatedAtTs: true } });
          const saved = await create['scheduling.create'].execute({ ...input, target: { type: 'Schedule', id: `proposal:intake:${input.pendingActionId}:once` },
            parameters: { candidate: { ...o, participants, note: request.note, recurrence: 'once' }, studentVersions: Object.fromEntries(owned.map(s => [s.id, s.updatedAtTs.toISOString()])) } });
          if (!saved.ok) return saved;
          references.push(...saved.value.references);
        }
      }
      if (request.historySessions.length) {
        const saved = await executeIntakeHistory(tx, input.teacherId, input.pendingActionId, request, intakeActualSessions(request, ids), cipher);
        if (!saved.ok) return saved;
        references.push(...saved.value);
      }
      const ledger = createLessonLedgerService({ getClient: async () => tx, cipher });
      const lines: string[] = [];
      for (const s of request.students) {
        const balance = await ledger.calculateBalance({ teacherId: input.teacherId, studentId: ids.get(s.key)! }); if (!balance.ok) return balance;
        if (JSON.stringify(balance.value) !== JSON.stringify(before.value.students.find(row => row.key === s.key)!.after)) return err(versionConflict());
        if (s.payment || request.historySessions.some(session => session.attendances.some(a => a.studentId === s.key && a.deductionUnits > 0))) {
          lines.push(`${s.name}：已购${balance.value.purchased}次，已扣${balance.value.attended}次，剩余${balance.value.remaining}次`);
        }
      }
      return ok({ summary: `已保存${request.students.map(s => s.name).join('、')}的档案${weeklySchedules.length ? `与${weeklySchedules.length}组周课` : request.onceSchedule ? '与一次课' : ''}${request.historySessions.length ? '及历史出勤' : ''}。${lines.length ? `${lines.join('；')}。` : ''}`,
        references: [...new Map(references.map(r => [`${r.type}:${r.id}`, r])).values()] });
    } catch (caught) {
      if (caught instanceof SchedulingCommandRollback && !caught.result.ok) return err(caught.result.error);
      throw caught;
    }
  } };
}
