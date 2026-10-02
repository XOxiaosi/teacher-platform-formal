import { useEffect, useState } from 'react';
import type { FeedbackBoardItem, FeedbackCategory, FeedbackPriority, FeedbackStatus } from '../api/adminFeedback';
import { formatDateTime } from '../shared/date-format';
import { FeedbackReplyEditor } from './FeedbackReplyEditor';
import { FLOW_ORDER, statusLabels, priorityLabels, categoryLabels } from './feedback-board-labels';

/** 关联工件草稿（与 FeedbackBoardItem.linked* 同语义，输入框值用空串表示「无」）。 */
export interface LinkDraft {
  linkedDesignDoc: string;
  linkedTaskId: string;
  linkedCommitSha: string;
}

interface FeedbackRowProps {
  onReplySaved: (item: FeedbackBoardItem) => void;
  item: FeedbackBoardItem;
  expanded: boolean;
  updating: boolean;
  onToggle: () => void;
  onStatusChange: (next: FeedbackStatus) => void;
  onSaveLinks: (draft: LinkDraft) => void;
}

export function FeedbackRow({ item, expanded, updating, onToggle, onStatusChange, onSaveLinks, onReplySaved }: FeedbackRowProps) {
  const nextStatuses = nextFlowStatuses(item.status);
  return (
    <>
      <tr className="feedback-row">
        <td data-label="时间"><time dateTime={item.occurredAtTs}>{formatDateTime(item.occurredAtTs)}</time></td>
        <td data-label="原话" className="feedback-quote-cell">{truncate(item.verbatimQuote, 40)}</td>
        <td data-label="意图" className="feedback-intent-cell">{item.parsedIntent ?? '—'}</td>
        <td data-label="分类"><span className="feedback-category">{categoryLabel(item.category)}</span></td>
        <td data-label="优先级"><PriorityBadge priority={item.priority} /></td>
        <td data-label="状态"><StatusBadge status={item.status} /></td>
        <td data-label="操作">
          <button type="button" className="secondary-action feedback-toggle" onClick={onToggle}>
            {expanded ? '收起' : '详情'}
          </button>
        </td>
      </tr>
      {expanded ? (
        <tr className="feedback-detail-row">
          <td colSpan={7}>
            <FeedbackDetail
              item={item}
              updating={updating}
              nextStatuses={nextStatuses}
              onStatusChange={onStatusChange}
              onSaveLinks={onSaveLinks}
              onReplySaved={onReplySaved}
            />
          </td>
        </tr>
      ) : null}
    </>
  );
}

function FeedbackDetail({
  item,
  updating,
  nextStatuses,
  onStatusChange,
  onSaveLinks,
  onReplySaved,
}: {
  onReplySaved: (item: FeedbackBoardItem) => void;
  item: FeedbackBoardItem;
  updating: boolean;
  nextStatuses: FeedbackStatus[];
  onStatusChange: (next: FeedbackStatus) => void;
  onSaveLinks: (draft: LinkDraft) => void;
}) {
  return (
    <div className="feedback-detail">
      <dl className="feedback-detail-dl">
        <div>
          <dt>原话</dt>
          <dd className="feedback-verbatim">{item.verbatimQuote}</dd>
        </div>
        <div>
          <dt>上下文摘要</dt>
          <dd>{item.contextSummary ?? '—'}</dd>
        </div>
        <div>
          <dt>解析意图</dt>
          <dd>{item.parsedIntent ?? '—'}</dd>
        </div>
        <div>
          <dt>发生时间</dt>
          <dd><time dateTime={item.occurredAtTs}>{formatDateTime(item.occurredAtTs)}</time></dd>
        </div>
        <div>
          <dt>来源</dt>
          <dd>{sourceText(item)}</dd>
        </div>
        <div>
          <dt>创建 / 更新</dt>
          <dd>{formatDateTime(item.createdAtTs)} / {formatDateTime(item.updatedAtTs)}</dd>
        </div>
        <div>
          <dt>关联</dt>
          <dd>{linkedText(item)}</dd>
        </div>
      </dl>

      <LinkEditor item={item} updating={updating} onSaveLinks={onSaveLinks} />
      {item.sourceType === 'support_form' && <FeedbackReplyEditor item={item} onSaved={onReplySaved} />}

      <div className="feedback-flow-actions">
        <span className="admin-action-tip">状态流转（审计：feedback.triage/.schedule/.complete）：</span>
        {nextStatuses.length === 0 ? (
          <span className="muted">当前状态已为终态（{statusLabels[item.status as FeedbackStatus] ?? item.status}）。</span>
        ) : (
          nextStatuses.map((next) => (
            <button
              key={next}
              type="button"
              className="secondary-action"
              disabled={updating}
              onClick={() => onStatusChange(next)}
            >
              {updating ? '处理中…' : statusLabels[next]}
            </button>
          ))
        )}
      </div>
    </div>
  );
}

