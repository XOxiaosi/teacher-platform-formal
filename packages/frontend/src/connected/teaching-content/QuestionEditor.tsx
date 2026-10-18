import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '../../components/ui/button';

export interface QuestionDraft { id: string; fullScore: string; type: string; knowledge: string }
export interface ExamQuestion { id: string; fullScore: number; type: string; knowledgePoints: string[]; label?: string }
export function readQuestions(value: unknown): ExamQuestion[] {
  return Array.isArray(value) ? value.filter((item): item is ExamQuestion => Boolean(item && typeof item.id === 'string' && typeof item.fullScore === 'number')).map(item => ({ ...item, type: typeof item.type === 'string' ? item.type : '其他', knowledgePoints: Array.isArray(item.knowledgePoints) ? item.knowledgePoints.filter((point): point is string => typeof point === 'string') : [] })) : [];
}
export function QuestionEditor({ value, onChange, disabled }: { value: QuestionDraft[]; onChange: (rows: QuestionDraft[]) => void; disabled: boolean }) {
  const [paste, setPaste] = useState(''); const [error, setError] = useState('');
  const update = (index: number, patch: Partial<QuestionDraft>) => onChange(value.map((row, i) => i === index ? { ...row, ...patch } : row));
  const importRows = () => {
    const rows = paste.trim().split('\n').filter(Boolean).map(line => {
      const [id, fullScore, type, ...knowledge] = line.split(/[,，\t]/u).map(part => part.trim());
      return { id, fullScore, type: type || '其他', knowledge: knowledge.join('、') };
    });
    if (!rows.length || rows.some(row => !row.id || !Number.isFinite(Number(row.fullScore)) || Number(row.fullScore) <= 0)) { setError('请按每行“题号、满分、题型、知识点”粘贴有效内容。'); return; }
    onChange(rows); setError('');
  };
  return <section className="content-question-editor" aria-label="试卷题目编辑">
    <div className="content-section-heading"><div><h3>题目与分值</h3><p>先建立题目，再按学生录入得分。</p></div><span>{value.length} 题 · 满分 {value.reduce((sum, row) => sum + (Number(row.fullScore) || 0), 0)}</span></div>
    <div className="content-table-scroll"><table className="content-table content-question-table"><thead><tr><th>题号</th><th>满分</th><th>题型</th><th>知识点</th><th><span className="sr-only">操作</span></th></tr></thead><tbody>{value.map((row, index) => <tr key={index}>
      <td><input aria-label={`第${index + 1}题题号`} required value={row.id} disabled={disabled} onChange={event => update(index, { id: event.target.value })} /></td>
      <td><input aria-label={`第${index + 1}题满分`} type="number" min="0.01" step="any" required value={row.fullScore} disabled={disabled} onChange={event => update(index, { fullScore: event.target.value })} /></td>
      <td><input aria-label={`第${index + 1}题题型`} value={row.type} disabled={disabled} onChange={event => update(index, { type: event.target.value })} placeholder="如：计算题" /></td>
      <td><input aria-label={`第${index + 1}题知识点`} value={row.knowledge} disabled={disabled} onChange={event => update(index, { knowledge: event.target.value })} placeholder="用顿号分隔" /></td>
      <td><Button type="button" variant="ghost" size="icon" aria-label={`删除第${index + 1}题`} disabled={disabled} onClick={() => onChange(value.filter((_, i) => i !== index))}><Trash2 /></Button></td>
    </tr>)}</tbody></table></div>
    <Button type="button" variant="outline" disabled={disabled} onClick={() => onChange([...value, { id: String(value.length + 1), fullScore: '', type: '', knowledge: '' }])}><Plus />添加题目</Button>
    <details className="content-advanced"><summary>批量粘贴题目</summary><label>批量题目<textarea value={paste} disabled={disabled} onChange={event => setPaste(event.target.value)} rows={4} placeholder={'每行：题号,满分,题型,知识点\n1,5,选择题,欧姆定律'} /></label>{error && <p role="alert">{error}</p>}<Button type="button" variant="outline" disabled={disabled || !paste.trim()} onClick={importRows}>填入题目表格</Button></details>
  </section>;
}
