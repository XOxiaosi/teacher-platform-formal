import { useEffect, useRef, useState } from 'react';
import { BarChart3, Save } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { contentApi, type ContentDocument } from './api';
import { readQuestions } from './QuestionEditor';
import { AnalyticsReport } from './AnalyticsReport';
import type { ContentStudent } from './ContentWorkbench';

const csvCell = (value: string) => `"${value.replaceAll('"', '""')}"`;
export function AssessmentPanel({ students, exams, onSaved, initialStudentId = '', selectedExamId }: {
  students: ContentStudent[]; exams: ContentDocument[]; onSaved: () => Promise<void>; initialStudentId?: string; selectedExamId?: string;
}) {
  const [studentId, setStudentId] = useState(initialStudentId); const [examId, setExamId] = useState(selectedExamId || '');
  const [answers, setAnswers] = useState<Record<string, { score: string; reason: string }>>({});
  const [csv, setCsv] = useState(''); const [advanced, setAdvanced] = useState(false);
  const [error, setError] = useState(''); const [notice, setNotice] = useState(''); const [busy, setBusy] = useState(false);
  const [metrics, setMetrics] = useState<Record<string, unknown> | null>(null);
  const request = useRef<{ fingerprint: string; id: string; saved?: ContentDocument } | null>(null);
  const selection = useRef(''); selection.current = `${studentId}:${examId}`;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { setStudentId(initialStudentId); setAnswers({}); setCsv(''); setMetrics(null); setNotice(''); }, [initialStudentId]);
  useEffect(() => { if (selectedExamId !== undefined) { setExamId(selectedExamId); setAnswers({}); setCsv(''); setNotice(''); } }, [selectedExamId]);
  const exam = exams.find(row => row.id === examId); const questions = readQuestions(exam?.payload.questions);
  const save = async () => {
    if (busy) return;
    if (!studentId || !exam) { setError('请选择学生和试卷'); return; }
    let submittedCsv = csv;
    if (!advanced) {
      if (!questions.length) { setError('这份试卷还没有题目，请先编辑试卷。'); return; }
      if (questions.some(q => !answers[q.id]?.score.trim() || !Number.isFinite(Number(answers[q.id]?.score)) || Number(answers[q.id]?.score) < 0 || Number(answers[q.id]?.score) > q.fullScore)) { setError('请填写每道题的得分，范围为0至该题满分。'); return; }
      submittedCsv = questions.map(q => [q.id, answers[q.id].score, answers[q.id].reason].map(csvCell).join(',')).join('\n');
    }
    if (!submittedCsv.trim()) { setError('请填写逐题得分'); return; }
    const fingerprint = JSON.stringify({ studentId, examId, examVersion: exam.version, csv: submittedCsv });
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, id: crypto.randomUUID() };
    const pending = request.current; const scope = selection.current;
    setBusy(true); setError(''); setNotice('');
    try {
      if (!pending.saved) pending.saved = await contentApi.importCsv({ studentId, examId, examVersion: exam.version, csv: submittedCsv, requestId: pending.id });
      const readback = await contentApi.get(pending.saved.id);
      if (readback.id !== pending.saved.id || readback.version < pending.saved.version) throw new Error('答题已保存，尚未读回最新版本，请重试读取。');
      await onSaved();
      const result = await contentApi.analytics(studentId);
      if (mounted.current && scope === selection.current) { setMetrics(result); setNotice(`已保存 · 版本${readback.version}，学情统计已更新。`); }
    } catch (failure) { if (mounted.current && scope === selection.current) { setError(failure instanceof Error ? failure.message : '保存未完成，输入已保留'); if (pending.saved) setNotice('答题明细已保存；重试将读取结果，不会重复提交。'); } }
    finally { if (mounted.current) setBusy(false); }
  };
  const analyze = async () => {
    if (!studentId) { setError('请先选择学生'); return; } const scope = selection.current; setBusy(true); setError('');
    try { const result = await contentApi.analytics(studentId); if (mounted.current && scope === selection.current) setMetrics(result); }
    catch (failure) { if (mounted.current && scope === selection.current) setError(failure instanceof Error ? failure.message : '分析未完成'); }
    finally { if (mounted.current) setBusy(false); }
  };
  return <section className="content-assessment" aria-label="逐题作答与学情">{!selectedExamId && <div className="content-section-heading"><div><h3>作答录入与分析</h3><p>选择学生，逐题录入实际得分；保存后更新学情。</p></div></div>}
    {error && <p role="alert" className="content-message error">{error}</p>}{notice && <p role="status" className="content-inline-status">{notice}</p>}
    <div className="content-controls"><label>学生<select disabled={busy} value={studentId} onChange={event => { setStudentId(event.target.value); setAnswers({}); setCsv(''); setMetrics(null); setNotice(''); }}><option value="">请选择</option>{students.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label><label>试卷<select disabled={busy} value={examId} onChange={event => { setExamId(event.target.value); setAnswers({}); setCsv(''); setNotice(''); }}><option value="">请选择</option>{exams.map(row => <option key={row.id} value={row.id}>{row.payload.title} v{row.version}</option>)}</select></label><Button type="button" variant="outline" disabled={busy || !studentId} onClick={() => void analyze()}><BarChart3 />查看学情统计</Button></div>
    {exam && <><div className="content-section-heading"><h4>{questions.length} 题</h4><span>满分 {questions.reduce((sum, q) => sum + q.fullScore, 0)}</span></div>
      {!advanced && (questions.length ? <div className="content-table-scroll"><table className="content-table content-answer-table"><thead><tr><th>题号 / 题型</th><th>知识点</th><th>满分</th><th>实际得分</th><th>错因（选填）</th></tr></thead><tbody>{questions.map(q => <tr key={q.id}><th scope="row">{q.id}<small>{q.type}</small></th><td>{q.knowledgePoints.join('、') || '—'}</td><td>{q.fullScore}</td><td><input aria-label={`第${q.id}题得分`} type="number" min="0" max={q.fullScore} step="any" disabled={busy} value={answers[q.id]?.score || ''} onChange={event => setAnswers(old => ({ ...old, [q.id]: { score: event.target.value, reason: old[q.id]?.reason || '' } }))} /></td><td><input aria-label={`第${q.id}题错因`} disabled={busy} value={answers[q.id]?.reason || ''} onChange={event => setAnswers(old => ({ ...old, [q.id]: { score: old[q.id]?.score || '', reason: event.target.value } }))} placeholder="如：审题偏差" /></td></tr>)}</tbody></table></div> : <p className="content-empty-inline">该试卷没有题目，请先编辑题目与分值。</p>)}
      <details className="content-advanced" open={advanced} onToggle={event => setAdvanced(event.currentTarget.open)}><summary>高级：批量粘贴 CSV</summary><label>逐题得分<textarea disabled={busy} rows={5} value={csv} onChange={event => setCsv(event.target.value)} placeholder={'每行：题号,得分,错因（可空）\n1,5,\n2,3,审题偏差'} /></label><p>展开时使用这里的 CSV 保存；关闭后使用上方逐题表格。</p></details>
      <div className="content-form-actions"><p>识别结果和AI建议须核对后录入，不会自动变成成绩。</p><Button type="button" disabled={busy || !studentId} onClick={() => void save()}><Save />{busy ? '正在保存…' : '保存答题明细'}</Button></div></>}
    {metrics && <AnalyticsReport metrics={metrics} />}
  </section>;
}
