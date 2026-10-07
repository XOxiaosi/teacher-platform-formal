import { useEffect, useRef, useState } from 'react';
import { getAdminUsageCostReport, type AdminUsageCostBreakdown, type AdminUsageCostReport, type AdminUsageCostTaskBreakdown } from '../api/adminUsageCostReport';

function chinaDay(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const part = (type: string) => parts.find(value => value.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}
function offsetDay(day: string, offset: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}
function boundary(day: string): string {
  return new Date(`${day}T00:00:00+08:00`).toISOString();
}
function money(microCny: number): string {
  return `¥${(microCny / 1_000_000).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
}
function count(value: number): string { return value.toLocaleString('zh-CN'); }

const today = chinaDay();
const initialFilters = { from: offsetDay(today, -29), to: today, teacherId: '', channel: '', functionCategory: '' };

export function AdminUsageCostReport() {
  const [draft, setDraft] = useState(initialFilters);
  const [filters, setFilters] = useState(initialFilters);
  const [report, setReport] = useState<AdminUsageCostReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const requestSequence = useRef(0);

  useEffect(() => {
    const sequence = ++requestSequence.current;
    let active = true;
    setLoading(true);
    setError('');
    void getAdminUsageCostReport({
      from: boundary(filters.from),
      to: boundary(offsetDay(filters.to, 1)),
      teacherId: filters.teacherId.trim() || undefined,
      channel: filters.channel || undefined,
      functionCategory: filters.functionCategory || undefined,
    }).then(value => {
      if (active && sequence === requestSequence.current) setReport(value);
    }).catch(failure => {
      if (active && sequence === requestSequence.current) setError(failure instanceof Error ? failure.message : '用量报表读取失败');
    }).finally(() => {
      if (active && sequence === requestSequence.current) setLoading(false);
    });
    return () => { active = false; };
  }, [filters, refresh]);

  function update<K extends keyof typeof draft>(key: K, value: (typeof draft)[K]) {
    setDraft(current => ({ ...current, [key]: value }));
  }

  function apply(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFilters({ ...draft, teacherId: draft.teacherId.trim() });
  }

  return <section className="page-card admin-usage-card" aria-label="逐次 AI 用量与估算费用">
    <header>
      <h3>逐次调用用量与估算费用</h3>
      <p>按每次预算预占记录统计，覆盖同一教学任务的多轮 AI 调用。费用按调用时保存的费率估算，不是供应商账单；未结算预留额单独列示，缓存费用未拆分。</p>
    </header>
    <form className="admin-usage-controls" onSubmit={apply}>
      <label>开始日期<input aria-label="开始日期" type="date" value={draft.from} onChange={event => update('from', event.target.value)} required /></label>
      <label>结束日期<input aria-label="结束日期" type="date" value={draft.to} onChange={event => update('to', event.target.value)} required /></label>
      <label>教师 ID<input aria-label="用量报表教师 ID" value={draft.teacherId} onChange={event => update('teacherId', event.target.value)} /></label>
      <label>渠道<select aria-label="渠道筛选" value={draft.channel} onChange={event => update('channel', event.target.value)}>
        <option value="">全部渠道</option><option value="web">网页</option><option value="wechat">微信</option><option value="unclassified">未分类</option>
      </select></label>
      <label>功能<select aria-label="功能筛选" value={draft.functionCategory} onChange={event => update('functionCategory', event.target.value)}>
        <option value="">全部功能</option><option value="students">学生资料</option><option value="scheduling">排课与出勤</option>
        <option value="records">教学记录</option><option value="payments">缴费与课时</option><option value="feedback">家长反馈</option>
        <option value="memos">备忘与待办</option><option value="materials">材料工具</option><option value="material_ocr">材料识别</option>
        <option value="teacher">教学偏好</option><option value="unclassified">未分类</option>
      </select></label>
      <button type="submit" className="secondary-action">应用筛选</button>
    </form>

    {loading && <p role="status">正在读取逐次用量…</p>}
    {!loading && error && <div className="admin-usage-error" role="alert"><p>报表加载失败：{error}</p>
      <button type="button" className="secondary-action" onClick={() => setRefresh(value => value + 1)}>重试</button></div>}
    {!loading && !error && report && <>
      <p role="status">区间 {filters.from} 至 {filters.to} · 其他运营成本：未登记</p>
      <div className="admin-usage-metrics">
        <Metric label="模型调用" value={report.totals.calls} />
        <Metric label="已知用量调用" value={report.totals.knownUsageCalls} />
        <Metric label="未结算调用" value={report.totals.unresolvedCalls} />
        <Metric label="输入 / 输出 Token" value={`${count(report.totals.promptTokens)} / ${count(report.totals.completionTokens)}`} />
        <Metric label="费用估算" value={money(report.totals.estimatedCostMicroCny)} />
        <Metric label="未结算预留额" value={money(report.totals.heldCostMicroCny)} />
        <Metric label="失败执行" value={report.totals.failedExecutions} />
        <Metric label="取消 / 结果未知执行" value={`${count(report.totals.cancelledExecutions)} / ${count(report.totals.unknownExecutions)}`} />
      </div>
      <p role="note">失败、取消和结果未知按教学任务执行统计；每次调用费用仍按预算预占行统计。结果未知或未分类不代表零费用。费用为费率估算，其他运营成本尚未登记。</p>
      <Breakdown title="按日期" rows={report.byDay} />
      <Breakdown title="按教师" rows={report.byTeacher} />
      <Breakdown title="按渠道" rows={report.byChannel.map(row => ({ ...row, key: channelLabel(row.key) }))} />
      <Breakdown title="按功能" rows={report.byFunction.map(row => ({ ...row, key: functionLabel(row.key) }))} />
      <TaskBreakdown rows={report.byTask} />
    </>}
  </section>;
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return <div className="admin-usage-metric"><span>{label}</span><strong>{typeof value === 'number' ? count(value) : value}</strong></div>;
}

function Breakdown({ title, rows }: { title: string; rows: AdminUsageCostBreakdown[] }) {
  return <section className="admin-usage-breakdown"><h3>{title}</h3>
    {rows.length === 0 ? <p className="muted">所选区间暂无数据。</p> : <div className="admin-usage-table-wrap"><table className="admin-usage-table">
      <thead><tr><th>分类</th><th>调用</th><th>已报告 Token</th><th>费用估算</th><th>预留额</th><th>未结算</th><th>失败执行</th><th>取消 / 未知</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.key}>
        <td data-label="分类">{row.key === 'unclassified' ? '未分类' : row.key}</td>
        <td data-label="调用">{count(row.calls)}</td><td data-label="已报告 Token">{count(row.totalTokens)}</td>
        <td data-label="费用估算">{money(row.estimatedCostMicroCny)}</td><td data-label="预留额">{money(row.heldCostMicroCny)}</td>
        <td data-label="未结算">{count(row.unresolvedCalls)}</td><td data-label="失败执行">{count(row.failedExecutions)}</td>
        <td data-label="取消 / 未知">{count(row.cancelledExecutions)} / {count(row.unknownExecutions)}</td>
      </tr>)}</tbody>
    </table></div>}
  </section>;
}

function TaskBreakdown({ rows }: { rows: AdminUsageCostTaskBreakdown[] }) {
  return <section className="admin-usage-breakdown"><h3>按教学任务汇总</h3>
    <p>同一 taskId 下的多次调用已合并；空任务 ID 的历史记录单独列为未关联任务。</p>
    {rows.length === 0 ? <p className="muted">所选区间暂无任务数据。</p> : <div className="admin-usage-table-wrap"><table className="admin-usage-table">
      <thead><tr><th>任务 ID</th><th>教师 ID</th><th>渠道</th><th>功能</th><th>调用</th><th>费用估算</th><th>预留额</th><th>失败执行</th></tr></thead>
      <tbody>{rows.map((row, index) => <tr key={`${row.teacherId}:${row.taskId ?? 'none'}:${row.channel}:${row.functionCategory}:${index}`}>
        <td data-label="任务 ID">{row.taskId ?? '未关联任务'}</td><td data-label="教师 ID">{row.teacherId}</td>
        <td data-label="渠道">{channelLabel(row.channel)}</td><td data-label="功能">{functionLabel(row.functionCategory)}</td>
        <td data-label="调用">{count(row.calls)}</td><td data-label="费用估算">{money(row.estimatedCostMicroCny)}</td>
        <td data-label="预留额">{money(row.heldCostMicroCny)}</td><td data-label="失败执行">{count(row.failedExecutions)}</td>
      </tr>)}</tbody>
    </table></div>}
  </section>;
}

function channelLabel(value: string) { return value === 'web' ? '网页' : value === 'wechat' ? '微信' : value === 'unclassified' ? '未分类' : value; }
function functionLabel(value: string) {
  return ({ students: '学生资料', scheduling: '排课与出勤', records: '教学记录', payments: '缴费与课时', feedback: '家长反馈',
    memos: '备忘与待办', materials: '材料工具', material_ocr: '材料识别', teacher: '教学偏好', unclassified: '未分类' } as Record<string, string>)[value] ?? value;
}
