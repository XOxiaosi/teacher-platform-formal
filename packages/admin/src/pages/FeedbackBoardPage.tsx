import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getFeedbackSummary,
  listFeedback,
  updateFeedbackLinks,
  updateFeedbackStatus,
  type FeedbackBoardItem,
  type FeedbackCategory,
  type FeedbackPriority,
  type FeedbackStatus,
  type FeedbackSummary,
} from '../api/adminFeedback';

import '../styles/admin.css';
import '../styles/feedback-board.css';
import { FeedbackReplyDraftProvider } from './FeedbackReplyEditor';

const PAGE_SIZE = 10;

import { FeedbackRow, truncate, type LinkDraft } from './FeedbackBoardRow';
import { STATUS_OPTIONS, PRIORITY_OPTIONS, CATEGORY_OPTIONS, statusLabels, priorityLabels, categoryLabels } from './feedback-board-labels';

export function FeedbackBoardPage() {
  const [items, setItems] = useState<FeedbackBoardItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<FeedbackStatus | ''>('');
  const [categoryFilter, setCategoryFilter] = useState<FeedbackCategory | ''>('');
  const [priorityFilter, setPriorityFilter] = useState<FeedbackPriority | ''>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [summary, setSummary] = useState<FeedbackSummary | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    listFeedback({
      page,
      pageSize: PAGE_SIZE,
      status: statusFilter === '' ? undefined : statusFilter,
      category: categoryFilter === '' ? undefined : categoryFilter,
      priority: priorityFilter === '' ? undefined : priorityFilter,
    })
      .then((result) => {
        setItems(result.items);
        setTotal(result.total);
      })
      .catch((loadError: unknown) => setError(messageOf(loadError)))
      .finally(() => setLoading(false));
  }, [page, statusFilter, categoryFilter, priorityFilter]);

  const loadSummary = useCallback(() => {
    setSummaryError(null);
    getFeedbackSummary()
      .then(setSummary)
      .catch((summaryLoadError: unknown) => setSummaryError(messageOf(summaryLoadError)));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

  useEffect(() => () => {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
  }, []);

  function showToast(message: string) {
    setToast(message);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4000);
  }

  function setFilter(kind: 'status' | 'category' | 'priority', value: string) {
    if (kind === 'status') setStatusFilter(value as FeedbackStatus | '');
    if (kind === 'category') setCategoryFilter(value as FeedbackCategory | '');
    if (kind === 'priority') setPriorityFilter(value as FeedbackPriority | '');
    setPage(1);
  }

  function resetFilters() {
    setStatusFilter('');
    setCategoryFilter('');
    setPriorityFilter('');
    setPage(1);
  }

  async function handleStatusChange(item: FeedbackBoardItem, next: FeedbackStatus) {
    const nextLabel = statusLabels[next];
    if (!window.confirm(
      `确定将反馈「${truncate(item.verbatimQuote, 24)}」状态流转为「${nextLabel}」？该操作将写入审计日志。`,
    )) return;
    setUpdatingId(item.id);
    setActionError(null);
    try {
      await updateFeedbackStatus({
        requirementId: item.id,
        expectedUpdatedAt: item.updatedAtTs,
        status: next,
      });
      showToast(`已更新为「${nextLabel}」，审计已记录`);
      setExpandedId(null);
      await load();
      await loadSummary();
    } catch (updateError) {
      const message = messageOf(updateError);
      setActionError(
        message.includes('VERSION_CONFLICT') || message.includes('已被他人更新')
          ? '状态更新失败：该反馈已被其他管理员更新，请刷新后重试'
          : `状态更新失败：${message}`,
      );
    } finally {
      setUpdatingId(null);
    }
  }

  /** 保存关联工件（设计文档/任务/提交）：只传与当前值不同的字段；全部清空视为清除关联。 */
  async function handleSaveLinks(item: FeedbackBoardItem, draft: LinkDraft) {
    const changes: Record<string, string> = {};
    if (draft.linkedDesignDoc !== (item.linkedDesignDoc ?? '')) changes.linkedDesignDoc = draft.linkedDesignDoc;
    if (draft.linkedTaskId !== (item.linkedTaskId ?? '')) changes.linkedTaskId = draft.linkedTaskId;
    if (draft.linkedCommitSha !== (item.linkedCommitSha ?? '')) changes.linkedCommitSha = draft.linkedCommitSha;
    if (Object.keys(changes).length === 0) return; // 无变更（按钮已禁用，双保险）
    setUpdatingId(item.id);
    setActionError(null);
    try {
      await updateFeedbackLinks({
        requirementId: item.id,
        expectedUpdatedAt: item.updatedAtTs,
        ...changes,
      });
      showToast('关联信息已保存，审计已记录');
      await load();
      await loadSummary();
    } catch (updateError) {
      const message = messageOf(updateError);
      setActionError(
        message.includes('VERSION_CONFLICT') || message.includes('已被他人更新')
          ? '关联保存失败：该反馈已被其他管理员更新，请刷新后重试'
          : `关联保存失败：${message}`,
      );
    } finally {
      setUpdatingId(null);
    }
  }

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const hasActiveFilter = statusFilter !== '' || categoryFilter !== '' || priorityFilter !== '';

  return (
    <FeedbackReplyDraftProvider><section className="admin-page feedback-board-page">
      <header className="page-hero">
        <p className="eyebrow">后台管理 · 反馈</p>
        <h2>反馈看板</h2>
        <p>集中查看教师主动提交的问题，按状态、分类和优先级筛选，记录处理进展并回复。</p>
      </header>

      {toast ? <p className="admin-action-toast feedback-toast" role="status">{toast}</p> : null}

      <SummaryStrip
        summary={summary}
        error={summaryError}
        statusFilter={statusFilter}
        categoryFilter={categoryFilter}
        priorityFilter={priorityFilter}
        onFilter={setFilter}
      />

      <div className="page-card feedback-list-card">
        <div className="admin-list-toolbar feedback-toolbar">
          <div className="feedback-filters">
            <label>
              状态
              <select
                value={statusFilter}
                onChange={(event) => setFilter('status', event.target.value)}
              >
                <option value="">全部</option>
                {STATUS_OPTIONS.map((status) => (
                  <option key={status} value={status}>{statusLabels[status]}</option>
                ))}
              </select>
            </label>
            <label>
              分类
              <select
                value={categoryFilter}
                onChange={(event) => setFilter('category', event.target.value)}
              >
                <option value="">全部</option>
                {CATEGORY_OPTIONS.map((category) => (
                  <option key={category} value={category}>{categoryLabels[category]}</option>
                ))}
              </select>
            </label>
            <label>
              优先级
              <select
                value={priorityFilter}
                onChange={(event) => setFilter('priority', event.target.value)}
              >
                <option value="">全部</option>
                {PRIORITY_OPTIONS.map((priority) => (
                  <option key={priority} value={priority}>{priorityLabels[priority]}</option>
                ))}
              </select>
            </label>
            <button type="button" className="secondary-action feedback-reset" onClick={resetFilters}>
              重置
            </button>
          </div>
          <span className="admin-list-total">共 {total} 条反馈</span>
        </div>

        {loading ? <p className="muted">正在加载反馈</p> : null}
        {!loading && error ? <p className="admin-error" role="alert">列表加载失败：{error}</p> : null}
        {!loading && !error && items.length === 0 ? (
          <p className="muted">暂无反馈记录{hasActiveFilter ? '（当前筛选下）' : ''}。</p>
        ) : null}

        {!loading && !error && items.length > 0 ? (
          <div className="feedback-table-wrap">
            <table className="feedback-table">
              <thead>
                <tr>
                  <th scope="col">时间</th>
                  <th scope="col">原话</th>
                  <th scope="col">意图</th>
                  <th scope="col">分类</th>
                  <th scope="col">优先级</th>
                  <th scope="col">状态</th>
                  <th scope="col">操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <FeedbackRow
                    key={item.id}
                    item={item}
                    expanded={expandedId === item.id}
                    updating={updatingId === item.id}
                    onToggle={() => setExpandedId((current) => (current === item.id ? null : item.id))}
                    onStatusChange={(next) => void handleStatusChange(item, next)}
                    onSaveLinks={(draft) => void handleSaveLinks(item, draft)}
                    onReplySaved={(updated) => setItems(old => old.map(row => row.id === updated.id ? updated : row))}
                  />
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        {!loading && !error && total > 0 ? (
          <div className="admin-pagination">
            <button type="button" disabled={page <= 1} onClick={() => setPage((current) => current - 1)}>
              上一页
            </button>
            <span>第 {page} / {pageCount} 页</span>
            <button type="button" disabled={page >= pageCount} onClick={() => setPage((current) => current + 1)}>
              下一页
            </button>
          </div>
        ) : null}

        {actionError ? <p className="admin-error feedback-action-error" role="alert">{actionError}</p> : null}
      </div>
    </section></FeedbackReplyDraftProvider>
  );
}

function SummaryStrip({
  summary,
  error,
  statusFilter,
  categoryFilter,
  priorityFilter,
  onFilter,
}: {
  summary: FeedbackSummary | null;
  error: string | null;
  statusFilter: FeedbackStatus | '';
  categoryFilter: FeedbackCategory | '';
  priorityFilter: FeedbackPriority | '';
  onFilter: (kind: 'status' | 'category' | 'priority', value: string) => void;
}) {
  return (
    <section className="feedback-summary" aria-label="反馈汇总">
      <div className="feedback-summary-metric">
        <span>总反馈</span>
        <strong>{summary?.total ?? '—'}</strong>
      </div>

      <DistributionList
        title="按状态"
        entries={summary?.byStatus ?? []}
        labelOf={(status) => statusLabels[status as FeedbackStatus] ?? status}
        activeValue={statusFilter}
        onPick={(value) => onFilter('status', value)}
      />
      <DistributionList
        title="按优先级"
        entries={summary?.byPriority ?? []}
        labelOf={(priority) => priorityLabels[priority as FeedbackPriority] ?? priority}
        activeValue={priorityFilter}
        onPick={(value) => onFilter('priority', value)}
      />
      <DistributionList
        title="按分类"
        entries={summary?.byCategory ?? []}
        labelOf={(category) => categoryLabels[category as FeedbackCategory] ?? category}
        activeValue={categoryFilter}
        onPick={(value) => onFilter('category', value)}
      />

      {error ? <p className="admin-error" role="alert">汇总加载失败：{error}</p> : null}
    </section>
  );
}

function DistributionList({
  title,
  entries,
  labelOf,
  activeValue,
  onPick,
}: {
  title: string;
  entries: Array<{ status?: string; priority?: string; category?: string; count: number }>;
  labelOf: (value: string) => string;
  activeValue: string;
  onPick: (value: string) => void;
}) {
  return (
    <div className="feedback-distribution">
      <h3>{title}</h3>
      {entries.length === 0 ? (
        <p className="muted feedback-distribution-empty">暂无数据</p>
      ) : (
        <ul>
          {entries.map((entry) => {
            const value = entry.status ?? entry.priority ?? entry.category ?? '';
            const active = value === activeValue;
            return (
              <li key={value}>
                <button
                  type="button"
                  className={active ? 'feedback-chip active' : 'feedback-chip'}
                  onClick={() => onPick(active ? '' : value)}
                >
                  {labelOf(value)} <strong>{entry.count}</strong>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
