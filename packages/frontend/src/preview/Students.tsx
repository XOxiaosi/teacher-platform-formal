import { FormEvent, ReactNode, useLayoutEffect, useRef, useState } from 'react';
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
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { StudentPriceEditor, parsePrice, priceInput, formatFee } from './student-price';
import { StudentDirectory, studentStatusLabel } from './StudentDirectory';
import { openPaymentRegistration } from './Finance';
import './student-directory.css';

function inStudentProjection(item: Schedule, studentId: string) { return item.participants.includes(studentId); }

export function StudentPages({ actions, studentId, recordPanel, timelinePanel, ledgerPanel, communicationPanel, importPanel }: { actions: PreviewActions; studentId?: string; recordPanel?: (studentId: string) => ReactNode; timelinePanel?: (studentId: string) => ReactNode; ledgerPanel?: (studentId: string) => ReactNode; communicationPanel?: (studentId: string) => ReactNode; importPanel?: ReactNode }) { const student = actions.data.students.find((item) => item.id === studentId); return student ? <StudentDetail key={student.id} actions={actions} student={student} recordPanel={recordPanel} timelinePanel={timelinePanel} ledgerPanel={ledgerPanel} communicationPanel={communicationPanel} /> : <StudentList actions={actions} importPanel={importPanel} />; }

function StudentList({ actions, importPanel }: { actions: PreviewActions; importPanel?: ReactNode }) {
  const newStudent = () => actions.open('新增学生', <StudentForm onCancel={actions.close} onSave={(name, grade, unitPriceCents) => {
    if (actions.saveStudent) return commitAction(actions, () => actions.saveStudent!(name, grade, undefined, unitPriceCents), () => { actions.close(); actions.toast('学生已添加'); });
    actions.setData(old => ({ ...old, students: [...old.students, { id: `s-${Date.now()}`, name, grade, unitPriceCents, balance: 0, notes: [] }] }));
    actions.close(); actions.toast('学生已添加');
  }} />);
  const editStudent = (student: Student) => actions.open(`编辑学生 · ${student.name}`, <StudentForm student={student} onCancel={actions.close} onSave={(name, grade, unitPriceCents) => saveStudent(actions, student, name, grade, unitPriceCents)} />);
  return <StudentDirectory actions={actions} onCreate={newStudent} onEdit={editStudent} onPayment={student => openPaymentRegistration(actions, student.id)} importPanel={importPanel} />;
}
function saveStudent(actions: PreviewActions, student: Student, name: string, grade: string, unitPriceCents: number | null) { if (actions.saveStudent) return commitAction(actions, () => actions.saveStudent!(name, grade, student.id, unitPriceCents), () => { actions.close(); actions.toast('学生资料已更新'); }); actions.setData((old) => ({ ...old, students: old.students.map((item) => item.id === student.id ? { ...item, name, grade, unitPriceCents } : item) })); actions.close(); actions.toast('学生资料已更新'); }

function StudentForm({ student, onCancel, onSave }: { student?: Student; onCancel: () => void; onSave: (name: string, grade: string, unitPriceCents: number | null) => void }) {
  const [name, setName] = useState(student?.name || ''); const [grade, setGrade] = useState(student?.grade || ''); const [error, setError] = useState(''); const [price, setPrice] = useState(() => priceInput(student?.unitPriceCents));
  const submit = (event: FormEvent) => { event.preventDefault(); const cleanName = name.trim(); const cleanGrade = grade.trim(); if (!cleanName) return setError('姓名不能为空。'); try { const cents = parsePrice(price); setError(''); onSave(cleanName, cleanGrade, cents); } catch (cause) { setError(cause instanceof Error ? cause.message : '单价无效'); } };
  return <form className="student-edit-form" onSubmit={submit}><label>姓名<Input autoFocus value={name} onChange={(event) => setName(event.target.value)} aria-label="姓名" /></label><label>年级<Input value={grade} onChange={(event) => setGrade(event.target.value)} aria-label="年级" placeholder="可稍后填写" /></label><label>单价（元/节）<Input aria-label="单价（元/节）" inputMode="decimal" value={price} onChange={event => setPrice(event.target.value)} placeholder="可稍后填写" /></label>{error && <p className="form-error" role="alert">{error}</p>}<div className="dialog-actions"><Button type="button" variant="outline" onClick={onCancel}>取消</Button><Button>{student ? '保存修改' : '保存学生'}</Button></div></form>;
}

