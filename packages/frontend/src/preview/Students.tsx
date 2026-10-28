import { FormEvent, ReactNode, useMemo, useState } from 'react';
import { PreviewActions, studentName } from './PreviewApp';
import { Schedule, Student, today as fallbackToday } from './data';
import { dateAdd, groupObjectLabel, schedulesInRange } from './recurrence';
import { openScheduleDetails } from './ScheduleDetails';
import { NewScheduleForm } from './ScheduleForm';
import { StudentRecurrenceRules } from './RecurrenceRules';
import { usePreviewState } from './ui-state';
import './students-edit.css';
import './redesign-business.css';
import { formatDate } from '../shared/date-format';
import { commitAction } from './action-result';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { StudentPriceEditor, parsePrice, priceInput } from './student-price';

function inStudentProjection(item: Schedule, studentId: string) { return item.participants.includes(studentId); }

export function StudentPages({ actions, studentId, recordPanel, timelinePanel, ledgerPanel, communicationPanel }: { actions: PreviewActions; studentId?: string; recordPanel?: (studentId: string) => ReactNode; timelinePanel?: (studentId: string) => ReactNode; ledgerPanel?: (studentId: string) => ReactNode; communicationPanel?: (studentId: string) => ReactNode }) { const student = actions.data.students.find((item) => item.id === studentId); return student ? <StudentDetail key={student.id} actions={actions} student={student} recordPanel={recordPanel} timelinePanel={timelinePanel} ledgerPanel={ledgerPanel} communicationPanel={communicationPanel} /> : <StudentList actions={actions} />; }

function StudentList({ actions }: { actions: PreviewActions }) {
  const [query, setQuery] = usePreviewState(actions, 'students.query', ''); const [grade, setGrade] = usePreviewState(actions, 'students.grade', '');
  const grades = [...new Set(actions.data.students.map((item) => item.grade))];
  const filtered = useMemo(() => actions.data.students.filter((item) => `${item.name}${item.grade}`.includes(query.trim()) && (!grade || item.grade === grade)), [actions.data.students, grade, query]);
  const newStudent = () => actions.open('新增学生', <StudentForm onCancel={actions.close} onSave={(name, studentGrade, unitPriceCents) => { if (actions.saveStudent) return commitAction(actions, () => actions.saveStudent!(name, studentGrade, undefined, unitPriceCents), () => { actions.close(); actions.toast('学生已添加'); }); actions.setData((old) => ({ ...old, students: [...old.students, { id: `s-${Date.now()}`, name, grade: studentGrade, unitPriceCents, balance: 0, notes: [] }] })); actions.close(); actions.toast('学生已添加'); }} />);
  const editStudent = (student: Student) => actions.open(`编辑学生 · ${student.name}`, <StudentForm student={student} onCancel={actions.close} onSave={(name, studentGrade, unitPriceCents) => saveStudent(actions, student, name, studentGrade, unitPriceCents)} />);
  return <section className="page preview-page students-page"><header className="page-header"><div><h1>我的学生</h1><p>共 {actions.data.students.length} 位学生</p></div><Button onClick={newStudent}>+ 新增学生</Button></header><div className="student-filters"><label className="search"><Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索学生姓名…" aria-label="搜索学生" /></label><label className="grade-filter">年级<select value={grade} onChange={(event) => setGrade(event.target.value)}><option value="">全部年级</option>{grades.map((item) => <option key={item} value={item}>{item}</option>)}</select></label></div><Card className="white-card student-list">{filtered.map((student) => <div className="student-row" key={student.id}><a href={`#/students/${student.id}`}><b className="avatar">{student.name.slice(0, 1)}</b><span className="student-row-details"><strong>{student.name}</strong><small>{student.grade}</small><small>学校：待补充</small></span><Badge variant="secondary">{student.balance} 课时</Badge><i>›</i></a><Button variant="outline" size="sm" onClick={() => editStudent(student)} aria-label={`编辑${student.name}`}>编辑</Button></div>)}{!filtered.length && <p className="empty">没有匹配的学生</p>}</Card></section>;
}

