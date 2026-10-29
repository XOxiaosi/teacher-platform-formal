import { FormEvent, useState } from 'react';
import { Payment, today as fallbackToday } from './data';
import { Confirm, PreviewActions, studentName } from './PreviewApp';
import { usePreviewState } from './ui-state';
import './finance.css';
import './redesign-business.css';
import { formatDate } from '../shared/date-format';
import { commitAction } from './action-result';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';

export function openPaymentRegistration(actions: PreviewActions, studentId = '') {
  const pendingDraft = actions.pendingPayment ? {
    studentId: actions.pendingPayment.studentId,
    amount: String(actions.pendingPayment.amount),
    lessons: String(actions.pendingPayment.lessons),
    date: actions.pendingPayment.date,
    operationId: actions.pendingPayment.id,
  } : undefined;
  actions.open('登记缴费', <PaymentForm actions={actions} initialStudentId={studentId} initialDraft={pendingDraft} pendingRetry={!!pendingDraft} />);
}

export function FinancePage({ actions }: { actions: PreviewActions }) {
  const [studentId, setStudentId] = usePreviewState(actions, 'finance.studentId', '');
  const register = () => openPaymentRegistration(actions, studentId);
  const students = actions.data.students.filter((student) => !studentId || student.id === studentId);
  const records = actions.data.payments.filter((payment) => !studentId || payment.studentId === studentId);
  return <section className="page preview-page finance-page">
    <header className="page-header"><h1>缴费课时</h1><Button onClick={register}>登记缴费</Button></header>
    <label className="finance-filter">查看学生<select value={studentId} onChange={(event) => setStudentId(event.target.value)}><option value="">全部学生</option>{actions.data.students.map((student) => <option key={student.id} value={student.id}>{student.name}</option>)}</select></label>
    <div className="finance-stats" aria-label={studentId ? `${studentName(actions.data, studentId)}的课时概览` : '全部学生课时概览'}>
      <Card><CardContent><span>{studentId ? '当前学生' : '学生总数'}</span><strong>{studentId ? studentName(actions.data, studentId) : students.length}</strong></CardContent></Card>
      <Card><CardContent><span>{studentId ? '续费状态' : '待续费提醒'}</span><strong>{studentId ? students[0]?.balance <= 3 ? '待续费' : '充足' : students.filter((s) => s.balance <= 3).length}</strong></CardContent></Card>
      <Card><CardContent><span>缴费记录</span><strong>{records.length}</strong></CardContent></Card>
      <Card><CardContent><span>{studentId ? '剩余课时' : '剩余总课时'}</span><strong>{students.reduce((sum, student) => sum + student.balance, 0)}</strong></CardContent></Card>
    </div>
    {!records.length ? <Card className="white-card finance-empty"><CardContent><h2>暂无缴费记录</h2><p>{studentId ? `${studentName(actions.data, studentId)}还没有缴费记录。` : '登记第一笔缴费后，可在这里查看课时变化。'}</p><Button variant="outline" onClick={register}>登记第一笔缴费</Button></CardContent></Card> : <Card className="white-card schedule-table finance-table"><CardContent><div className="schedule-table-scroll"><table><thead><tr><th>学生</th><th>金额</th><th>增加课时</th><th>登记日期</th></tr></thead><tbody>{records.map((payment) => <tr key={payment.id}><td data-label="学生">{studentName(actions.data, payment.studentId)}</td><td data-label="金额" className="money">¥{payment.amount}</td><td data-label="增加课时">+{payment.lessons}</td><td data-label="登记日期"><time dateTime={payment.date}>{formatDate(payment.date)}</time></td></tr>)}</tbody></table></div></CardContent></Card>}
  </section>;
}

type PaymentDraft = { studentId: string; amount: string; lessons: string; date?: string; operationId?: string };
function PaymentForm({ actions, initialStudentId = '', initialDraft, pendingRetry = false }: { actions: PreviewActions; initialStudentId?: string; initialDraft?: PaymentDraft; pendingRetry?: boolean }) {
  const today = actions.data.businessDate || fallbackToday;
  const [draft, setDraft] = useState<PaymentDraft>(initialDraft || { studentId: initialStudentId, amount: '', lessons: '' });
  const [error, setError] = useState('');
  const { studentId, amount, lessons } = draft;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const student = actions.data.students.find((item) => item.id === studentId);
    if (!student || !Number.isFinite(Number(amount)) || Number(amount) <= 0 || !Number.isInteger(Number(lessons)) || Number(lessons) <= 0) { setError('请选择学生，填写有效金额和正整数课时。'); return; }
    const payment: Payment = { id: draft.operationId || `p-${crypto.randomUUID()}`, studentId, amount: Number(amount), lessons: Number(lessons), date: draft.date || today };
    const retryDraft = { ...draft, date: payment.date, operationId: payment.id };
    actions.open('确认登记缴费', <Confirm text={<>为 {student.name} 登记 ¥{payment.amount} / {payment.lessons} 课时。剩余课时：{student.balance} → {student.balance + payment.lessons}。</>} onCancel={() => actions.open('登记缴费', <PaymentForm actions={actions} initialDraft={retryDraft} />)} onConfirm={() => commitAction(actions, () => actions.addPayment(payment), () => { actions.close(); actions.toast('缴费已登记，课时已更新'); })} label="确认登记" cancelLabel="返回修改" />);
  };
  return <form onSubmit={submit}>{pendingRetry && <p role="status">上次缴费回执尚未确认，已恢复原登记内容。请核对后重试。</p>}<label>学生<select value={studentId} onChange={(event) => setDraft({ ...draft, studentId: event.target.value })} required><option value="">请选择</option>{actions.data.students.map((student) => <option key={student.id} value={student.id}>{student.name}</option>)}</select></label><label>金额<Input type="number" min="0.01" step="0.01" value={amount} onChange={(event) => setDraft({ ...draft, amount: event.target.value })} required /></label><label>增加课时<Input type="number" min="1" step="1" value={lessons} onChange={(event) => setDraft({ ...draft, lessons: event.target.value })} required /></label>{error && <p role="alert">{error}</p>}<div className="dialog-actions"><Button type="button" variant="outline" onClick={actions.close}>取消</Button><Button>下一步确认</Button></div></form>;
}
