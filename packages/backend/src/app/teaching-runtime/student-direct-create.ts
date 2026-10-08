import { createHash } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { err, internalError, notFound, ok, validationError, type CommonError, type Result } from '@teacher-platform/contracts';
import { createStudentService, type StudentData } from '../../features/students/index.js';
import { createChangelogService } from '../../shared/changelog/index.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import { decryptJsonFieldValue, encryptFieldValue, encryptJsonFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import type { ExplicitStudentCreateDetails } from './teaching-request-policy.js';

const RECEIPT_KIND = 'student_direct_create_receipt';
const REQUEST_VERSION = 1;

export interface StudentDirectCreateInput {
  teacherId: string;
  conversationId: string;
  taskId: string;
  executionId: string;
  authorization: ExplicitStudentCreateDetails;
  name: string;
  grade: string;
}

export interface StudentDirectCreateResult {
  id: string;
  name: string;
  grade: string;
  saved: true;
  reused: boolean;
  summary: string;
  references: Array<{ type: 'Student'; id: string }>;
}

interface ReceiptPayload {
  version: typeof REQUEST_VERSION;
  binding: Pick<StudentDirectCreateInput, 'teacherId' | 'conversationId' | 'taskId' | 'executionId' | 'name' | 'grade'>;
  result: StudentDirectCreateResult;
}

class Rollback extends Error {
  constructor(readonly result: Result<unknown, CommonError>) { super('student direct-create rollback'); }
}

function isP2034(value: unknown): boolean {
  return value instanceof Prisma.PrismaClientKnownRequestError && value.code === 'P2034';
}

function validStudent(row: StudentData | null, input: StudentDirectCreateInput): row is StudentData {
  return Boolean(row && row.teacherId === input.teacherId && row.name === input.name && row.grade === input.grade);
}

function sameBinding(value: unknown, input: StudentDirectCreateInput): value is ReceiptPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const payload = value as Partial<ReceiptPayload>;
  const binding = payload.binding;
  return payload.version === REQUEST_VERSION && Boolean(binding)
    && binding!.teacherId === input.teacherId
    && binding!.conversationId === input.conversationId
    && binding!.taskId === input.taskId
    && binding!.executionId === input.executionId
    && binding!.name === input.name
    && binding!.grade === input.grade
    && Boolean(payload.result) && typeof payload.result!.id === 'string'
    && payload.result!.name === input.name && payload.result!.grade === input.grade
    && payload.result!.saved === true && typeof payload.result!.reused === 'boolean'
    && Array.isArray(payload.result!.references)
    && payload.result!.references.length === 1
    && payload.result!.references[0]?.type === 'Student'
    && payload.result!.references[0]?.id === payload.result!.id;
}

/** Direct creation is a deliberately narrow fast path. Its server-derived grant,
 * business mutation, audit and durable replay receipt are all checked/written
 * inside one owner-scoped serializable transaction. */
