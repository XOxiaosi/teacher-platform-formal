import { Prisma, type PrismaClient } from '@prisma/client';
import { err, internalError, notFound, ok, validationError } from '@teacher-platform/contracts';
import { decryptFieldValue, decryptJsonFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import type { ToolRegistry } from '../../shared/tool-registry/types.js';
import { restoreWrite } from './reversible-write.js';
import type { createAiOperations } from './ai-operations.js';

async function conversationWriteIds(db: Prisma.TransactionClient, cipher: FieldCipher, teacherId: string, conversationId: string) {
  const turns = await db.conversationTurn.findMany({ where: { teacherId, conversationId }, select: { toolResults: true } });
  const ids = new Set<string>();
  const collect = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(collect); return; }
    const row = value as Record<string, unknown>;
    if (typeof row.writeId === 'string') ids.add(row.writeId);
    Object.values(row).forEach(collect);
  };
  for (const turn of turns) collect(decryptJsonFieldValue(cipher, turn.toolResults));
  return [...ids];
}

export function registerOperationTools(registry: ToolRegistry, options: { getClient: () => Promise<PrismaClient>; cipher: FieldCipher;
  teacherId: string; conversationId: string; requestId: string; report: ReturnType<typeof createAiOperations>['report'];
  writeGuard: (tx: Prisma.TransactionClient) => Promise<void> }) {
  registry.register({ name: 'writes.list', sideEffect: 'read', description: '读取当前对话最近50笔真实保存回执（writeId、摘要、是否已撤回）。撤回指定学生或多笔时先查这里；流水ID、学生ID不能当writeId。',
    parameters: { type: 'object', properties: {}, additionalProperties: false } }, async (_raw, context) => {
    if (context.teacherId !== options.teacherId) return err(notFound('会话不存在'));
    const db = await options.getClient();
    const ids = await conversationWriteIds(db, options.cipher, options.teacherId, options.conversationId);
    const rows = await db.aiWriteReceipt.findMany({ where: { teacherId: options.teacherId, id: { in: ids } }, orderBy: [{createdAtTs:'desc'},{id:'desc'}], take: 50 });
    return ok({ items: rows.map(row=>({writeId:row.id,summary:decryptFieldValue(options.cipher,row.summary),undone:row.undoneAtTs!==null,createdAt:row.createdAtTs})) });
  });
  registry.register({ name: 'writes.undo', sideEffect: 'create', description: '撤回最近一条写入，或按回执writeId撤回指定写入；不需要确认。后续修改冲突时先撤回后续写入。',
    parameters: { type: 'object', additionalProperties: false, properties: { writeId: { type: 'string' } } } }, async (raw, context) => {
    if (context.teacherId !== options.teacherId) return err(notFound('写入不存在'));
    const args = raw as Record<string, unknown>;
    if (!args || Object.keys(args).some(k => k !== 'writeId') || args.writeId !== undefined && (typeof args.writeId !== 'string' || !args.writeId.trim())) return err(validationError('撤回编号无效'));
    try {
      const db = await options.getClient();
      return await db.$transaction(async tx => {
        await options.writeGuard(tx);
        // Retrying "latest" within the same teacher message must not undo another write.
        const eventKey = `undo:${options.requestId}:${args.writeId ?? 'latest'}`;
        const previous = await tx.conversationTurn.findFirst({ where: { teacherId: options.teacherId, conversationId: options.conversationId, eventKey } });
        if (previous) return ok({ saved: true, summary: '该撤回请求已执行，未重复撤回', executionSource: 'agent-autosave' });
        let writeId = args.writeId as string | undefined;
        if (!writeId) {
          const ids = await conversationWriteIds(tx, options.cipher, options.teacherId, options.conversationId);
          const latest = await tx.aiWriteReceipt.findFirst({ where: { teacherId: options.teacherId, id: { in: ids }, undoneAtTs: null }, orderBy: [{createdAtTs:'desc'},{id:'desc'}] });
          if (!latest) return err(notFound('本次对话没有可撤回的写入，请说明要撤回哪一条'));
          writeId = latest.id;
        }
        const result = await restoreWrite(tx, options.cipher, options.teacherId, writeId);
        const { encryptFieldValue, encryptJsonFieldValue } = await import('../../shared/field-encryption/index.js');
        await tx.conversationTurn.create({ data: { teacherId: options.teacherId, conversationId: options.conversationId,
          eventKey, eventKind: 'ai_undo_receipt', role: 'tool', content: encryptFieldValue(options.cipher, result.summary), toolResults: encryptJsonFieldValue(options.cipher, result) } });
        return ok(result);
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch { return err(internalError('未能撤回：数据可能已有后续修改或关联，请先核对并撤回后续写入')); }
  });
  registry.register({ name: 'support.reportAnomaly', sideEffect: 'create', description: '教师要求“上报异常”时登记平台支持问题；只记请求编号和异常类型，不附带学生原文。与家长反馈无关。',
    parameters: { type: 'object', properties: {}, additionalProperties: false } }, async (_raw, context) => {
    if (context.teacherId !== options.teacherId) return err(notFound('会话不存在'));
    try { const reported = await options.report({ teacherId: options.teacherId, requestId: options.requestId, kind: 'teacher_report' });
      return ok({ saved: reported.saved, summary: reported.summary }); }
    catch { return err(internalError('异常上报未能保存，请重试')); }
  });
}