function saveStudent(actions: PreviewActions, student: Student, name: string, grade: string, unitPriceCents: number | null) { if (actions.saveStudent) return commitAction(actions, () => actions.saveStudent!(name, grade, student.id, unitPriceCents), () => { actions.close(); actions.toast('学生资料已更新'); }); actions.setData((old) => ({ ...old, students: old.students.map((item) => item.id === student.id ? { ...item, name, grade, unitPriceCents } : item) })); actions.close(); actions.toast('学生资料已更新'); }

function StudentForm({ student, onCancel, onSave }: { student?: Student; onCancel: () => void; onSave: (name: string, grade: string, unitPriceCents: number | null) => void }) {
  const [name, setName] = useState(student?.name || ''); const [grade, setGrade] = useState(student?.grade || ''); const [error, setError] = useState(''); const [price, setPrice] = useState(() => priceInput(student?.unitPriceCents));
  const submit = (event: FormEvent) => { event.preventDefault(); const cleanName = name.trim(); const cleanGrade = grade.trim(); if (!cleanName || !cleanGrade) return setError('姓名和年级不能为空。'); try { const cents = parsePrice(price); setError(''); onSave(cleanName, cleanGrade, cents); } catch (cause) { setError(cause instanceof Error ? cause.message : '单价无效'); } };
  return <form className="student-edit-form" onSubmit={submit}><label>姓名<Input autoFocus value={name} onChange={(event) => setName(event.target.value)} aria-label="姓名" /></label><label>年级<Input value={grade} onChange={(event) => setGrade(event.target.value)} aria-label="年级" /></label><label>单价（元/节）<Input aria-label="单价（元/节）" inputMode="decimal" value={price} onChange={event => setPrice(event.target.value)} placeholder="可稍后填写" /></label>{error && <p className="form-error" role="alert">{error}</p>}<div className="dialog-actions"><Button type="button" variant="outline" onClick={onCancel}>取消</Button><Button>{student ? '保存修改' : '保存学生'}</Button></div></form>;
}

