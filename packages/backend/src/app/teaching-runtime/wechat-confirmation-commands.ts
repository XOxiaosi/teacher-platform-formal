import { err, internalError, notFound, ok, validationError } from '@teacher-platform/contracts';
import type { PendingActionService } from '../../features/pending-action/index.js';
import type { ConfirmPendingActionUseCase } from '../use-cases/confirm-pending-action/types.js';
import type { TrustedClock } from '../../shared/trusted-clock/index.js';
import type { WechatConfirmationCommandPort } from '../../features/wechat/types.js';

export function createWechatConfirmationCommands(options: {
  pendingActions: Pick<PendingActionService, 'getPendingAction' | 'listPendingForConversation'>;
  confirmPendingAction: ConfirmPendingActionUseCase;
  clock: TrustedClock;
}): WechatConfirmationCommandPort {
  async function ownedAction(input: { teacherId: string; conversationId: string; pendingActionId: string }) {
    const found = await options.pendingActions.getPendingAction({ teacherId: input.teacherId, pendingActionId: input.pendingActionId });
    if (!found.ok) return found;
    if (found.value.pendingAction.conversationId !== input.conversationId) return err(notFound('该私聊中没有此待确认操作'));
    return found;
  }

  async function execute(input: { teacherId: string; conversationId: string; pendingActionId: string }, readOnly: boolean) {
    const action = await ownedAction(input);
    if (!action.ok) return action;
    if (readOnly && action.value.pendingAction.status !== 'consumed') return err(validationError('该操作尚未完成，当前没有可回看的结果', 'pendingActionId'));
    if (!readOnly && action.value.pendingAction.status !== 'pending' && action.value.pendingAction.status !== 'consumed') {
      return err(validationError('该待确认操作已取消、过期或正在处理', 'pendingActionId'));
    }
    const confirmed = await options.confirmPendingAction.confirm({ teacherId: input.teacherId,
      pendingActionId: input.pendingActionId, actionToken: action.value.actionToken, source: 'wechat' });
    if (!confirmed.ok) return confirmed;
    return ok({ summary: confirmed.value.result.summary, references: confirmed.value.result.references });
  }

  return {
    async listPending(input) {
      const now = await options.clock.now();
      if (!now.ok) return now;
      if (!(now.value instanceof Date) || Number.isNaN(now.value.getTime())) return err(internalError('TrustedClock 返回无效时间'));
      const listed = await options.pendingActions.listPendingForConversation({ ...input, activeAt: now.value, limit: 20 });
      if (!listed.ok) return listed;
      return ok(listed.value.map(action => ({ pendingActionId: action.id, summary: action.afterSummary })));
    },
    confirm: input => execute(input, false),
    readResult: input => execute(input, true),
  };
}