export function createStudentDirectCreateUseCase(options: {
  getClient: () => Promise<PrismaClient>;
  cipher: FieldCipher;
}) {
  return {
    async create(input: StudentDirectCreateInput): Promise<Result<StudentDirectCreateResult, CommonError>> {
      if (!input.teacherId.trim() || !input.conversationId.trim() || !input.taskId.trim() || !input.executionId.trim()) {
        return err(validationError('学生建档授权上下文无效', 'authorization'));
      }
      if (input.name !== input.authorization.name || input.grade !== input.authorization.grade
        || !/^[\p{Script=Han}·]{2,8}$/u.test(input.name) || !input.grade.trim()) {
        return err(validationError('姓名和年级必须与本次教师指令一致', 'name'));
      }
      const receiptKey = `student-direct-create:${createHash('sha256')
        .update(JSON.stringify([input.teacherId, input.conversationId, input.taskId, input.executionId,
          input.name, input.grade]))
        .digest('hex')}`;

      for (let attempt = 0; attempt < 4; attempt += 1) {
        try {
          return await (await options.getClient()).$transaction(async tx => {
            const ownerConversation = await tx.$queryRaw<Array<{ id: string }>>`
              SELECT "id" FROM "Conversation"
              WHERE "id" = ${input.conversationId} AND "teacherId" = ${input.teacherId} AND "status" = 'active'
              FOR UPDATE`;
            if (ownerConversation.length !== 1) throw new Rollback(err(notFound('会话不存在')));
            const databaseNow = await createDatabaseTrustedClock(tx).now();
            if (!databaseNow.ok) throw new Rollback(databaseNow);
            const task = await tx.taskRuntime.findFirst({ where: { id: input.taskId, teacherId: input.teacherId,
              conversationId: input.conversationId, currentExecutionId: input.executionId, status: 'running',
              leaseExpiresAtTs: { gt: databaseNow.value } }, select: { id: true } });
            if (!task) throw new Rollback(err(notFound('当前学生建档任务已结束，请核对现有资料后重试')));

            const receiptRow = await tx.conversationTurn.findFirst({ where: {
              conversationId: input.conversationId, teacherId: input.teacherId, eventKey: receiptKey, eventKind: RECEIPT_KIND,
            }, select: { toolResults: true, taskId: true, executionId: true } });
            if (receiptRow) {
              if (receiptRow.taskId !== input.taskId || receiptRow.executionId !== input.executionId) {
                throw new Rollback(err(internalError('学生建档回执与当前任务不匹配，请先核对已有资料')));
              }
              const payload = decryptJsonFieldValue(options.cipher, receiptRow.toolResults);
              if (!sameBinding(payload, input)) throw new Rollback(err(internalError('学生建档回执无法核验，请先核对学生档案')));
              const student = await tx.student.findFirst({ where: { id: payload.result.id, teacherId: input.teacherId } });
              if (!validStudent(student ? {
                id: student.id, teacherId: student.teacherId, name: student.name, grade: student.grade,
                source: student.source, currentStatus: student.currentStatus, stageGoal: student.stageGoal, unitPriceCents: student.unitPriceCents,
                createdAt: student.createdAtTs, updatedAt: student.updatedAtTs,
              } : null, input)) throw new Rollback(err(internalError('已保存的学生建档回执与档案不一致，请先核对')));
              return ok(payload.result);
            }

            const matches = await tx.student.findMany({ where: { teacherId: input.teacherId, name: input.name, grade: input.grade },
              orderBy: { id: 'asc' }, take: 2 });
            if (matches.length > 1) throw new Rollback(err(validationError('已有多个同名同年级档案，请先核对后再建档', 'name')));

            let saved: StudentData;
            let reused = false;
            if (matches[0]) {
              reused = true;
              const found = await createStudentService({ getClient: async () => tx }).getOwnedStudent({ teacherId: input.teacherId, studentId: matches[0].id });
              if (!found.ok) throw new Rollback(found);
              saved = found.value;
            } else {
              const created = await createStudentService({ getClient: async () => tx }).createStudent({
                teacherId: input.teacherId, name: input.name, grade: input.grade, source: 'agent',
              });
              if (!created.ok) throw new Rollback(created);
              saved = created.value;
              const audit = await createChangelogService(tx, options.cipher).recordChange({
                teacherId: input.teacherId, module: 'students', action: 'create', targetType: 'Student', targetId: saved.id,
                before: null, after: { name: input.name, grade: input.grade, taskId: input.taskId, executionId: input.executionId,
                  conversationId: input.conversationId, receiptKey, creationBasis: 'direct-student-authorized' }, source: 'agent',
              });
              if (!audit.ok) throw new Rollback(audit);
            }

            const readbackRow = await tx.student.findFirst({ where: { id: saved.id, teacherId: input.teacherId } });
            const readback = readbackRow ? {
              id: readbackRow.id, teacherId: readbackRow.teacherId, name: readbackRow.name, grade: readbackRow.grade,
              source: readbackRow.source, currentStatus: readbackRow.currentStatus, stageGoal: readbackRow.stageGoal, unitPriceCents: readbackRow.unitPriceCents,
              createdAt: readbackRow.createdAtTs, updatedAt: readbackRow.updatedAtTs,
            } satisfies StudentData : null;
            if (!validStudent(readback, input)) throw new Rollback(err(internalError('学生档案保存后回读失败，请核对现有资料')));

            const summary = reused
              ? `已找到同名同年级学生 ${readback.name}（${readback.grade}），已复用现有档案。`
              : `学生 ${readback.name}（${readback.grade}）已建档并保存。`;
            const result: StudentDirectCreateResult = { id: readback.id, name: readback.name, grade: readback.grade,
              saved: true, reused, summary, references: [{ type: 'Student', id: readback.id }] };
            const payload: ReceiptPayload = { version: REQUEST_VERSION,
              binding: { teacherId: input.teacherId, conversationId: input.conversationId, taskId: input.taskId,
                executionId: input.executionId, name: input.name, grade: input.grade }, result };
            const clock = await createDatabaseTrustedClock(tx).now();
            if (!clock.ok) throw new Rollback(clock);
            await tx.conversationTurn.create({ data: {
              conversationId: input.conversationId, teacherId: input.teacherId, taskId: input.taskId,
              executionId: input.executionId, role: 'tool',
              eventKey: receiptKey, eventKind: RECEIPT_KIND, content: encryptFieldValue(options.cipher, ''),
              toolResults: encryptJsonFieldValue(options.cipher, payload) as unknown as Prisma.InputJsonValue,
              createdAtTs: clock.value,
            } });
            return ok(result);
          }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        } catch (caught) {
          if (caught instanceof Rollback) return caught.result as Result<StudentDirectCreateResult, CommonError>;
          if (isP2034(caught) && attempt < 3) continue;
          return err(internalError('学生建档未能安全完成，请先核对已有资料后重试'));
        }
      }
      return err(internalError('学生建档冲突过多，请先核对已有资料后重试'));
    },
  };
}