/** 关联工件编辑器：设计文档/任务 ID/提交 SHA 三个输入 + 保存（空值 = 清除关联；无变更时按钮禁用）。 */
function LinkEditor({
  item,
  updating,
  onSaveLinks,
}: {
  item: FeedbackBoardItem;
  updating: boolean;
  onSaveLinks: (draft: LinkDraft) => void;
}) {
  const [draft, setDraft] = useState<LinkDraft>(linkDraftOf(item));

  // 保存成功后列表已重载（item 值变化）→ 草稿同步回最新值
  useEffect(() => {
    setDraft(linkDraftOf(item));
  }, [item.id, item.linkedDesignDoc, item.linkedTaskId, item.linkedCommitSha]);

  const dirty =
    draft.linkedDesignDoc !== (item.linkedDesignDoc ?? '')
    || draft.linkedTaskId !== (item.linkedTaskId ?? '')
    || draft.linkedCommitSha !== (item.linkedCommitSha ?? '');

  function updateField(field: keyof LinkDraft, value: string) {
    setDraft((current) => ({ ...current, [field]: value }));
  }

  return (
    <div className="feedback-link-editor" aria-label="关联工件">
      <h4>关联工件（设计文档 / 任务 / 提交；留空并保存 = 清除该项关联）</h4>
      <div className="feedback-link-fields">
        <label htmlFor={`link-doc-${item.id}`}>
          设计文档
          <input
            id={`link-doc-${item.id}`}
            type="text"
            value={draft.linkedDesignDoc}
            onChange={(event) => updateField('linkedDesignDoc', event.target.value)}
            placeholder="docs/xxx.md"
            disabled={updating}
          />
        </label>
        <label htmlFor={`link-task-${item.id}`}>
          任务 ID
          <input
            id={`link-task-${item.id}`}
            type="text"
            value={draft.linkedTaskId}
            onChange={(event) => updateField('linkedTaskId', event.target.value)}
            placeholder="T-101"
            disabled={updating}
          />
        </label>
        <label htmlFor={`link-commit-${item.id}`}>
          提交 SHA
          <input
            id={`link-commit-${item.id}`}
            type="text"
            value={draft.linkedCommitSha}
            onChange={(event) => updateField('linkedCommitSha', event.target.value)}
            placeholder="abc1234"
            disabled={updating}
          />
        </label>
      </div>
      <button
        type="button"
        className="secondary-action feedback-link-save"
        disabled={updating || !dirty}
        onClick={() => onSaveLinks(draft)}
      >
        {updating ? '保存中…' : '保存关联'}
      </button>
    </div>
  );
}

function linkDraftOf(item: FeedbackBoardItem): LinkDraft {
  return {
    linkedDesignDoc: item.linkedDesignDoc ?? '',
    linkedTaskId: item.linkedTaskId ?? '',
    linkedCommitSha: item.linkedCommitSha ?? '',
  };
}

function StatusBadge({ status }: { status: string }) {
  const label = statusLabels[status as FeedbackStatus] ?? status;
  return <span className={`status-badge feedback-status--${status}`}>{label}</span>;
}

function PriorityBadge({ priority }: { priority: string }) {
  const label = priorityLabels[priority as FeedbackPriority] ?? priority;
  return <span className={`status-badge feedback-priority--${priority}`}>{label}</span>;
}

/** 返回当前状态之后可流转的目标状态（按 FLOW_ORDER 顺序，跳过终态 archived）。 */
function nextFlowStatuses(current: string): FeedbackStatus[] {
  const currentIndex = FLOW_ORDER.indexOf(current as FeedbackStatus);
  if (currentIndex === -1) return [];
  return FLOW_ORDER.slice(currentIndex + 1);
}

function sourceText(item: FeedbackBoardItem): string {
  const parts = [item.sourceType ?? '平台级', item.sourceDbName ?? '', item.sourceTurnId ?? ''].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : '—';
}

function linkedText(item: FeedbackBoardItem): string {
  const parts = [
    item.linkedDesignDoc ? `设计：${item.linkedDesignDoc}` : '',
    item.linkedTaskId ? `任务：${item.linkedTaskId}` : '',
    item.linkedCommitSha ? `提交：${item.linkedCommitSha}` : '',
  ].filter(Boolean);
  return parts.length > 0 ? parts.join('，') : '—';
}

function categoryLabel(category: string): string {
  return categoryLabels[category as FeedbackCategory] ?? category;
}

export function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}
