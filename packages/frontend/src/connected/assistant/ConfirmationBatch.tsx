import type { ConfirmationStatus, ConfirmationTurnDto } from '../../api/conversations';
import type { CommonError } from '../../api/types';
import { confirmationActionLabel, isConfirmationEligible, isConfirmableActionName } from './confirmation-actions';
import * as React from 'react';

export interface ConfirmationBatchItemState {
  status?: ConfirmationStatus;
  busy?: boolean;
  error?: string | CommonError | null;
  receipt?: string;
}

export interface ConfirmationBatchProps {
  turns: ConfirmationTurnDto[];
  itemStates?: Record<string, ConfirmationBatchItemState | undefined>;
  receipts?: Record<string, string>;
  onConfirm: (selectedActionIds: string[], selectedTurns: ConfirmationTurnDto[]) => void;
  onRequestChanges?: (turns: ConfirmationTurnDto[]) => void;
  requestChangesError?: string;
  requestChangesBusy?: boolean;
  title?: string;
}

const EMPTY_ITEM_STATES: Record<string, ConfirmationBatchItemState | undefined> = {};

function actionLabel(actionName: string): string {
  return confirmationActionLabel(actionName);
}

function errorMessage(error: string | CommonError | null | undefined): string | null {
  return typeof error === 'string' ? error : error?.message ?? null;
}

function statusLabel(status: ConfirmationStatus, error: string | null): string {
  if (error) return '需重试';
  if (status === 'consumed') return '已保存';
  if (status === 'running') return '处理中';
  if (status === 'cancelled') return '已取消';
  if (status === 'expired') return '已过期';
  return '待确认';
}

function isEligible(turn: ConfirmationTurnDto, status: ConfirmationStatus): boolean {
  return isConfirmationEligible(turn, status);
}

export function ConfirmationBatch({ turns, itemStates = EMPTY_ITEM_STATES, receipts = {}, onConfirm, onRequestChanges, requestChangesError, requestChangesBusy = false, title = '确认这些教学安排' }: ConfirmationBatchProps) {
  const initialized = React.useRef(false);
  const knownActionIds = React.useRef<Set<string>>(new Set());
  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(() => new Set(
    turns.filter(turn => {
      const state = itemStates[turn.actionId];
      return isEligible(turn, state?.status ?? turn.status);
    }).map(turn => turn.actionId),
  ));

  React.useEffect(() => {
    setSelectedIds(previous => {
      const eligibleIds = new Set(turns.filter(turn => isEligible(turn, itemStates[turn.actionId]?.status ?? turn.status)).map(turn => turn.actionId));
      const next = initialized.current
        ? new Set([...previous].filter(id => eligibleIds.has(id)))
        : new Set(eligibleIds);
      if (initialized.current) {
        eligibleIds.forEach(id => { if (!knownActionIds.current.has(id)) next.add(id); });
      }
      initialized.current = true;
      knownActionIds.current = new Set(turns.map(turn => turn.actionId));
      if (next.size === previous.size && [...next].every(id => previous.has(id))) return previous;
      return next;
    });
  }, [itemStates, turns]);

  if (turns.length === 0) return null;

  const toggle = (actionId: string, checked: boolean) => {
    setSelectedIds(previous => {
      const next = new Set(previous);
      if (checked) next.add(actionId); else next.delete(actionId);
      return next;
    });
  };

  const selectedTurns = turns.filter(turn => selectedIds.has(turn.actionId) && isEligible(turn, itemStates[turn.actionId]?.status ?? turn.status));
  const selectedItemBusy = selectedTurns.some(turn => Boolean(itemStates[turn.actionId]?.busy) || (itemStates[turn.actionId]?.status ?? turn.status) === 'running');
  const confirmSelected = () => {
    const confirmableTurns = turns.filter(turn => {
      if (!selectedIds.has(turn.actionId)) return false;
      const state = itemStates[turn.actionId];
      const status = state?.status ?? turn.status;
      return isEligible(turn, status) && !state?.busy && status !== 'running';
    });
    if (confirmableTurns.length === 0) return;
    onConfirm(confirmableTurns.map(turn => turn.actionId), confirmableTurns);
  };
  const revisable = turns.some(turn => isConfirmableActionName(turn.actionName)
    && (itemStates[turn.actionId]?.status ?? turn.status) === 'pending');
  return <section className="assistant-confirmation-batch" aria-label={title}>
    <header className="assistant-confirmation-batch-heading">
      <div><h3>{title}</h3><p>逐项核对后，一次确认选中的项目。</p></div>
      <span>{selectedTurns.length}/{turns.length} 项</span>
    </header>
    <div className="assistant-confirmation-batch-list">
      {turns.map(turn => {
        const state = itemStates[turn.actionId];
        const status = state?.status ?? turn.status;
        const error = errorMessage(state?.error ?? turn.error);
        const busy = Boolean(state?.busy) || status === 'running';
        const eligible = isEligible(turn, status);
        const selectable = eligible && !busy;
        const unavailableLabel = status === 'pending' && !isConfirmableActionName(turn.actionName)
          ? '无法确认' : status === 'pending' && !eligible ? '已过期' : statusLabel(status, error);
        const id = `confirmation-batch-${turn.actionId}`;
        return <label className={`assistant-confirmation-batch-item${selectable ? '' : ' is-complete'}`} key={turn.actionId} htmlFor={id}>
          <input id={id} type="checkbox" checked={selectedIds.has(turn.actionId)} disabled={!selectable} onChange={event => toggle(turn.actionId, event.target.checked)} />
          <span className="assistant-confirmation-batch-copy"><strong>{actionLabel(turn.actionName)}</strong><span>{turn.afterSummary}</span>{error && <small role="alert">{error}</small>}</span>
          <span className={`assistant-confirmation-batch-status status-${unavailableLabel.replace(/[^\u4e00-\u9fff\w]+/g, '-')}`}>{busy ? '正在确认' : status === 'consumed' ? (receipts[turn.actionId] || '已保存') : unavailableLabel}</span>
        </label>;
      })}
    </div>
    <div className="assistant-confirmation-batch-actions">
      <button type="button" className="assistant-confirmation-batch-submit" disabled={selectedTurns.length === 0 || selectedItemBusy} onClick={confirmSelected}>
        确认选中的 {selectedTurns.length} 项
      </button>
      {onRequestChanges && revisable && <button type="button" className="assistant-confirmation-batch-revise" disabled={selectedItemBusy || requestChangesBusy} onClick={() => onRequestChanges(turns)}>{requestChangesBusy ? '正在准备…' : '修改'}</button>}
    </div>
    {requestChangesError && <p role="alert" className="assistant-confirmation-batch-revise-error">{requestChangesError}</p>}
  </section>;
}
