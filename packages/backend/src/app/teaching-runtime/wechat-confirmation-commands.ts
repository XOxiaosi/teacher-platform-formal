import { err, internalError, notFound, ok, validationError, type CommonError, type Result } from '@teacher-platform/contracts';
import type { PendingActionService } from '../../features/pending-action/index.js';
import type { ConfirmPendingActionUseCase } from '../use-cases/confirm-pending-action/types.js';
import type { TrustedClock } from '../../shared/trusted-clock/index.js';
import type { WechatConfirmationCommandPort } from '../../features/wechat/types.js';
import { STUDENT_CREATE_REPLY_HINT } from '../confirmation/teaching-create-actions.js';
import { object } from './deferred-intent-format.js';

export function createWechatConfirmationCommands(options: {
  pendingActions: Pick<PendingActionService, 'getPendingAction' | 'listPendingForConversation'>;
  confirmPendingAction: ConfirmPendingActionUseCase;
  clock: TrustedClock;
  presentedActionIds?: (input: { teacherId: string; conversationId: string; externalConversationId: string; externalMessageId: string; channelIdentityId?: string }) => Promise<Result<string[], CommonError>>;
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
    if (!confirmed.ok) {
      const pending = action.value.pendingAction;
      if (pending.actionName === 'assistant.intent' && object(pending.parameters) && pending.parameters.toolName === 'students.create.prepare'
        && confirmed.error.code === 'VALIDATION_ERROR' && ['name', 'grade'].includes(confirmed.error.field ?? ''))
        return err({ ...confirmed.error, message: `${confirmed.error.message}。${STUDENT_CREATE_REPLY_HINT}` });
      return confirmed;
    }
    return ok({ summary: confirmed.value.result.summary, references: confirmed.value.result.references });
  }

  async function listPending(input: { teacherId: string; conversationId: string }) {
    const now = await options.clock.now();
    if (!now.ok) return now;
    if (!(now.value instanceof Date) || Number.isNaN(now.value.getTime())) return err(internalError('TrustedClock 返回无效时间'));
    const listed = await options.pendingActions.listPendingForConversation({ ...input, activeAt: now.value, limit: 20 });
    if (!listed.ok) return listed;
    return ok(listed.value.map(action => ({ pendingActionId: action.id, summary: action.afterSummary })));
  }
  return {
    listPending,
    async resolvePresentedSelection(input) {
      if (!options.presentedActionIds) return ok(null);
      const listed = await listPending({ teacherId: input.teacherId, conversationId: input.conversationId });
      if (!listed.ok) return listed;
      // Never infer authorization from existence alone: the full card must have
      // been delivered to this bound private chat, and still be the active revision.
      const presented = await options.presentedActionIds(input);
      if (!presented.ok) return presented;
      const visible = new Set(presented.value);
      const eligible = listed.value.filter(action => visible.has(action.pendingActionId));
      if (listed.value.length > 1) return err(validationError('当前有多项待确认事项，请回复“待确认”，再用该事项附注中的确认指令选择；本次未保存', 'pendingActionId'));
      if (!listed.value.length && visible.size === 1) {
        const pendingActionId = [...visible][0];
        const previous = await ownedAction({ teacherId: input.teacherId, conversationId: input.conversationId, pendingActionId });
        if (previous.ok && previous.value.pendingAction.status === 'consumed') return ok({ pendingActionId });
      }
      return ok(eligible.length === 1 ? { pendingActionId: eligible[0].pendingActionId } : null);
    },
    confirm: input => execute(input, false),
    readResult: input => execute(input, true),
  };
}
