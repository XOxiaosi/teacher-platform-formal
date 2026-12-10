import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import { createHash } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { err, internalError, ok, validationError, type CommonError, type Result } from '@teacher-platform/contracts';
import type { ToolRegistry } from '../../shared/tool-registry/types.js';
import { decryptFieldValue, decryptJsonFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { captureBusiness, writeReversibleReceipt } from './reversible-write.js';
import { canonicalIntent, object } from './deferred-intent-format.js';
import { explicitReviewRequested, sourceEvidenceMatchesStudent, validateDebtSource, validateSourceWriteScope } from './source-write-scope.js';
import { supersedeEditedContentSources } from '../../features/teaching-tasks/teaching-task-sources.js';
import { sourceOperationTarget } from './source-operation-target.js';

class Rollback extends Error { constructor(readonly result: Result<unknown, CommonError>) { super('workspace rollback'); } }

export async function readSavedExecutionSummaries(db: Pick<PrismaClient, 'conversationTurn'>, cipher: FieldCipher | undefined,
  scope: { teacherId: string; conversationId: string; taskId: string; executionId: string }): Promise<string[]> {
  return [...(await readSavedExecutionResults(db, cipher, scope)).values()];
}

export async function readSavedExecutionResults(db: Pick<PrismaClient, 'conversationTurn'>, cipher: FieldCipher | undefined,
  scope: { teacherId: string; conversationId: string; taskId: string; executionId: string }): Promise<Map<string, string>> {
  const turns = await db.conversationTurn.findMany({ where: { ...scope, role: 'tool', redactedAtTs: null, invalidatedAtTs: null,
    eventKind: { in: ['step_result', 'agent_auto_save_receipt'] } },
    select: { id: true, toolResults: true, eventKind: true }, orderBy: [{ createdAtTs: 'asc' }, { id: 'asc' }] });
  const results = new Map<string, string>();
  for (const turn of turns) {
    const data = decryptJsonFieldValue(cipher, turn.toolResults);
    const saved = turn.eventKind === 'step_result' && object(data) ? data.autoSaved : data;
    if (object(saved) && saved.executionSource === 'agent-autosave' && saved.saved === true
      && typeof saved.summary === 'string' && saved.summary.trim()) {
      const id = typeof saved.writeId === 'string' ? saved.writeId : typeof saved.pendingActionId === 'string' ? saved.pendingActionId : turn.id;
      results.set(id, saved.summary);
    }
  }
  return results;
}

export function workspaceReceiptRegistry(base: ToolRegistry, input: { getClient: () => Promise<PrismaClient>; cipher: FieldCipher;
  writeGuard: (tx: Prisma.TransactionClient) => Promise<void>; requestScope?: string; nested: (client: PrismaClient) => ToolRegistry }): ToolRegistry {
  return { ...base, register(definition, handler) {
    if (!['content.save', 'content.update', 'feedback.saveDraft', 'feedback.reviseDraft', 'payments.recordDebt', 'lessons.adjustBalance', 'lessons.correctAttendance', 'lessons.complete'].includes(definition.name)) return base.register(definition, handler);
    return base.register(definition, async (args, context) => {
      const facts = { ...(args as Record<string, unknown>) }; delete facts.requestId; delete facts.clientRequestId;
      // The scope is executionId:userTurnId; the user turn survives execution retries.
      const requestId = input.requestScope?.slice(input.requestScope.indexOf(':') + 1);
      const requestKey = `workspace:${createHash('sha256').update(canonicalIntent([context.teacherId, definition.name, ...(definition.name.startsWith('lessons.') ? [requestId] : []), facts])).digest('hex')}`;
      try {
        return await (await input.getClient()).$transaction(async tx => {
          await input.writeGuard(tx);
          const clock = await createDatabaseTrustedClock(tx).now();
          if (!clock.ok) throw new Rollback(clock);
          const source = requestId && await tx.conversationTurn.findFirst({ where: { id: requestId, teacherId: context.teacherId,
            role: 'user', redactedAtTs: null, invalidatedAtTs: null } });
          const sourceText = source ? decryptFieldValue(input.cipher, source.content) : undefined;
          if (requestId && sourceText === undefined) return err(internalError('本轮原话不可核对，未写入'));
          if (sourceText !== undefined && explicitReviewRequested(sourceText)) {
            const message = definition.name === 'lessons.correctAttendance' ? '老师要求先核对，请生成出勤更正确认卡'
              : '老师要求先核对，请生成对应的确认卡';
            return err(validationError(message, 'authorization'));
          }
          if (definition.name === 'payments.recordDebt') {
            if (sourceText === undefined) return err(internalError('本轮原话不可核对，未写入'));
            const authorized = validateDebtSource(sourceText, facts.amountCents);
            if (!authorized.ok) return authorized;
          }
          let completionScheduleId: string | undefined;
          if (definition.name.startsWith('lessons.') && sourceText !== undefined) {
            const target = await sourceOperationTarget(tx, input.cipher, context.teacherId, args);
            const scoped = validateSourceWriteScope(sourceText, definition.name, args, clock.value, target);
            if (!scoped.ok) return scoped;
            const unquoted = sourceText.replace(/“[^”]*”|「[^」]*」|`[^`]*`|"[^"\n]*"/gu, ' ');
            const attendanceEvidence = /(?:来(?:了)?|上(?:完|了|过))[^，。；;\n]{0,8}(?:一|1)节课/u.exec(unquoted)?.[0];
            const attendanceClause = attendanceEvidence ? unquoted.split(/[，。；;\n]/u).find(clause => clause.includes(attendanceEvidence)) ?? '' : '';
            if (definition.name === 'lessons.adjustBalance' && facts.entryType === 'manual_adjustment'
                && facts.lessonDelta === -1 && typeof facts.studentId === 'string'
                && attendanceEvidence && !/(?:没|未|不|无|别|不要).{0,8}(?:来|上)/u.test(attendanceClause)
                && !/[？?]|(?:吗|么)\s*$/u.test(attendanceClause)) {
              const owned = await tx.student.findMany({ where: { teacherId: context.teacherId }, select: { id: true, name: true } });
              const names = owned.map(student => ({ id: student.id, name: decryptFieldValue(input.cipher, student.name) }));
              const target = names.find(student => student.id === facts.studentId);
              if (!target?.name || names.filter(student => student.name === target.name).length !== 1
                  || !sourceEvidenceMatchesStudent(unquoted, attendanceEvidence, target.name, names.filter(student => student.id !== target.id).map(student => student.name)))
                return err(validationError('请先明确是哪一位学生，未扣课', 'studentId'));
              const dayStart = new Date(Math.floor((clock.value.getTime() + 8 * 3600_000) / 86400_000) * 86400_000 - 8 * 3600_000);
              const candidates = await tx.schedule.findMany({ where: { teacherId: context.teacherId, type: 'lesson',
                classFormat: 'one_to_one', status: { in: ['planned', 'extra'] }, scheduledStartTs: { gte: dayStart, lt: new Date(dayStart.getTime() + 86400_000) },
                scheduledEndTs: { lte: clock.value }, participants: { some: { teacherId: context.teacherId, studentId: facts.studentId } } },
                include: { participants: true }, take: 2 });
              if (candidates.length > 1) return err(validationError('今天有多节匹配课程，请先确认要完成哪一节', 'lessonId'));
              if (candidates.length === 1 && candidates[0]!.participants.length === 1) completionScheduleId = candidates[0]!.id;
            }
            if (definition.name === 'lessons.complete' && Array.isArray(facts.absentStudents) && facts.absentStudents.length) {
              const schedule = typeof facts.lessonId === 'string' ? await tx.schedule.findFirst({where:{id:facts.lessonId,teacherId:context.teacherId},include:{participants:true}}) : null;
              const students = schedule ? await tx.student.findMany({where:{teacherId:context.teacherId,id:{in:schedule.participants.map(p=>p.studentId)}},select:{id:true,name:true}}) : [];
              const names = students.map(student=>({id:student.id,name:decryptFieldValue(input.cipher,student.name)}));
              if (facts.absentStudents.some(item => {
                if (!item || typeof item !== 'object' || typeof item.evidence !== 'string' || typeof item.studentId !== 'string') return true;
                const student = names.find(row=>row.id===item.studentId);
                return !student || !sourceEvidenceMatchesStudent(sourceText,item.evidence,student.name,names.filter(row=>row.id!==student.id).map(row=>row.name));
              })) return err(validationError('缺勤依据必须来自本轮原文并对应所选学生', 'evidence'));
            }
          }
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${context.teacherId}))::text`;
          const previous = await tx.aiWriteReceipt.findUnique({ where: { teacherId_requestKey: { teacherId: context.teacherId, requestKey } } });
          if (previous) {
            if (previous.undoneAtTs) return err(internalError('该写入已撤回，请发送新的明确要求'));
            const stored = decryptJsonFieldValue(input.cipher, previous.patch);
            const result = object(stored) && object(stored.result) ? stored.result : null;
            // Older receipts lack a saved flag and cannot prove that the business write succeeded.
            if (!result) return err(internalError('旧回执缺少保存结果，请核对工作区，未重复写入'));
            return ok({ ...result, writeId: previous.id, summary: decryptFieldValue(input.cipher, previous.summary), executionSource: 'agent-autosave', saved: result.saved !== false });
          }
          const before = await captureBusiness(tx, context.teacherId);
          const editedContent = definition.name === 'content.update'
            ? before.TeachingContentDocument?.find(row => row.id === facts.id) : undefined;
          // All nested feature transactions join this outer transaction; nothing can commit early.
          const client = new Proxy(tx, { get(target, key) {
            if (key === '$transaction') return (work: (tx: Prisma.TransactionClient) => Promise<unknown>) => work(tx);
            return Reflect.get(target, key);
          } }) as unknown as PrismaClient;
          const result = completionScheduleId
            ? await input.nested(client).execute('lessons.complete', { lessonId: completionScheduleId, absentStudents: [] }, context)
            : await input.nested(client).execute(definition.name, args, context);
          if (!result.ok) throw new Rollback(result);
          const value = result.value && typeof result.value === 'object' ? result.value as Record<string, unknown> : {};
          const executionId = input.requestScope?.split(':', 1)[0];
          if (executionId && editedContent && typeof editedContent.version === 'number' && typeof editedContent.updatedAtTs === 'string'
            && value.id === editedContent.id && value.version === editedContent.version + 1 && typeof value.updatedAt === 'string') {
            await supersedeEditedContentSources(tx, { teacherId: context.teacherId, executionId }, editedContent.id,
              new Date(editedContent.updatedAtTs).toISOString(), value.updatedAt);
          }
          const receipt = await writeReversibleReceipt(tx, input.cipher, { teacherId: context.teacherId, requestKey, before, now: clock.value, result: value,
            summary: definition.name.startsWith('lessons.') ? String(value.summary) : definition.name === 'payments.recordDebt' ? `欠费 ${(value.entry as { amountCents: number }).amountCents / 100} 元已记录` : value.saved === false ? '草稿已保留，正式反馈尚未保存' : definition.name.startsWith('feedback.') ? '家长反馈草稿已保存' : '教学内容已保存' });
          return ok({ ...value, ...receipt, executionSource: 'agent-autosave', saved: value.saved !== false });
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30000 });
      } catch (cause) { return cause instanceof Rollback ? cause.result : err(internalError('本次内容未保存，请稍后重试')); }
    });
  } };
}
