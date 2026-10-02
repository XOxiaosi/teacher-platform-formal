import { err, internalError, ok, validationError } from '@teacher-platform/contracts';
import type { ConfirmPendingActionResult } from '../../confirmation/types.js';
import type { CreateConfirmPendingActionUseCaseOptions, ConfirmPendingActionUseCase } from './types.js';

type ConfirmTransactionOutcome =
  | { kind: 'confirmed'; value: ConfirmPendingActionResult }
  | { kind: 'expired' };

export function createConfirmPendingActionUseCase(
  options: CreateConfirmPendingActionUseCaseOptions,
): ConfirmPendingActionUseCase {
  return {
    async confirm(input) {
      const verified = options.actionTokenSigner.verify(input.actionToken);
      if (!verified.ok) return verified;
      if (verified.value.pendingActionId !== input.pendingActionId) {
        return err(validationError('actionToken 与待确认操作不匹配', 'actionToken'));
      }

      const transactionResult = await options.transaction.run<ConfirmTransactionOutcome>(
        async (context) => {
          const { pendingActions, registry, paymentReceipts, memberZeroReceipts } = context;
          // 按 teacher 读取状态。持久回执可重放，但不能绕过支付账本和零扣课记录的完整性校验。
          const existing = await pendingActions.getOwned({
            pendingActionId: input.pendingActionId,
            teacherId: input.teacherId,
          });
          if (!existing.ok) return existing;
          if (existing.value.status === 'consumed') {
            let verifiedReceipt;
            if (existing.value.actionName === 'payments.create') {
              verifiedReceipt = await paymentReceipts.findPaymentCreateReceipt({
                teacherId: input.teacherId, pendingActionId: existing.value.id,
              });
              if (!verifiedReceipt) return err(internalError('待确认操作执行失败'));
            } else if (existing.value.actionName === 'lessons.backfillMemberZero') {
              verifiedReceipt = await memberZeroReceipts.findMemberZeroReceipt(existing.value);
              if (!verifiedReceipt) return err(internalError('待确认操作执行失败'));
            }
            const receipt = await context.wechatReceipts.find({ conversationId: existing.value.conversationId, pendingActionId: existing.value.id });
            if (receipt) return ok({ kind: 'confirmed', value: { pendingAction: existing.value, result: receipt } });
            if (input.source === 'wechat') return err(internalError('微信确认结果暂不可回读'));
            if (verifiedReceipt) return ok({ kind: 'confirmed', value: { pendingAction: existing.value, result: verifiedReceipt } });
          }

          const databaseNow = await pendingActions.getDatabaseNow();
          if (!databaseNow.ok) return databaseNow;

          const claim = await pendingActions.claim({
            pendingActionId: input.pendingActionId,
            teacherId: input.teacherId,
            databaseNow: databaseNow.value,
          });
          if (!claim.ok) return claim;
          if (claim.value.kind === 'expired') return ok({ kind: 'expired' });
          const claimed = claim.value.pendingAction;

          const executor = registry.get(claimed.actionName);
          if (!executor.ok) return executor;
          const executed = await executor.value.execute({
            pendingActionId: claimed.id,
            teacherId: claimed.teacherId,
            target: { type: claimed.targetType, id: claimed.targetId },
            parameters: claimed.parameters,
          });
          if (!executed.ok) return executed;

          const consumed = await pendingActions.markConsumed({
            pendingActionId: claimed.id,
            teacherId: claimed.teacherId,
            databaseNow: databaseNow.value,
          });
          if (!consumed.ok) return consumed;

          await context.wechatReceipts.save({ conversationId: claimed.conversationId, teacherId: claimed.teacherId,
            pendingActionId: claimed.id, result: executed.value });

          return ok({
            kind: 'confirmed',
            value: { pendingAction: consumed.value, result: executed.value },
          });
        },
      );
      if (!transactionResult.ok) return transactionResult;
      if (transactionResult.value.kind === 'expired') {
        return err(validationError('待确认操作已过期', 'pendingActionId'));
      }
      return ok(transactionResult.value.value);
    },
  };
}
