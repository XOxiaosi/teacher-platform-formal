type MetricRow = Record<string, unknown>;
const rows = (value: unknown): MetricRow[] => Array.isArray(value) ? value.filter((row): row is MetricRow => Boolean(row && typeof row === 'object')) : [];
const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const display = (value: unknown) => number(value) === null ? '—' : String(value);
const percent = (value: unknown) => number(value) === null ? '—' : `${Math.round(Number(value) * 100)}%`;

export function AnalyticsReport({ metrics }: { metrics: Record<string, unknown> }) {
  const history = rows(metrics.history); const knowledge = rows(metrics.knowledgePoints); const types = rows(metrics.questionTypes); const reasons = rows(metrics.wrongReasons);
  const comparison = metrics.comparison as MetricRow | null;
  const change = number(comparison?.rateChange);
  return <section className="content-analytics" aria-label="学情统计结果">
    <div className="content-section-heading"><div><h3>学情统计</h3><p>依据已保存的逐题得分计算。</p></div>{change !== null && <span className="content-trend">较上次{change > 0 ? '提高' : change < 0 ? '降低' : '持平'} {Math.abs(Math.round(change * 100))} 个百分点</span>}</div>
    <h4>考试记录</h4>{history.length ? <div className="content-table-scroll"><table className="content-table"><thead><tr><th>试卷</th><th>日期</th><th>得分 / 满分</th><th>得分率</th></tr></thead><tbody>{history.map((row, index) => <tr key={String(row.id || index)}><th scope="row">{String(row.title || '未命名试卷')}</th><td>{typeof row.occurredAt === 'string' ? new Date(row.occurredAt).toLocaleDateString('zh-CN') : '—'}</td><td>{display(row.score)} / {display(row.fullScore)}</td><td>{percent(row.rate)}</td></tr>)}</tbody></table></div> : <p className="content-empty-inline">还没有已保存的答题记录。</p>}
    <div className="content-analysis-columns"><section><h4>知识点掌握</h4>{knowledge.length ? <ul className="content-progress-list">{knowledge.map((row, index) => <li key={index}><div><span>{String(row.label || '未标注知识点')}</span><strong>{percent(row.rate)}</strong></div><progress max={1} value={Math.max(0, Math.min(1, Number(row.rate) || 0))} aria-label={`${String(row.label || '未标注知识点')}得分率`} /><small>得分 {display(row.score)} / {display(row.fullScore)} · 失分 {display(row.loss)}</small></li>)}</ul> : <p className="content-empty-inline">试卷标注知识点后可查看。</p>}</section>
    <section><h4>题型表现</h4>{types.length ? <table className="content-table"><thead><tr><th>题型</th><th>得分 / 满分</th><th>得分率</th></tr></thead><tbody>{types.map((row, index) => <tr key={index}><th scope="row">{String(row.label || '其他')}</th><td>{display(row.score)} / {display(row.fullScore)}</td><td>{percent(row.rate)}</td></tr>)}</tbody></table> : <p className="content-empty-inline">暂无题型统计。</p>}<h4>失分原因</h4>{reasons.length ? <table className="content-table"><thead><tr><th>原因</th><th>题数</th><th>失分</th></tr></thead><tbody>{reasons.map((row, index) => <tr key={index}><th scope="row">{String(row.label || '未标注')}</th><td>{display(row.count)}</td><td>{display(row.loss)}</td></tr>)}</tbody></table> : <p className="content-empty-inline">录入错因后可查看。</p>}</section></div>
  </section>;
}
