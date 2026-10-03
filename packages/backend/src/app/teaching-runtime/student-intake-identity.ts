import type { PendingAction, Prisma, PrismaClient } from '@prisma/client';
import { err, notFound, ok, type CommonError, type Result } from '@teacher-platform/contracts';
import { decryptJsonFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { invalidIntake, plainIntake, type StudentIntakeAuthorization, type StudentIntakeRequest } from './student-intake-parser.js';

type Db = PrismaClient | Prisma.TransactionClient;

/** A model-provided ID is not evidence that a teacher selected between namesakes. */
export async function validateIntakeIdentities(db: Db, teacherId: string, request: StudentIntakeRequest, grant: StudentIntakeAuthorization): Promise<Result<void, CommonError>> {
  for (const s of request.students) {
    const matches = await db.student.findMany({ where: { teacherId, name: s.name, grade: s.grade }, select: { id: true } });
    if (s.studentId && !matches.some(r => r.id === s.studentId)) return err(notFound('所选学生与老师或姓名年级不符'));
    if (matches.length > 1 && (!s.studentId || grant.students.find(r => r.name === s.name && r.grade === s.grade)?.studentId !== s.studentId)) {
      return invalidIntake(`${s.name}有多个同名同年级档案，请由教师明确选择，不能由助手猜测学生ID`);
    }
  }
  return ok(undefined);
}

/** Newly created IDs may match a retry only through the durable confirmation receipt. */
export async function intakeReusesIdentity(db: Db, teacherId: string, current: StudentIntakeRequest, previous: PendingAction, cipher?: FieldCipher): Promise<boolean> {
  const parameters = decryptJsonFieldValue(cipher, previous.parameters);
  if (!plainIntake(parameters) || !plainIntake(parameters.request) || !Array.isArray(parameters.request.students)) return false;
  const old = parameters.request.students;
  if (!old.every(s => plainIntake(s) && typeof s.name === 'string' && typeof s.grade === 'string' && (s.studentId === undefined || typeof s.studentId === 'string'))) return false;
  const receipt = previous.status === 'consumed' ? await db.conversationTurn.findFirst({ where: { teacherId, conversationId: previous.conversationId,
    eventKey: `pending-action-result:${previous.id}`, eventKind: 'pending_action_confirmation_result' }, select: { toolResults: true } }) : null;
  const payload = receipt ? decryptJsonFieldValue(cipher, receipt.toolResults) : null;
  const refs = plainIntake(payload) && payload.pendingActionId === previous.id && plainIntake(payload.result) && Array.isArray(payload.result.references)
    ? payload.result.references.filter(r => plainIntake(r) && r.type === 'Student' && typeof r.id === 'string').map(r => (r as { id: string }).id) : [];
  const saved = refs.length ? await db.student.findMany({ where: { teacherId, id: { in: refs } }, select: { id: true, name: true, grade: true } }) : [];
  for (const s of current.students) {
    const before = old.find(row => plainIntake(row) && row.name === s.name && row.grade === s.grade);
    if (!plainIntake(before)) return false;
    if (previous.status !== 'consumed') {
      if ((before.studentId ?? null) !== (s.studentId ?? null)) return false;
    } else {
      const matches = saved.filter(row => row.name === s.name && row.grade === s.grade);
      if (matches.length !== 1 || before.studentId && matches[0]!.id !== before.studentId || s.studentId && matches[0]!.id !== s.studentId) return false;
    }
  }
  return true;
}
