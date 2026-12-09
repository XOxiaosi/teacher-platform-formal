import { MAX_HISTORY_SESSIONS, MAX_INTAKE_STUDENTS } from './teaching-batch-limits.js';
import type { PrismaClient } from '@prisma/client';
import { err, notFound, ok } from '@teacher-platform/contracts';
import { createPendingActionService, type ActionTokenSigner } from '../../features/pending-action/index.js';
import type { FieldCipher } from '../../shared/field-encryption/index.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import type { ToolRegistry } from '../../shared/tool-registry/types.js';
import { STUDENT_INTAKE_ACTION, STUDENT_INTAKE_TOOL, parseStudentIntake, studentIntakeFacts, studentIntakeIntent, validateStudentIntakeAuthorization, type StudentIntakeAuthorization } from './student-intake-parser.js';
import { buildStudentIntakeSnapshot, studentIntakeSummary } from './student-intake-snapshot.js';
import { intakeReusesIdentity, validateIntakeIdentities } from './student-intake-identity.js';

export { STUDENT_INTAKE_ACTION, STUDENT_INTAKE_TOOL } from './student-intake-parser.js';
export interface StudentIntakeProposalOptions { getClient: () => Promise<PrismaClient>; teacherId: string; conversationId: string; signer: ActionTokenSigner; cipher?: FieldCipher; intakeAuthorization?: StudentIntakeAuthorization; }
export function registerStudentIntakeProposal(registry: ToolRegistry, options: StudentIntakeProposalOptions): void {
  registry.register({ name: STUDENT_INTAKE_TOOL, sideEffect: 'create',
    description: `准备一次完整学生建档、缴费、每周课和历史出勤扣课的确认卡。单批最多 ${MAX_INTAKE_STUDENTS} 名学生、${MAX_HISTORY_SESSIONS} 堂历史课。只准备草稿；姓名及实际业务须由教师授权，年级可空。新学生只用key引用，不编造studentId；缺日期先询问。确认后整批原子保存。`,
    parameters: { type: 'object', additionalProperties: false, required: ['students'], properties: {
      students: { type: 'array', minItems: 1, maxItems: MAX_INTAKE_STUDENTS, items: { type: 'object', additionalProperties: false, required: ['key', 'name'], properties: {
        key: { type: 'string', description: '本卡内唯一学生引用，用于周课和历史名单' }, name: { type: 'string' }, grade: { type: 'string' }, studentId: { type: 'string', description: '仅已查询并明确选择的现有学生真实ID；新学生省略' },
        unitPriceCents: { type: 'integer', minimum: 0, description: '教师明确给出的人民币每节单价，单位分；未明确时省略' },
        payment: { type: 'object', additionalProperties: false, required: ['paidAt', 'amount', 'units'], properties: { paidAt: { type: 'string', description: '教师给定付款日期，使用带时区ISO时间' }, amount: { type: 'number' }, units: { type: 'integer' } } },
      } } },
      weeklySchedule: { type: 'object', additionalProperties: false, required: ['weekdays', 'start', 'end', 'participants'], properties: {
        weekdays: { type: 'array', items: { type: 'integer' }, description: '周一1至周日7' }, start: { type: 'string' }, end: { type: 'string' }, startDate: { type: 'string' }, endDate: { type: 'string' }, participants: { type: 'array', items: { type: 'string' }, description: '学生key数组' }, format: { type: 'string', enum: ['一对一', '小班'] }, location: { type: 'string' },
      } },
      weeklySchedules: { type: 'array', minItems: 1, maxItems: 10, description: '多组每周课程；新请求优先使用此字段。旧确认卡仍接受 weeklySchedule。', items: { type: 'object', additionalProperties: false, required: ['weekdays', 'start', 'end', 'participants'], properties: {
        weekdays: { type: 'array', items: { type: 'integer' }, description: '周一1至周日7' }, start: { type: 'string' }, end: { type: 'string' }, startDate: { type: 'string' }, endDate: { type: 'string' }, participants: { type: 'array', items: { type: 'string' }, description: '学生key数组' }, format: { type: 'string', enum: ['一对一', '小班'] }, location: { type: 'string' },
      } } },
      onceSchedule: { type: 'object', additionalProperties: false, required: ['day', 'start', 'end', 'participants'], description: '一次课程；与 weeklySchedule / weeklySchedules 互斥', properties: {
        day: { type: 'string' }, start: { type: 'string' }, end: { type: 'string' }, participants: { type: 'array', items: { type: 'string' } }, format: { type: 'string', enum: ['一对一', '小班'] }, location: { type: 'string' },
      } },
      historyFormat: { type: 'string', enum: ['一对一', '小班'], description: '教师明确的历史课程形式；一名学生也可明确小班。省略时按整个草稿名单默认：一人一对一、多人小班，不按各堂实际人数改变形式。' },
      historySessions: { type: 'array', maxItems: MAX_HISTORY_SESSIONS, items: { type: 'object', additionalProperties: false, required: ['day', 'start', 'end', 'attendances'], properties: {
        day: { type: 'string' }, start: { type: 'string' }, end: { type: 'string' }, attendances: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['studentKey', 'status'], properties: { studentKey: { type: 'string' }, status: { type: 'string', enum: ['attended', 'absent'] }, deductionUnits: { type: 'integer', description: '每堂默认出勤1次、缺勤0次；只列教师明确的实际成员' } } } },
      } } }, location: { type: 'string' }, note: { type: 'string' },
    } },
  }, async (raw, context) => {
    if (context.teacherId !== options.teacherId) return err(notFound('会话不存在'));
    const db = await options.getClient();
    const conversation = await db.conversation.findFirst({ where: { id: options.conversationId, teacherId: options.teacherId, status: 'active' } });
    if (!conversation) return err(notFound('会话不存在'));
    const now = await createDatabaseTrustedClock(db).now(); if (!now.ok) return now;
    const parsed = parseStudentIntake(raw, now.value); if (!parsed.ok) return parsed;
    const authorized = validateStudentIntakeAuthorization(parsed.value, options.intakeAuthorization); if (!authorized.ok) return authorized;
    const identities = await validateIntakeIdentities(db, options.teacherId, parsed.value, options.intakeAuthorization!); if (!identities.ok) return identities;
    const intent = studentIntakeIntent(options.teacherId, options.conversationId, parsed.value);
    const facts = studentIntakeFacts(options.teacherId, options.conversationId, parsed.value);
    const related = await db.pendingAction.findMany({ where: { teacherId: options.teacherId, conversationId: options.conversationId, actionName: STUDENT_INTAKE_ACTION, toolCallId: { startsWith: `${facts}:` } }, orderBy: { createdAtTs: 'desc' } });
    const previous = [];
    for (const row of related) if (await intakeReusesIdentity(db, options.teacherId, parsed.value, row, options.cipher)) previous.push(row);
    const consumed = previous.find(p => p.status === 'consumed');
    if (consumed) return ok({ status: 'already_saved', saved: true, pendingActionId: consumed.id, toolCallId: consumed.toolCallId, summary: '相同完整安排已经确认保存，未再次创建学生、缴费、规则或扣课；请读取正式资料核对。' });
    const reusable = previous.find(p => p.status === 'executing' || p.status === 'pending' && p.expiresAtTs > now.value);
    const toolCallId = reusable?.toolCallId ?? `${intent}:${related.length}`;
    const pending = createPendingActionService({ prisma: db, cipher: options.cipher, actionTokenSigner: options.signer,
      conversationOwner: { async getOwnedConversation(input) { const c = await db.conversation.findFirst({ where: { id: input.conversationId, teacherId: input.teacherId, status: 'active' } }); return c ? ok({ id: c.id, status: c.status }) : err(notFound('会话不存在')); } } });
    if (reusable) {
      const existing = await pending.getPendingAction({ teacherId: options.teacherId, pendingActionId: reusable.id }); if (!existing.ok) return existing;
      return ok({ status: 'pending_confirmation', saved: false, pendingActionId: reusable.id, toolCallId, summary: existing.value.pendingAction.afterSummary });
    }
    const snapshot = await buildStudentIntakeSnapshot(db, options.teacherId, parsed.value, options.cipher, now.value); if (!snapshot.ok) return snapshot;
    const authorization = { students: options.intakeAuthorization!.students.map(s => ({ name: s.name, grade: s.grade,
      ...(s.studentId ? { studentId: s.studentId } : {}), ...(s.unitPriceCents !== undefined ? { unitPriceCents: s.unitPriceCents } : {}) })), writes: [...options.intakeAuthorization!.writes].sort() };
    const summary = studentIntakeSummary(parsed.value, snapshot.value);
    const created = await pending.createPendingAction({ teacherId: options.teacherId, conversationId: options.conversationId, toolCallId, actionName: STUDENT_INTAKE_ACTION,
      target: { type: 'Student', id: intent }, parameters: { request: parsed.value, snapshot: snapshot.value, authorization },
      beforeSummary: null, afterSummary: summary });
    if (!created.ok) return created;
    return ok({ status: 'pending_confirmation', saved: false, pendingActionId: created.value.pendingAction.id, toolCallId: created.value.pendingAction.toolCallId, summary });
  });
}
