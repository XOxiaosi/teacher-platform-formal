import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { err, notFound, ok, validationError } from '@teacher-platform/contracts';
import { createPendingActionService, type ActionTokenSigner } from '../../features/pending-action/index.js';
import { createLessonStatusFixUseCase } from '../use-cases/lesson-status-fix/index.js';
import type { CorrectableLessonStatus } from '../use-cases/lesson-status-fix/types.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import { decryptFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import type { ToolRegistry } from '../../shared/tool-registry/types.js';

const ACTION = 'lessons.correctStatus' as const;
const TOOL = 'lessons.statusCorrection.prepare';
const statusLabels: Record<CorrectableLessonStatus, string> = { attended: '出勤', absent: '缺勤' };

interface Options {
  getClient: () => Promise<PrismaClient>;
  teacherId: string;
  conversationId: string;
  signer: ActionTokenSigner;
  cipher: FieldCipher;
}

function plain(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parse(value: unknown): { lessonId: string; targetStatus: CorrectableLessonStatus; deductionUnits?: number; reason: string } | null {
  if (!plain(value) || Object.keys(value).some(key => !['lessonId', 'targetStatus', 'deductionUnits', 'reason'].includes(key))
    || typeof value.lessonId !== 'string' || !value.lessonId.trim() || value.lessonId.length > 128
    || (value.targetStatus !== 'attended' && value.targetStatus !== 'absent')
    || typeof value.reason !== 'string' || !value.reason.trim() || value.reason.trim().length > 500
    || (value.deductionUnits !== undefined && (!Number.isSafeInteger(value.deductionUnits) || (value.deductionUnits as number) < 0 || (value.deductionUnits as number) > 2_147_483_647))) return null;
  return { lessonId: value.lessonId, targetStatus: value.targetStatus, ...(value.deductionUnits !== undefined ? { deductionUnits: value.deductionUnits as number } : {}), reason: value.reason.trim() };
}

export async function previewLessonStatusCorrectionProposal(db: PrismaClient | Prisma.TransactionClient,
  cipher: FieldCipher, teacherId: string, args: unknown) {
  const input = parse(args);
  if (!input) return err(validationError('请提供课次编号、目标出勤状态和更正原因；未知历史扣课量需明确填写', 'arguments'));
  const corrections = createLessonStatusFixUseCase({ getClient: async () => db, cipher });
  const preview = await corrections.previewLessonStatusCorrection({
    teacherId, lessonId: input.lessonId, targetStatus: input.targetStatus,
    ...(input.deductionUnits !== undefined ? { deductionUnits: input.deductionUnits } : {}),
  });
  if (!preview.ok) return preview;
  const { lesson, fromStatus, toStatus, expectedLessonUpdatedAt, balanceBefore, balanceAfter, plannedLedgerEntry, deductionUnits } = preview.value;
  const student = await db.student.findFirst({ where: { id: lesson.studentId, teacherId }, select: { name: true } });
  if (!student) return err(notFound('课次所属学生不存在'));
  const name = decryptFieldValue(cipher, student.name);
  const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' }).format(lesson.date);
  const balanceDelta = balanceAfter.remaining - balanceBefore.remaining;
  const ledgerSummary = plannedLedgerEntry
    ? `账本流水 ${plannedLedgerEntry.lessonDelta > 0 ? '+' : ''}${plannedLedgerEntry.lessonDelta} 次`
    : balanceDelta !== 0 ? '兼容旧记录的余额投影，无账本流水' : '无账本流水';
  const summary = `${name} ${date}（北京时间）：${statusLabels[fromStatus]}更正为${statusLabels[toStatus]}；课时余额 ${balanceBefore.remaining}→${balanceAfter.remaining}（余额变化 ${balanceDelta > 0 ? '+' : ''}${balanceDelta} 次；${ledgerSummary}）；原因：${input.reason}`;
  if (summary.length > 1_000) return err(validationError('无法生成完整课次更正确认卡，请联系平台处理'));
  return ok({
    parameters: { lessonId: input.lessonId, fromStatus, targetStatus: toStatus,
      expectedLessonUpdatedAt: expectedLessonUpdatedAt.toISOString(), expectedBalance: balanceBefore.remaining, plannedLedgerEntry,
      ...(deductionUnits !== undefined ? { deductionUnits } : {}), reason: input.reason },
    beforeSummary: `${name}当前状态：${statusLabels[fromStatus]}；课次版本 ${expectedLessonUpdatedAt.toISOString()}`,
    summary,
  });
}

/** Only reads the lesson and balance. The generic pending action is the sole
 * assistant confirmation artifact; no correction row exists until confirmation. */
export function registerLessonStatusCorrectionProposal(registry: ToolRegistry, options: Options): void {
  registry.register({
    name: TOOL,
    sideEffect: 'create',
    description: '为已完成课程中的一位学生准备出勤状态更正确认卡；准备时只读取课次和余额，确认前不创建更正记录、不改状态、不写账本。必须提供课次 ID、目标状态和更正原因；历史扣课量未知时还要明确给出原扣课数',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        lessonId: { type: 'string', description: '先从 lessons.list 获取课次 ID' },
        targetStatus: { type: 'string', enum: ['attended', 'absent'] },
        deductionUnits: { type: 'integer', minimum: 0, maximum: 2_147_483_647, description: '缺勤更正为出勤时的原扣课数；若正式历史记录可确认则可以省略' },
        reason: { type: 'string', minLength: 1, maxLength: 500 },
      }, required: ['lessonId', 'targetStatus', 'reason'],
    },
  }, async (args, context) => {
    if (context.teacherId !== options.teacherId) return err(notFound('会话不存在'));
    const db = await options.getClient();
    const preview = await previewLessonStatusCorrectionProposal(db, options.cipher, options.teacherId, args);
    if (!preview.ok) return preview;
    const { parameters, beforeSummary, summary } = preview.value;
    const now = await createDatabaseTrustedClock(db).now();
    if (!now.ok) return now;
    if (!(now.value instanceof Date) || Number.isNaN(now.value.getTime())) return err(validationError('可信时间无效，请稍后重试'));
    const candidateKey = `proposal:${createHash('sha256').update(JSON.stringify([options.teacherId, options.conversationId, ACTION, parameters])).digest('hex')}`;
    const previous = await db.pendingAction.findMany({ where: {
      teacherId: options.teacherId, conversationId: options.conversationId, toolCallId: { startsWith: candidateKey },
    }, orderBy: { createdAtTs: 'desc' }, select: { toolCallId: true, status: true, expiresAtTs: true } });
    const reusable = previous.find(row => row.status === 'consumed' || row.status === 'executing'
      || (row.status === 'pending' && row.expiresAtTs > now.value));
    const toolCallId = reusable?.toolCallId ?? `${candidateKey}:${previous.length}`;
    const pending = createPendingActionService({ prisma: db, cipher: options.cipher, actionTokenSigner: options.signer,
      conversationOwner: { async getOwnedConversation(owner) {
        const row = await db.conversation.findFirst({ where: { id: owner.conversationId, teacherId: owner.teacherId, status: 'active' } });
        return row ? ok({ id: row.id, status: row.status }) : err(notFound('会话不存在'));
      } },
    });
    const created = await pending.createPendingAction({
      teacherId: options.teacherId, conversationId: options.conversationId, toolCallId, actionName: ACTION,
      target: { type: 'Lesson', id: parameters.lessonId }, parameters, beforeSummary, afterSummary: summary,
    });
    if (!created.ok) return created;
    return ok({ pendingActionId: created.value.pendingAction.id, toolCallId: created.value.pendingAction.toolCallId, summary,
      status: created.value.pendingAction.status === 'consumed' ? 'already_saved'
        : created.value.pendingAction.status === 'pending' ? 'pending_confirmation' : created.value.pendingAction.status,
      saved: created.value.pendingAction.status === 'consumed' });
  });
}