function StudentDetail({ actions, student, recordPanel, timelinePanel, ledgerPanel, communicationPanel }: { actions: PreviewActions; student: Student; recordPanel?: (studentId: string) => ReactNode; timelinePanel?: (studentId: string) => ReactNode; ledgerPanel?: (studentId: string) => ReactNode; communicationPanel?: (studentId: string) => ReactNode }) {
  const today = actions.data.businessDate || fallbackToday;
  const [record, setRecord] = usePreviewState(actions, `student.record.${student.id}`, ''); const [recordError, setRecordError] = useState(''); const [showAll, setShowAll] = useState(false); const projected = schedulesInRange(actions.data, today, dateAdd(today, 30)).filter((item) => inStudentProjection(item, student.id)); const future = projected.filter((item) => item.status === '已排期').sort((a, b) => `${a.day}${a.start}`.localeCompare(`${b.day}${b.start}`)); const visibleFuture = showAll ? future : future.slice(0, 3); const historical = actions.data.schedules.filter((item) => item.status === '已完成' && inStudentProjection(item, student.id)).sort((a, b) => `${a.day}${a.start}`.localeCompare(`${b.day}${b.start}`)); const cancelled = actions.data.schedules.filter((item) => !item.voided && item.status === '已取消' && inStudentProjection(item, student.id)).sort((a, b) => `${a.day}${a.start}`.localeCompare(`${b.day}${b.start}`)); const [showCancelled, setShowCancelled] = useState(false); const completions = actions.data.completionRecords.filter((item) => item.studentId === student.id);
  const edit = () => actions.open(`编辑学生 · ${student.name}`, <StudentForm student={student} onCancel={actions.close} onSave={(name, grade, unitPriceCents) => saveStudent(actions, student, name, grade, unitPriceCents)} />);
  const saveRecord = () => { if (!record.trim()) return setRecordError('请输入记录内容。'); if (actions.prepareRecord) return commitAction(actions, () => actions.prepareRecord!(student.id, record.trim(), () => { setRecord(''); setRecordError(''); })); actions.setData((old) => ({ ...old, students: old.students.map((item) => item.id === student.id ? { ...item, notes: [record.trim(), ...item.notes] } : item) })); setRecord(''); setRecordError(''); actions.toast('记录已保存'); };
  const openSchedule = () => actions.open('新增排期', <NewScheduleForm actions={actions} initialStudentId={student.id} initialDay={today} />);
  return <section className="page preview-page student-detail-page">
    <Button asChild variant="link"><a className="back" href="#/students">‹ 返回学生</a></Button>
    <header className="student-summary">
      <div className="student-identity"><b className="avatar large">{student.name.slice(0, 1)}</b><div><h1>{student.name}</h1><p>{student.grade}</p></div></div>
      <StudentPriceEditor key={student.id} student={student} actions={actions} />
      <div className="student-balance"><span>课时余额</span><div><strong>{student.balance}</strong><small>课时</small></div></div>
      <div className="student-summary-actions"><Button variant="outline" onClick={edit}>编辑资料</Button><Button onClick={openSchedule}>安排排期</Button></div>
    </header>
    {actions.connected && <nav className="button-row" aria-label="学生教学工作"><a className="button secondary" href={`#/assessments/${encodeURIComponent(student.id)}`}>测评分析</a><a className="button secondary" href={`#/results/${encodeURIComponent(student.id)}`}>报告与练习</a></nav>}
    <StudentRecurrenceRules actions={actions} studentId={student.id} />
    <div className="student-reading">{!recordPanel && <section className="student-record-entry"><h2>新增记录</h2><label className="sr-only" htmlFor="record">新增记录</label><Textarea id="record" value={record} onChange={(event) => { setRecord(event.target.value); setRecordError(''); }} placeholder="记录一条备注…" />{recordError && <p className="form-error" role="alert">{recordError}</p>}<Button variant="outline" onClick={saveRecord}>保存记录</Button></section>}{recordPanel ? recordPanel(student.id) : <section className="saved-records"><h2>已保存记录</h2>{student.notes.length ? <div className="note-list">{student.notes.map((note, index) => <p key={`${note}-${index}`}>{note}</p>)}</div> : <p className="empty">暂无已保存记录</p>}</section>}{communicationPanel?.(student.id)}{timelinePanel?.(student.id)}{ledgerPanel?.(student.id)}<section><h2>未来排期</h2>{visibleFuture.map((item) => <ScheduleSummary key={item.id} item={item} actions={actions} student={student} />)}{future.length > 3 && <Button variant="outline" size="sm" className="schedule-expand" onClick={() => setShowAll((value) => !value)}>{showAll ? '收起排期' : `展开全部 ${future.length} 次排期`}</Button>}{!future.length && <p className="empty">暂无未来排期</p>}</section><section className="timeline-history"><h2>历史完成</h2>{historical.length ? historical.map((item) => <ScheduleSummary key={item.id} item={item} actions={actions} student={student} />) : <p className="empty">暂无历史完成课程</p>}{!ledgerPanel && <><h3>课时流水</h3>{completions.length ? completions.map((item) => <div className="compact-schedule" key={item.id}><b>完成课时记录 · {formatDate(item.date)}</b><small>本次余额：{item.before} → {item.after} 课时</small></div>) : <p className="empty">暂无课时流水</p>}</>}</section><section className="cancelled-history"><Button variant="ghost" className="section-toggle" aria-expanded={showCancelled} onClick={() => setShowCancelled((value) => !value)}>已取消课程（{cancelled.length}）</Button>{showCancelled && (cancelled.length ? cancelled.map((item) => <ScheduleSummary key={item.id} item={item} actions={actions} student={student} />) : <p className="empty">暂无已取消课程</p>)}</section></div></section>;
}

function ScheduleSummary({ item, actions, student }: { item: Schedule; actions: PreviewActions; student: Student }) {
  const audience = item.format === '小班' ? groupObjectLabel(actions.data, item.participants) : student.name;
  const location = item.location.trim();
  const showLocation = item.status !== '已完成' || (location && !['地点待补充', '待补充地点', '待补充'].includes(location));
  return <article className="compact-schedule schedule-summary"><div className="schedule-tags"><Badge variant="outline">时间：{formatDate(item.day)} {item.start}–{item.end}</Badge><Badge variant="outline">对象：{audience}</Badge>{showLocation && <Badge variant="outline">地点：{item.location}</Badge>}</div><Button variant="link" size="sm" className="text-button" onClick={() => openScheduleDetails(actions, item)}>查看详情</Button></article>;
}
