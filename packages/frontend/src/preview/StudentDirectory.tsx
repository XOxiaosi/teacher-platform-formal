import { useMemo, type ReactNode } from 'react';
import type { PreviewActions } from './PreviewApp';
import type { Student } from './data';
import { today as fallbackToday } from './data';
import { dateAdd, schedulesInRange } from './recurrence';
import { usePreviewState } from './ui-state';
import { formatFee } from './student-price';
import { formatDate } from '../shared/date-format';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card } from '@/components/ui/card';

export const studentStatusLabel = (student: Student) => ({ active: '在读', paused: '已暂停', finished: '已结课' })[student.currentStatus ?? 'active'] ?? '待核对';
export const needsRenewal = (student: Student) => (!student.currentStatus || student.currentStatus === 'active') && student.balance <= 3;

export function StudentDirectory({ actions, onCreate, onEdit, onPayment, importPanel }: { actions: PreviewActions; onCreate: () => void; onEdit: (student: Student) => void; onPayment: (student: Student) => void; importPanel?: ReactNode }) {
  const { students } = actions.data;
  const [query, setQuery] = usePreviewState(actions, 'students.query', '');
  const [grade, setGrade] = usePreviewState(actions, 'students.grade', '');
  const [filter, setFilter] = usePreviewState(actions, 'students.filter', 'all');
  const [sort, setSort] = usePreviewState(actions, 'students.sort', 'name');
  const today = actions.data.businessDate || fallbackToday;
  const grades = [...new Set(students.map(student => student.grade || '年级待补全'))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const planned = useMemo(() => {
    const next = new Map<string, string>();
    for (const item of schedulesInRange(actions.data, today, dateAdd(today, 90))) {
      if (item.status !== '已排期') continue;
      for (const id of item.participants) if (!next.has(id)) next.set(id, `${formatDate(item.day)} ${item.start}–${item.end}`);
    }
    return next;
  }, [actions.data, today]);
  const filtered = useMemo(() => students.filter(student => {
    const text = `${student.name} ${student.grade} ${student.source ?? ''} ${student.stageGoal ?? ''}`.toLocaleLowerCase('zh-CN');
    return text.includes(query.trim().toLocaleLowerCase('zh-CN')) && (!grade || (student.grade || '年级待补全') === grade)
      && (filter === 'all' || (filter === 'renewal' ? needsRenewal(student) : student.currentStatus === filter));
  }).sort((a, b) => (sort === 'balance' ? a.balance - b.balance : 0) || a.name.localeCompare(b.name, 'zh-CN')), [students, query, grade, filter, sort]);
  const activeCount = students.filter(student => !student.currentStatus || student.currentStatus === 'active').length;
  const renewalCount = students.filter(needsRenewal).length;
  return <section className="page preview-page students-page student-directory">
    <header className="page-header"><div><h1>我的学生</h1><p>学生名单、课程安排与课时情况</p></div><Button onClick={onCreate}>+ 新增学生</Button></header>
    {importPanel}
    <div className="student-directory-overview" aria-label="学生概览"><div><span>学生总数</span><strong>{students.length}<small>人</small></strong></div><div><span>在读学生</span><strong>{activeCount}<small>人</small></strong></div><div className={renewalCount ? 'is-warning' : ''}><span>待续费</span><strong>{renewalCount}<small>人</small></strong><p>在读且剩余不超过 3 课时</p></div></div>
    <Card className="student-directory-card" role="region" aria-label="学生名单">
      <div className="student-directory-tabs" aria-label="学生范围">{[['all', '全部学生', students.length], ['renewal', '待续费', renewalCount], ['paused', '已暂停', students.filter(student => student.currentStatus === 'paused').length], ['finished', '已结课', students.filter(student => student.currentStatus === 'finished').length]].map(([key, label, count]) => <button type="button" key={key} aria-pressed={filter === key} aria-label={`${label} ${count}`} onClick={() => setFilter(String(key))}>{label}<span>{count}</span></button>)}</div>
      <div className="student-directory-toolbar"><label className="directory-search"><span className="sr-only">搜索学生</span><Input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索姓名、年级或阶段目标" aria-label="搜索学生" /></label><label>年级<select value={grade} onChange={event => setGrade(event.target.value)}><option value="">全部年级</option>{grades.map(value => <option key={value}>{value}</option>)}</select></label><label>排序<select value={sort} onChange={event => setSort(event.target.value)}><option value="name">按姓名</option><option value="balance">剩余课时从少到多</option></select></label></div>
      <p className="student-directory-count" role="status">显示 {filtered.length} / {students.length} 位学生</p>
      <div className="student-directory-table-wrap"><table className="student-directory-table"><thead><tr><th>学生</th><th>年级</th><th>课程安排</th><th>剩余课时</th><th>课时单价</th><th>状态</th><th>操作</th></tr></thead><tbody>{filtered.map(student => <tr key={student.id}>
        <td data-label="学生"><a className="directory-student-name" href={`#/students/${encodeURIComponent(student.id)}`}><span className="avatar" aria-hidden="true">{student.name.slice(0, 1)}</span><strong>{student.name}</strong></a></td><td data-label="年级">{student.grade || '年级待补全'}</td>
        <td data-label="课程安排" className="directory-course">{planned.get(student.id) || '暂无近期排期'}</td>
        <td data-label="剩余课时"><span className={`directory-balance${needsRenewal(student) ? ' is-low' : ''}`}>{student.balance}<small>课时</small></span></td><td data-label="课时单价">{student.unitPriceCents == null ? '未设置' : `${formatFee(student.unitPriceCents)}/节`}</td>
        <td data-label="状态"><span className="directory-status" data-status={student.currentStatus ?? 'active'}>{studentStatusLabel(student)}</span></td>
        <td data-label="操作"><div className="directory-row-actions"><Button size="sm" variant="ghost" onClick={() => onEdit(student)} aria-label={`编辑${student.name}`}>编辑</Button><Button size="sm" variant="ghost" onClick={() => onPayment(student)} aria-label={`为${student.name}登记缴费`}>缴费</Button><Button size="sm" variant="ghost" asChild><a href={`#/students/${encodeURIComponent(student.id)}`} aria-label={`查看${student.name}的档案`}>档案</a></Button></div></td>
      </tr>)}</tbody></table></div>
      {!filtered.length && <div className="student-directory-empty"><h2>{students.length ? '没有匹配的学生' : '还没有学生'}</h2><p>{students.length ? '调整搜索或筛选条件，查看其他学生。' : '添加学生后，在这里管理课程与课时。'}</p>{students.length ? <Button variant="outline" onClick={() => { setQuery(''); setGrade(''); setFilter('all'); }}>清除筛选</Button> : <Button onClick={onCreate}>新增第一位学生</Button>}</div>}
    </Card>
  </section>;
}
