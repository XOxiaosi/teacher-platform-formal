import { Prisma } from '@prisma/client';
import type { CommonError, Result } from '@teacher-platform/contracts';
import { err, internalError } from '@teacher-platform/contracts';
import { createPendingActionExecutionStore } from '../../features/pending-action/index.js';
import { createDatabaseConfirmableActionRegistry } from './database-confirmable-action-registry.js';
import { createFieldCipherFromEnv, decryptJsonFieldValue, encryptFieldValue, encryptJsonFieldValue } from '../../shared/field-encryption/index.js';
import { readHistoricalMemberZeroReceipt } from '../teaching-runtime/historical-member-zero-proposal.js';
import type {
  ConfirmationTransactionPort,
  CreateConfirmationTransactionPortOptions,
  PaymentConfirmationReceiptStore,
  WechatConfirmationReceiptStore,
} from './types.js';

class ConfirmationRollback extends Error {
  constructor(readonly result: Result<unknown, CommonError>) {
    super('confirmation transaction rollback');
  }
}

function createPaymentConfirmationReceiptStore(
  tx: Prisma.TransactionClient,
): PaymentConfirmationReceiptStore {
  return {
    async findPaymentCreateReceipt({ teacherId, pendingActionId }) {
      const payment = await tx.payment.findUnique({
        where: {
          teacherId_clientRequestId: {
            teacherId,
            clientRequestId: `agent-confirmed:${pendingActionId}`,
          },
        },
        select: { id: true, studentId: true, amount: true, lessonCount: true },
      });
      if (!payment) return null;
      const ledgerEntry = await tx.lessonLedgerEntry.findUnique({
        where: { paymentId: payment.id },
        select: {
          teacherId: true,
          studentId: true,
          entryType: true,
          lessonDelta: true,
          amount: true,
          paymentId: true,
        },
      });
      if (
        !ledgerEntry
        || ledgerEntry.teacherId !== teacherId
        || ledgerEntry.studentId !== payment.studentId
        || ledgerEntry.entryType !== 'purchase'
        || ledgerEntry.lessonDelta !== payment.lessonCount
        || ledgerEntry.amount !== payment.amount
        || ledgerEntry.paymentId !== payment.id
      ) return null;
      return {
        summary: `已为学生创建缴费记录：金额 ${payment.amount} 元、课时 ${payment.lessonCount} 节`,
        references: [{ type: 'Payment', id: payment.id }],
      };
    },
  };
}

function createWechatConfirmationReceiptStore(tx: Prisma.TransactionClient, cipher: ReturnType<typeof createFieldCipherFromEnv>): WechatConfirmationReceiptStore {
  const eventKey = (pendingActionId: string) => `pending-action-result:${pendingActionId}`;
  return {
    async find({ conversationId, pendingActionId }) {
      const row = await tx.conversationTurn.findFirst({ where: { conversationId, eventKey: eventKey(pendingActionId), eventKind: 'pending_action_confirmation_result' } });
      if (!row) return null;
      const payload = decryptJsonFieldValue(cipher, row.toolResults) as { pendingActionId?: unknown; result?: unknown } | null;
      if (!payload || payload.pendingActionId !== pendingActionId || !payload.result || typeof payload.result !== 'object') return null;
      const result = payload.result as { summary?: unknown; references?: unknown };
      if (typeof result.summary !== 'string' || !Array.isArray(result.references)
        || !result.references.every(ref => ref && typeof ref === 'object' && typeof (ref as { type?: unknown }).type === 'string' && typeof (ref as { id?: unknown }).id === 'string')) return null;
      return result as Parameters<WechatConfirmationReceiptStore['save']>[0]['result'];
    },
    async save({ conversationId, teacherId, pendingActionId, result }) {
      const now = await tx.$queryRaw<Array<{ now: Date }>>`SELECT CURRENT_TIMESTAMP AS "now"`;
      await tx.conversationTurn.create({ data: {
        conversationId, teacherId, role: 'tool', eventKey: eventKey(pendingActionId), eventKind: 'pending_action_confirmation_result',
        content: encryptFieldValue(cipher, result.summary),
        toolResults: encryptJsonFieldValue(cipher, { version: 1, pendingActionId, result }), createdAtTs: now[0]!.now,
      } });
    },
  };
}

export function createConfirmationTransactionPort(
  options: CreateConfirmationTransactionPortOptions,
): ConfirmationTransactionPort {
  const cipher = options.cipher ?? createFieldCipherFromEnv();
  const registryFactory = options.registryFactory ?? ((tx) => createDatabaseConfirmableActionRegistry(tx, { cipher }));

  return {
    async run<T>(work: Parameters<ConfirmationTransactionPort['run']>[0]) {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        try {
          const client = options.getClient ? await options.getClient() : options.rawPrisma;
          return await client.$transaction(async (tx) => {
            const result = await work({
              pendingActions: createPendingActionExecutionStore(tx),
              registry: registryFactory(tx),
              paymentReceipts: createPaymentConfirmationReceiptStore(tx),
              memberZeroReceipts: { findMemberZeroReceipt: action =>
                readHistoricalMemberZeroReceipt(tx, action, cipher) },
              wechatReceipts: createWechatConfirmationReceiptStore(tx, cipher),
            });
            if (!result.ok) throw new ConfirmationRollback(result);
            return result as Result<T, CommonError>;
          }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        } catch (caught) {
          if (caught instanceof ConfirmationRollback) {
            return caught.result as Result<T, CommonError>;
          }
          if (caught instanceof Prisma.PrismaClientKnownRequestError && caught.code === 'P2034' && attempt < 3) continue;
          return err(internalError('待确认操作执行失败'));
        }
      }
      return err(internalError('待确认操作执行失败'));
    },
  };
}
