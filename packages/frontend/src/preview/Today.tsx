import { FormEvent, useState, type ReactNode } from 'react';
import { PreviewActions } from './PreviewApp';
import { Schedule, today as fallbackToday } from './data';
import { scheduleObjectLabel, schedulesInRange } from './recurrence';
import { openScheduleDetails } from './ScheduleDetails';
import './today-columns.css';
import './redesign-business.css';
import { commitAction } from './action-result';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { MemoList } from './MemoList';
import { formatFee } from './student-price';

function ScheduleCard({ item, actions }: { item: Schedule; actions: PreviewActions }) {
  return <article className="today-course-row"><Button variant="ghost" className="today-course-open" aria-label={`查看 ${item.start} 至 ${item.end} ${scheduleObjectLabel(actions.data, item)} 排期详情`} onClick={() => openScheduleDetails(actions, item)}><dl>
    <div className="today-course-time"><dt className="sr-only">时间</dt><dd><time>{item.start}<small>{item.end}</small></time></dd></div>
    <div className="today-course-person"><dt className="sr-only">对象</dt><dd><b>{scheduleObjectLabel(actions.data, item)}</b></dd></div>
    <div className="today-course-place"><dt className="sr-only">地点</dt><dd>{item.location || '待补充地点'}</dd></div>
  </dl><span className="today-course-arrow" aria-hidden="true">›</span></Button></article>;
}

function weeklyFeeNote(fee: NonNullable<PreviewActions['data']['weeklyTeachingFee']> | undefined): string {
  if (!fee) return '当前未取得课酬数据';
  if (fee.unpricedLessonCount > 0) return `另有 ${fee.unpricedLessonCount} 节未计价，未计入本周课酬`;
  if (fee.attendedLessonCount === 0) return '本周暂无已完成课程';
  if (fee.amountCents === 0) return `已完成 ${fee.attendedLessonCount} 节 · 均按 0 元计价`;
  return `本周已计价 ${fee.attendedLessonCount} 节`;
}

export function TodayPage({ actions, excelUpload }: { actions: PreviewActions; excelUpload?: ReactNode }) {
  const today = actions.data.businessDate || fallbackToday;
  const [memo, setMemo] = useState('');
  const allSchedules = schedulesInRange(actions.data, today, today);
  const schedules = allSchedules.filter((item) => item.status !== '已取消');
  const pending = schedules.filter((item) => item.status === '已排期').length;
  const lowBalance = actions.data.students.filter((item) => item.balance <= 3).length;
  const weeklyFee = actions.data.weeklyTeachingFee;
  const showPending = () => actions.setUi?.((old) => ({ ...old, 'schedule.status': '已排期', 'schedule.view': 'list', 'schedule.weekOffset': 0 }));
  const addMemo = (event: FormEvent) => { event.preventDefault(); if (!memo.trim()) return; if (actions.saveMemo) return commitAction(actions, () => actions.saveMemo!(memo.trim()), () => setMemo('')); actions.setData((old) => ({ ...old, memos: [...old.memos, { id: `m-${Date.now()}`, text: memo.trim(), done: false }] })); setMemo(''); };
  const toggleMemo = (id: string) => actions.toggleMemo ? commitAction(actions, () => actions.toggleMemo!(id, !actions.data.memos.find((item) => item.id === id)?.done)) : actions.setData((old) => ({ ...old, memos: old.memos.map((item) => item.id === id ? { ...item, done: !item.done } : item) }));
  const readableToday = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric', weekday: 'short' }).format(new Date(`${today}T12:00:00+08:00`));
  return <section className="page preview-page today-page">
    <header className="page-header today-page-header"><div><h1>今日工作台</h1><p>{readableToday} · 今天有 {schedules.length} 项排期</p></div>{excelUpload}</header>
    <div className="today-overview" aria-label="今日重点">
      <div className="today-kpi today-kpi-courses"><span>今日排期</span><strong>{schedules.length}</strong><small>含待上课与已完成</small></div>
      <div className="today-kpi today-kpi-pending"><span>待完成</span><strong>{pending}</strong><small>{pending > 0 ? '今天尚待处理' : '今天的课程已处理'}</small><a className="today-kpi-action" href="#/schedules" onClick={showPending}>{pending > 0 ? '查看并处理排期' : '打开日程安排'}</a></div>
      <div className="today-kpi today-kpi-fee"><span>本周课酬</span><strong>{weeklyFee ? formatFee(weeklyFee.amountCents) : '—'}</strong><small>{weeklyFeeNote(weeklyFee)}</small></div>
    </div>
    {lowBalance > 0 && <p className="balance-notice" role="status"><a href="#/students">余额预警 · {lowBalance} 位学生</a></p>}
    <div className="today-grid"><section aria-label="今日排期"><h2>今日排期</h2>
      {schedules.length === 0 && <Card className="white-card today-empty"><CardContent><p>今天没有待上或已完成的课程。</p><Button asChild variant="link"><a className="text-link" href="#/schedules">安排课程</a></Button></CardContent></Card>}
      {(['已排期', '已完成'] as const).map((status) => {
        const items = schedules.filter((item) => item.status === status);
        return items.length > 0 && <section className="today-course-group" key={status} aria-label={status === '已排期' ? '待上课程' : '已完成课程'}><h3>{status === '已排期' ? '待上课程' : '已完成课程'}<Badge variant="secondary">{items.length}</Badge></h3><Card className="white-card">{items.map((item) => <ScheduleCard key={item.id} item={item} actions={actions} />)}</Card></section>;
      })}
      {allSchedules.some((item) => item.status === '已取消') && <details className="today-cancelled"><summary>已取消课程 · {allSchedules.filter((item) => item.status === '已取消').length}</summary><Card className="white-card">{allSchedules.filter((item) => item.status === '已取消').map((item) => <ScheduleCard key={item.id} item={item} actions={actions} />)}</Card></details>}
    </section><div className="today-side"><section><div className="section-head"><h2>备忘录</h2>{actions.connected && <Button asChild variant="link" size="sm"><a href="#/daily-review">管理备忘与每日回顾</a></Button>}<Badge variant="secondary">{actions.data.memos.filter((item) => !item.done).length} 项</Badge></div><Card className="white-card memo-card"><CardContent><MemoList memos={actions.data.memos} onToggle={toggleMemo} /><form className="memo-add" onSubmit={addMemo}><label className="sr-only" htmlFor="new-memo">添加备忘</label><Input id="new-memo" value={memo} onChange={(event) => setMemo(event.target.value)} placeholder="添加备忘…" /><Button variant="outline" size="sm" disabled={!memo.trim()}>添加</Button></form></CardContent></Card></section></div></div>
  </section>;
}