function StudentDetail({ actions, student, recordPanel, timelinePanel, ledgerPanel, communicationPanel }: { actions: PreviewActions; student: Student; recordPanel?: (studentId: string) => ReactNode; timelinePanel?: (studentId: string) => ReactNode; ledgerPanel?: (studentId: string) => ReactNode; communicationPanel?: (studentId: string) => ReactNode }) {
  const detail = useRef<HTMLElement>(null);
  useLayoutEffect(() => { const main = detail.current?.closest('main'); if (main) main.scrollTop = 0; }, [student.id]);
  const today = actions.data.businessDate || fallbackToday;
  const [record, setRecord] = usePreviewState(actions, `student.record.${student.id}`, ''); const [recordError, setRecordError] = useState(''); const [showAll, setShowAll] = useState(false); const projected = schedulesInRange(actions.data, today, dateAdd(today, 30)).filter((item) => inStudentProjection(item, student.id)); const future = projected.filter((item) => item.status === '已排期').sort((a, b) => `${a.day}${a.start}`.localeCompare(`${b.day}${b.start}`)); const visibleFuture = showAll ? future : future.slice(0, 3); const historical = actions.data.schedules.filter((item) => item.status === '已完成' && inStudentProjection(item, student.id)).sort((a, b) => `${a.day}${a.start}`.localeCompare(`${b.day}${b.start}`)); const cancelled = actions.data.schedules.filter((item) => !item.voided && item.status === '已取消' && inStudentProjection(item, student.id)).sort((a, b) => `${a.day}${a.start}`.localeCompare(`${b.day}${b.start}`)); const [showCancelled, setShowCancelled] = useState(false); const completions = actions.data.completionRecords.filter((item) => item.studentId === student.id);
  const edit = () => actions.open(`编辑学生 · ${student.name}`, <StudentForm student={student} onCancel={actions.close} onSave={(name, grade, unitPriceCents) => saveStudent(actions, student, name, grade, unitPriceCents)} />);
  const saveRecord = () => { if (!record.trim()) return setRecordError('请输入记录内容。'); if (actions.prepareRecord) return commitAction(actions, () => actions.prepareRecord!(student.id, record.trim(), () => { setRecord(''); setRecordError(''); })); actions.setData((old) => ({ ...old, students: old.students.map((item) => item.id === student.id ? { ...item, notes: [record.trim(), ...item.notes] } : item) })); setRecord(''); setRecordError(''); actions.toast('记录已保存'); };
  const openSchedule = () => actions.open('新增排期', <NewScheduleForm actions={actions} initialStudentId={student.id} initialDay={today} />);
  const payments = actions.data.payments.filter(payment => payment.studentId === student.id).sort((a, b) => b.date.localeCompare(a.date));
  const totalPaid = payments.reduce((sum, payment) => sum + payment.amount, 0);
  const jump = (section: string) => document.getElementById(`student-detail-${section}`)?.scrollIntoView({ block: 'start' });
  return <section ref={detail} className="page preview-page student-detail-page">
    <Button asChild variant="link"><a className="back" href="#/students">‹ 返回学生</a></Button>
    <header className="student-summary">
      <div className="student-identity"><b className="avatar large">{student.name.slice(0, 1)}</b><div><h1>{student.name}</h1><p>{student.grade || '年级待补全'} · {studentStatusLabel(student)}</p></div></div>
      <StudentPriceEditor key={student.id} student={student} actions={actions} />
      <div className="student-balance"><span>课时余额</span><div><strong>{student.balance}</strong><small>课时</small></div></div>
      <div className="student-summary-actions"><Button variant="outline" onClick={edit}>编辑资料</Button><Button variant="outline" onClick={() => openPaymentRegistration(actions, student.id)}>登记缴费</Button><Button onClick={openSchedule}>安排排期</Button></div>
    </header>
    <nav className="student-section-nav" aria-label="档案分区">{[['about', '基本信息'], ['courses', '课程与出勤'], ['finance', '缴费课时'], ['records', '教学记录']].map(([key, label]) => <Button variant="ghost" key={key} aria-controls={`student-detail-${key}`} onClick={() => jump(key)}>{label}</Button>)}{actions.connected && <><a href={`#/assessments/${encodeURIComponent(student.id)}`}>测评分析</a><a href={`#/results/${encodeURIComponent(student.id)}`}>报告与练习</a></>}</nav>
    <section id="student-detail-about" className="student-profile-section" aria-label="学生基本信息"><h2>基本信息</h2><dl className="student-profile-grid"><div><dt>当前状态</dt><dd>{studentStatusLabel(student)}</dd></div><div><dt>学生来源</dt><dd>{student.source || '未填写'}</dd></div><div><dt>建档时间</dt><dd>{student.createdAt ? formatDate(student.createdAt) : '未记录'}</dd></div><div className="student-profile-goal"><dt>阶段目标</dt><dd>{student.stageGoal || '未填写'}</dd></div></dl></section>
    <section id="student-detail-courses" className="student-profile-section" aria-label="学生课程与出勤"><h2>课程与出勤</h2><StudentRecurrenceRules actions={actions} studentId={student.id} />
      <section><h3>未来排期</h3>{visibleFuture.map(item => <ScheduleSummary key={item.id} item={item} actions={actions} student={student} />)}{future.length > 3 && <Button variant="outline" size="sm" className="schedule-expand" onClick={() => setShowAll(value => !value)}>{showAll ? '收起排期' : `展开全部 ${future.length} 次排期`}</Button>}{!future.length && <p className="empty">暂无未来排期</p>}</section>
      <section className="timeline-history"><h3>历史完成</h3>{historical.length ? historical.map(item => <ScheduleSummary key={item.id} item={item} actions={actions} student={student} />) : <p className="empty">暂无历史完成课程</p>}</section>
      <section className="cancelled-history"><Button variant="ghost" className="section-toggle" aria-expanded={showCancelled} onClick={() => setShowCancelled(value => !value)}>已取消课程（{cancelled.length}）</Button>{showCancelled && (cancelled.length ? cancelled.map(item => <ScheduleSummary key={item.id} item={item} actions={actions} student={student} />) : <p className="empty">暂无已取消课程</p>)}</section>
    </section>
    <section id="student-detail-finance" className="student-profile-section" aria-label="学生缴费与课时"><div className="student-section-heading"><div><h2>缴费课时</h2><p>{payments.length} 笔缴费 · 累计 {formatFee(Math.round(totalPaid * 100))}</p></div><Button variant="outline" onClick={() => openPaymentRegistration(actions, student.id)}>新增缴费</Button></div>
      {payments.length ? <div className="student-payments-wrap"><table className="student-payments-table"><thead><tr><th>缴费日期</th><th>金额</th><th>增加课时</th></tr></thead><tbody>{payments.map(payment => <tr key={payment.id}><td>{formatDate(payment.date)}</td><td>{formatFee(Math.round(payment.amount * 100))}</td><td>+{payment.lessons} 课时</td></tr>)}</tbody></table></div> : <p className="empty">暂无缴费记录</p>}
      {ledgerPanel ? ledgerPanel(student.id) : <section><h3>课时流水</h3>{completions.length ? completions.map(item => <div className="compact-schedule" key={item.id}><b>完成课时记录 · {formatDate(item.date)}</b><small>本次余额：{item.before} → {item.after} 课时</small></div>) : <p className="empty">暂无课时流水</p>}</section>}
    </section>
    <section id="student-detail-records" className="student-profile-section student-reading" aria-label="学生教学记录"><h2>教学记录</h2>{!recordPanel && <section className="student-record-entry"><h3>新增记录</h3><label className="sr-only" htmlFor="record">新增记录</label><Textarea id="record" value={record} onChange={event => { setRecord(event.target.value); setRecordError(''); }} placeholder="记录一条备注…" />{recordError && <p className="form-error" role="alert">{recordError}</p>}<Button variant="outline" onClick={saveRecord}>保存记录</Button></section>}{recordPanel ? recordPanel(student.id) : <section className="saved-records"><h3>已保存记录</h3>{student.notes.length ? <div className="note-list">{student.notes.map((note, index) => <p key={`${note}-${index}`}>{note}</p>)}</div> : <p className="empty">暂无已保存记录</p>}</section>}{communicationPanel?.(student.id)}{timelinePanel?.(student.id)}</section>
  </section>;
}
function ScheduleSummary({ item, actions, student }: { item: Schedule; actions: PreviewActions; student: Student }) {
  const audience = item.format === '小班' ? groupObjectLabel(actions.data, item.participants) : student.name;
  const location = item.location.trim();
  const showLocation = item.status !== '已完成' || (location && !['地点待补充', '待补充地点', '待补充'].includes(location));
  return <article className="compact-schedule schedule-summary"><div className="schedule-tags"><Badge variant="outline">时间：{formatDate(item.day)} {item.start}–{item.end}</Badge><Badge variant="outline">对象：{audience}</Badge>{showLocation && <Badge variant="outline">地点：{item.location}</Badge>}</div><Button variant="link" size="sm" className="text-button" onClick={() => openScheduleDetails(actions, item)}>查看详情</Button></article>;
}
