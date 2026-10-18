import { useEffect, useRef, useState } from 'react';
import { contentApi, type ContentDocument } from './api';
import type { ContentStudent } from './ContentWorkbench';

export function AssessmentPanel({ students, exams, onSaved }: { students: ContentStudent[]; exams: ContentDocument[]; onSaved: () => Promise<void> }) {
  const [studentId, setStudentId] = useState('');
  const [examId, setExamId] = useState('');
  const [csv, setCsv] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [metrics, setMetrics] = useState<Record<string, unknown> | null>(null);
  const requestId = useRef(crypto.randomUUID());
  const selection = useRef(''); selection.current = `${studentId}:${examId}`;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const save = async () => {
    const exam = exams.find(row => row.id === examId);
    if (!studentId || !exam || !csv.trim()) { setError('请选择学生、试卷并填写逐题得分'); return; }
    const scope = selection.current;
    setBusy(true); setError('');
    try {
      await contentApi.importCsv({ studentId, examId, examVersion: exam.version, csv, requestId: requestId.current });
      requestId.current = crypto.randomUUID(); setNotice('逐题明细已保存，学情已更新'); await onSaved();
      const result = await contentApi.analytics(studentId); if (mounted.current && scope === selection.current) setMetrics(result);
    } catch (failure) { setError(failure instanceof Error ? failure.message : '保存未完成'); }
    finally { setBusy(false); }
  };
  const analyze = async () => {
    if (!studentId) { setError('请先选择学生'); return; } const scope = selection.current; setBusy(true); setError('');
    try { const result = await contentApi.analytics(studentId); if (mounted.current && scope === selection.current) setMetrics(result); }
    catch (failure) { setError(failure instanceof Error ? failure.message : '分析未完成'); }
    finally { setBusy(false); }
  };
  return <section className="content-assessment"><h3>逐题作答与学情</h3>
    <p>统计使用已保存的逐题得分；图片提取或AI建议须核对后再录入，不会自动变成成绩。</p>
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    <div className="content-controls"><label>学生<select disabled={busy} value={studentId} onChange={event => { setStudentId(event.target.value); setMetrics(null); }}><option value="">请选择</option>{students.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label><label>试卷<select disabled={busy} value={examId} onChange={event => setExamId(event.target.value)}><option value="">请选择</option>{exams.map(row => <option key={row.id} value={row.id}>{row.payload.title} v{row.version}</option>)}</select></label></div>
    <label>逐题得分<textarea disabled={busy} rows={5} value={csv} onChange={event => { setCsv(event.target.value); requestId.current = crypto.randomUUID(); }} placeholder={'每行：题号,得分,错因（可空）\n1,5,\n2,3,审题偏差'} /></label>
    <div className="content-controls"><button type="button" disabled={busy} onClick={() => void save()}>保存答题明细</button><button type="button" disabled={busy} onClick={() => void analyze()}>查看学情统计</button></div>
    {metrics && <MetricSummary metrics={metrics} />}
  </section>;
}

function MetricSummary({ metrics }: { metrics: Record<string, unknown> }) {
  const labels: Record<string, string> = { history: '考试历史', knowledgePoints: '知识点掌握', questionTypes: '题型得分', wrongReasons: '失分原因', comparison: '历次变化' };
  const fieldNames: Record<string, string> = { label: '名称', loss: '失分', rateChange: '得分率变化', scoreChange: '分数变化', occurredAt: '考试日期', name: '名称', fullScore: '满分', score: '得分', rate: '得分率', count: '题数', lostScore: '失分', title: '试卷', date: '日期', createdAt: '时间', totalScore: '总分', knowledgePoint: '知识点', type: '题型', reason: '错因', full: '满分', got: '得分', lost: '失分' };
  return <div className="content-metrics">{Object.entries(labels).map(([key, label]) => {
    const value = metrics[key]; const rows = Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : [];
    return <section key={key}><h4>{label}</h4>{rows.length ? rows.map((row, index) => <p key={index}>{Object.entries(row as Record<string, unknown>).filter(([field, val]) => fieldNames[field] && ['string', 'number'].includes(typeof val)).map(([field, val]) => `${fieldNames[field]}：${field === 'rate' && typeof val === 'number' ? `${Math.round(val * 100)}%` : String(val)}`).join(' · ') || '统计已生成，可在助手查询具体指标'}</p>) : <p>暂无足够数据</p>}</section>;
  })}</div>;
}
