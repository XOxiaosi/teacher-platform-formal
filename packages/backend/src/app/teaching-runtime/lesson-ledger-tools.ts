import { createHash } from 'node:crypto';
import type { PrismaClient, Prisma } from '@prisma/client';
import { err, ok, validationError } from '@teacher-platform/contracts';
import { createLessonLedgerService } from '../../features/payments/index.js';
import { createLessonStatusFixUseCase } from '../use-cases/lesson-status-fix/index.js';
import { createLessonCompletionUseCase } from '../use-cases/lesson-completion/index.js';
import { createScheduleService } from '../../features/scheduling/index.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import { decryptFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import type { ToolRegistry } from '../../shared/tool-registry/types.js';

export function registerLessonLedgerTools(registry: ToolRegistry, getClient: () => Promise<PrismaClient>, cipher: FieldCipher, requestScope: string): void {
  registry.register({ name: 'lessons.complete', sideEffect: 'create', confirmation: 'none',
    description: '老师明确要求完课扣课时使用：每位缺勤学生都须附上老师原话或聊天记录中说明其缺勤的一句话，不能凭空猜；缺少依据或拿不准时先问老师。未提及缺勤的课程学生默认已到，已到扣一节，缺勤不扣。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      lessonId: { type: 'string', description: '课表中的课程编号' },
      absentStudents: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
        studentId: { type: 'string', description: '缺勤学生编号' },
        evidence: { type: 'string', description: '老师原话或聊天记录中说明该学生缺勤的一句话' },
      }, required: ['studentId', 'evidence'] }, description: '逐人列出缺勤学生及依据；无人缺勤时为空数组' },
    }, required: ['lessonId', 'absentStudents'] },
  }, async (args, context) => {
    if (!args || typeof args !== 'object' || Array.isArray(args)) return err(validationError('参数无效'));
    const a = args as Record<string, unknown>;
    if (Object.keys(a).some(k => !['lessonId', 'absentStudents'].includes(k))
      || typeof a.lessonId !== 'string' || !a.lessonId.trim() || a.lessonId.length > 128
      || !Array.isArray(a.absentStudents) || a.absentStudents.length > 100
      || !a.absentStudents.every(item => item && typeof item === 'object' && !Array.isArray(item)
        && Object.keys(item).every(k => ['studentId', 'evidence'].includes(k))
        && typeof item.studentId === 'string' && item.studentId.trim() && item.studentId.length <= 128)) {
      return err(validationError('课程编号、缺勤学生名单或出勤依据无效'));
    }
    const absentStudents = a.absentStudents as Array<{ studentId: string; evidence?: unknown }>;
    if (new Set(absentStudents.map(item => item.studentId)).size !== absentStudents.length) return err(validationError('缺勤学生名单有重复'));
    if (absentStudents.some(item => typeof item.evidence !== 'string' || !item.evidence.trim())) {
      return err(validationError('请补充每位缺勤学生的依据：老师原话或聊天记录中说明该学生缺勤的是哪句话？'));
    }
    if (absentStudents.some(item => (item.evidence as string).length > 5000)) return err(validationError('缺勤依据过长'));
    const db = await getClient();
    const scheduleResult = await createScheduleService({ getClient: async () => db, cipher }).getOwnedSchedule({ teacherId: context.teacherId, scheduleId: a.lessonId });
    if (!scheduleResult.ok) return scheduleResult;
    const schedule = scheduleResult.value;
    if (schedule.type !== 'lesson' || !['planned', 'extra'].includes(schedule.status) || !schedule.participantIds.length) {
      return err(validationError('只有包含学生的待上课课程可以完课；已完成课程请核对详情'));
    }
    if (absentStudents.some(item => !schedule.participantIds.includes(item.studentId))) return err(validationError('缺勤学生必须属于这节课'));
    const now = await createDatabaseTrustedClock(db).now();
    if (!now.ok) return now;
    if (schedule.scheduledStart > now.value) return err(validationError('未来课程不能提前完课'));
    const students = await db.student.findMany({ where: { teacherId: context.teacherId, id: { in: schedule.participantIds } }, select: { id: true, name: true } });
    if (students.length !== schedule.participantIds.length) return err(validationError('课程参与学生不存在'));
    const names = new Map(students.map(student => [student.id, decryptFieldValue(cipher, student.name)]));
    const ledger = createLessonLedgerService({ getClient: async () => db, cipher });
    const absent = new Map(absentStudents.map(item => [item.studentId, (item.evidence as string).trim()]));
    const attendance: Array<{ studentId: string; status: 'attended' | 'absent'; deductionUnits: number; expectedBalance: number }> = [];
    for (const studentId of schedule.participantIds) {
      const balance = await ledger.calculateBalance({ teacherId: context.teacherId, studentId });
      if (!balance.ok) return balance;
      attendance.push({ studentId, status: absent.has(studentId) ? 'absent' : 'attended', deductionUnits: absent.has(studentId) ? 0 : 1, expectedBalance: balance.value.remaining });
    }
    // The workspace receipt owns the transaction and rolls back on any failure.
    const tx = new Proxy(db, { has(target, key) { return key === '$transaction' ? false : Reflect.has(target, key); } }) as unknown as Prisma.TransactionClient;
    const completed = await createLessonCompletionUseCase({ getClient: async () => tx, cipher }).completeLesson({ teacherId: context.teacherId, scheduleId: schedule.id, attendance });
    if (!completed.ok) return completed;
    if (completed.value.participants.length !== attendance.length) return err(validationError('课程状态已变化，请刷新后核对'));
    const rows = completed.value.participants.map(item => `${names.get(item.lesson.studentId)}：${item.lesson.status === 'attended' ? '已到' : `缺勤（依据：${absent.get(item.lesson.studentId)}）`}，扣 ${item.deductionUnits} 次，余额 ${item.balanceBefore}→${item.balanceAfter}`);
    return ok({ saved: true, summary: `已完课；${rows.join('；')}` });
  });
  registry.register({ name: 'lessons.adjustBalance', sideEffect: 'create', confirmation: 'none',
    description: '直接为已核实的学生办理退课、赠课或手工课时调整。reason 依据老师本轮原话填写；不涉及缴费或实际退款。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      studentId: { type: 'string' }, entryType: { type: 'string', enum: ['refund', 'gift', 'manual_adjustment'] },
      lessonDelta: { type: 'integer' }, reason: { type: 'string', description: '根据老师原话概括调整原因' },
    }, required: ['studentId', 'entryType', 'lessonDelta'] },
  }, async (args, context) => {
    if (!args || typeof args !== 'object' || Array.isArray(args)) return err(validationError('参数无效'));
    const a = args as Record<string, unknown>;
    if (Object.keys(a).some(k => !['studentId', 'entryType', 'lessonDelta', 'reason'].includes(k)) || typeof a.studentId !== 'string'
      || !['refund', 'gift', 'manual_adjustment'].includes(String(a.entryType)) || !Number.isSafeInteger(a.lessonDelta)
      || (a.reason !== undefined && (typeof a.reason !== 'string' || a.reason.length > 500))) return err(validationError('课时调整参数无效'));
    const ledger = createLessonLedgerService({ getClient, cipher });
    const clientRequestId = createHash('sha256').update(JSON.stringify([context.teacherId, requestScope, a])).digest('hex');
    const prepared = await ledger.prepareAdjustment({ teacherId: context.teacherId, studentId: a.studentId,
      entryType: a.entryType as 'refund' | 'gift' | 'manual_adjustment', lessonDelta: a.lessonDelta as number,
      reason: typeof a.reason === 'string' && a.reason.trim() ? a.reason.trim() : '按老师要求调整课时', clientRequestId });
    if (!prepared.ok) return prepared;
    const saved = await ledger.confirmAdjustment({ teacherId: context.teacherId, confirmationId: prepared.value.confirmation.id });
    if (!saved.ok) return saved;
    return ok({ saved: true, summary: `课时调整 ${Number(a.lessonDelta) > 0 ? '+' : ''}${a.lessonDelta} 次，余额 ${saved.value.balance.remaining} 次` });
  });
  registry.register({ name: 'lessons.correctAttendance', sideEffect: 'update', confirmation: 'none',
    description: '直接更正一位学生的已上或缺席状态；老师要求先核对时，用 lessons.statusCorrection.prepare。根据老师原话填写 reason。更正为缺勤时按原流水退回课时，省略 deductionUnits。仅更正为出勤且历史扣课次数无法确定时填写老师明确给出的扣次。',
    parameters: { type: 'object', additionalProperties: false, properties: { lessonId: { type: 'string' },
      targetStatus: { type: 'string', enum: ['attended', 'absent'] }, deductionUnits: { type: 'integer', minimum: 0 },
      reason: { type: 'string', description: '根据老师原话概括更正原因' } }, required: ['lessonId', 'targetStatus'] },
  }, async (args, context) => {
    if (!args || typeof args !== 'object' || Array.isArray(args)) return err(validationError('参数无效'));
    const a = args as Record<string, unknown>;
    if (Object.keys(a).some(k => !['lessonId', 'targetStatus', 'deductionUnits', 'reason'].includes(k)) || typeof a.lessonId !== 'string'
      || (a.targetStatus !== 'attended' && a.targetStatus !== 'absent')
      || (a.deductionUnits !== undefined && (!Number.isSafeInteger(a.deductionUnits) || Number(a.deductionUnits) < 0))
      || (a.reason !== undefined && (typeof a.reason !== 'string' || a.reason.length > 500))) return err(validationError('出勤更正参数无效'));
    const db = await getClient();
    // The receipt wrapper owns the transaction. Hide its nested-transaction facade from the use case.
    const tx = new Proxy(db, { has(target, key) { return key === '$transaction' ? false : Reflect.has(target, key); } }) as unknown as Prisma.TransactionClient;
    const corrections = createLessonStatusFixUseCase({ getClient: async () => tx, cipher });
    const input = { teacherId: context.teacherId, lessonId: a.lessonId, targetStatus: a.targetStatus as 'attended' | 'absent',
      ...(a.deductionUnits !== undefined ? { deductionUnits: a.deductionUnits as number } : {}) };
    const preview = await corrections.previewLessonStatusCorrection(input);
    if (!preview.ok) return preview;
    const saved = await corrections.executeConfirmedLessonStatusCorrection({ ...input, expectedFromStatus: preview.value.fromStatus,
      expectedLessonUpdatedAt: preview.value.expectedLessonUpdatedAt, expectedBalanceBefore: preview.value.balanceBefore.remaining,
      expectedPlannedLedgerEntry: preview.value.plannedLedgerEntry, reason: typeof a.reason === 'string' && a.reason.trim() ? a.reason.trim() : '按老师要求更正出勤',
      clientRequestId: createHash('sha256').update(JSON.stringify([context.teacherId, requestScope, a, preview.value.expectedLessonUpdatedAt])).digest('hex') });
    if (!saved.ok) return saved;
    const delta = saved.value.balance.remaining - preview.value.balanceBefore.remaining;
    return ok({ saved: true, summary: `出勤已更正，课时变化 ${delta > 0 ? '+' : ''}${delta} 次，余额 ${saved.value.balance.remaining} 次` });
  });
}
