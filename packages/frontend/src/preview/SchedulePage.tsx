import { useMemo, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import type { Schedule } from './data';
import { today as fallbackToday } from './data';
import type { PreviewActions } from './PreviewApp';
import { dateAdd, scheduleConflict, scheduleObjectLabel, schedulesInRange } from './recurrence';
import { openScheduleDetails, openScheduleRescheduleProposal } from './ScheduleDetails';
import { NewScheduleForm } from './ScheduleForm';
import { usePreviewState } from './ui-state';
import './schedule.css';
import './redesign-business.css';
import { formatDate } from '../shared/date-format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

type StatusFilter = '全部' | Schedule['status'];
type ScheduleView = 'week' | 'list';

export const SCHEDULE_HOUR_HEIGHT = 34;
export const SCHEDULE_SNAP_MINUTES = 30;

function mondayFor(value: string, offset: number) {
  return dateAdd(value, -((new Date(`${value}T12:00:00Z`).getUTCDay() + 6) % 7) + offset * 7);
}

function weekday(value: string) {
  return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][new Date(`${value}T12:00:00Z`).getUTCDay()];
}

function clockMinutes(value: string) {
  const [hour, minute] = value.split(':').map(Number);
  return hour * 60 + minute;
}

function minutesClock(value: number) {
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

/** Keep the grabbed point under the pointer while snapping the course start. */
export function scheduleDropProposal(item: Schedule, day: string, pointerY: number, columnTop: number, baseStart: number, grabOffset = 0): Schedule | null {
  const duration = clockMinutes(item.end) - clockMinutes(item.start);
  if (![pointerY, columnTop, baseStart, grabOffset, duration].every(Number.isFinite) || duration <= 0 || grabOffset < 0) return null;
  const snapped = Math.round(((pointerY - columnTop - grabOffset) * 60 / SCHEDULE_HOUR_HEIGHT) / SCHEDULE_SNAP_MINUTES) * SCHEDULE_SNAP_MINUTES + baseStart * 60;
  if (snapped < 0 || snapped + duration > 24 * 60) return null;
  return { ...item, day, start: minutesClock(snapped), end: minutesClock(snapped + duration) };
}

export function dateRangeLabel(start: string, end: string) {
  const [startYear, startMonth, startDay] = start.split('-').map(Number);
  const [endYear, endMonth, endDay] = end.split('-').map(Number);
  if (startYear === endYear && startMonth === endMonth) return `${startYear}年${startMonth}月${startDay}日—${endDay}日`;
  if (startYear === endYear) return `${startYear}年${startMonth}月${startDay}日—${endMonth}月${endDay}日`;
  return `${startYear}年${startMonth}月${startDay}日—${endYear}年${endMonth}月${endDay}日`;
}

export function weekTimeRange(schedules: Schedule[]) {
  const earliest = schedules.length ? Math.min(...schedules.map((item) => clockMinutes(item.start))) : 8 * 60;
  const latest = schedules.length ? Math.max(...schedules.map((item) => clockMinutes(item.end))) : 21 * 60;
  const firstHour = Math.max(0, Math.min(8, Math.floor(earliest / 60)));
  const lastHour = Math.min(24, Math.max(21, Math.ceil(latest / 60)));
  return { firstHour, lastHour, height: (lastHour - firstHour) * SCHEDULE_HOUR_HEIGHT };
}

export function scheduleGeometry(start: string, end: string, baseStart = 8) {
  const fromStart = clockMinutes(start) - baseStart * 60;
  const duration = clockMinutes(end) - clockMinutes(start);
  return { top: Math.max(0, fromStart) * SCHEDULE_HOUR_HEIGHT / 60, height: Math.max(2, duration * SCHEDULE_HOUR_HEIGHT / 60 - 3), compact: duration <= 60 };
}

function statusLabel(status: Schedule['status']) {
  return status === '已排期' ? '待上课' : status;
}

function statusClass(status: Schedule['status']) {
  return status === '已排期' ? 'scheduled' : status === '已完成' ? 'completed' : 'cancelled';
}

function WeekItem({ item, actions, baseStart, onDragStart, onDragEnd, onItemClick }: {
  item: Schedule;
  actions: PreviewActions;
  baseStart: number;
  onDragStart: (event: DragEvent<HTMLButtonElement>, item: Schedule) => void;
  onDragEnd: () => void;
  onItemClick: (item: Schedule) => void;
}) {
  const geometry = scheduleGeometry(item.start, item.end, baseStart);
  const object = scheduleObjectLabel(actions.data, item);
  const location = item.location || '待补充地点';
  const draggable = item.status !== '已取消';
  return <Button type="button" variant="outline" className={`week-item ${geometry.compact ? 'compact' : ''} status-${statusClass(item.status)}`} style={{ top: geometry.top, height: geometry.height }} onClick={() => onItemClick(item)} draggable={draggable} onDragStart={(event) => onDragStart(event, item)} onDragEnd={onDragEnd} aria-describedby={draggable ? 'schedule-drag-help' : undefined} aria-label={`查看 ${item.start} 至 ${item.end} ${object} ${location} ${statusLabel(item.status)} 排期详情${draggable ? '；可拖动调整，或打开详情修改时间' : '；已取消课程不可拖动'}`}><span className="week-item-heading"><b>{item.start}–{item.end}</b><Badge variant="secondary" className="schedule-status">{statusLabel(item.status)}</Badge></span>{!geometry.compact && <><span className="week-object">{object}</span><span>{location}</span></>}</Button>;
}

function WeekCalendar({ actions, days, schedules, allSchedules }: { actions: PreviewActions; days: string[]; schedules: Schedule[]; allSchedules: Schedule[] }) {
  const today = actions.data.businessDate || fallbackToday;
  const range = weekTimeRange(schedules);
  const [dragged, setDragged] = useState<Schedule | null>(null);
  const [dropTarget, setDropTarget] = useState<{ day: string; valid: boolean; proposal: Schedule | null } | null>(null);
  const grabOffset = useRef(0);
  const suppressClickAfterDrop = useRef(false);
  const proposalAt = (item: Schedule, day: string, event: DragEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return scheduleDropProposal(item, day, event.clientY, rect.top, range.firstHour, grabOffset.current);
  };
  const isValid = (proposal: Schedule | null) => Boolean(proposal && !scheduleConflict(allSchedules, proposal));
  const startDrag = (event: DragEvent<HTMLButtonElement>, item: Schedule) => {
    if (item.status === '已取消') return;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', item.id);
    const rect = event.currentTarget.getBoundingClientRect();
    grabOffset.current = rect.height > 0 && Number.isFinite(event.clientY) ? Math.max(0, Math.min(rect.height, event.clientY - rect.top)) : 0;
    setDragged(item);
  };
  const endDrag = () => { setDragged(null); setDropTarget(null); };
  const dragOver = (day: string, event: DragEvent<HTMLDivElement>) => {
    if (!dragged) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const proposal = proposalAt(dragged, day, event);
    setDropTarget({ day, valid: isValid(proposal), proposal });
  };
  const drop = (day: string, event: DragEvent<HTMLDivElement>) => {
    if (!dragged) return;
    event.preventDefault();
    const proposal = proposalAt(dragged, day, event);
    suppressClickAfterDrop.current = true;
    requestAnimationFrame(() => { suppressClickAfterDrop.current = false; });
    endDrag();
    if (!proposal) return actions.toast('课程不能跨午夜；请在当天 00:00–24:00 内调整。', 'warn');
    if (proposal.day === dragged.day && proposal.start === dragged.start && proposal.end === dragged.end) return actions.toast('位置未改变，未保存任何修改。');
    if (scheduleConflict(allSchedules, proposal)) return actions.toast('目标时段与现有排期冲突，原安排未改变。', 'warn');
    openScheduleRescheduleProposal(actions, dragged, proposal);
  };
  const itemClick = (item: Schedule) => {
    if (suppressClickAfterDrop.current) { suppressClickAfterDrop.current = false; return; }
    openScheduleDetails(actions, item);
  };
  const newSlot = (day: string, minute: number) => {
    if (suppressClickAfterDrop.current || dragged) return;
    actions.open('新增排期', <NewScheduleForm actions={actions} initialDay={day} initialStart={minutesClock(minute)} initialEnd={minutesClock(Math.min(minute + 120, 23 * 60 + 59))} />);
  };
  return <><p id="schedule-drag-help" className="schedule-drag-help">拖动课程时按半小时对齐，预览会显示调整后的起止时间，原时长保持不变。点击半小时格可新增排期；也可在详情中精确调整时间。</p><div className="week-scroll"><div className="week-frame" style={{ '--schedule-hour-height': `${SCHEDULE_HOUR_HEIGHT}px` } as CSSProperties}><div className="week-head"><div className="week-corner">时间</div>{days.map((day) => <div className={day === today ? 'week-day is-today' : 'week-day'} key={day}>{weekday(day)}<strong>{Number(day.slice(8))}</strong>{day === today && <small>今天</small>}</div>)}</div><div className="week-body"><div className="week-times" style={{ height: range.height }}>{Array.from({ length: range.lastHour - range.firstHour + 1 }, (_, index) => <span key={index} style={{ top: `${index * SCHEDULE_HOUR_HEIGHT}px` }}>{String(range.firstHour + index).padStart(2, '0')}:00</span>)}</div>{days.map((day) => <div className={`${day === today ? 'week-column is-today' : 'week-column'}${dropTarget?.day === day ? dropTarget.valid ? ' is-drop-target' : ' is-drop-forbidden' : ''}`} style={{ height: range.height }} key={day} onDragOver={(event) => dragOver(day, event)} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget((current) => current?.day === day ? null : current); }} onDrop={(event) => drop(day, event)}>{Array.from({ length: (range.lastHour - range.firstHour) * 2 }, (_, index) => { const minute = range.firstHour * 60 + index * SCHEDULE_SNAP_MINUTES; return <button key={minute} type="button" className="week-new-slot" style={{ top: index * SCHEDULE_HOUR_HEIGHT / 2, height: SCHEDULE_HOUR_HEIGHT / 2 }} aria-label={`在 ${day} ${minutesClock(minute)} 至 ${minutesClock(minute + SCHEDULE_SNAP_MINUTES)} 新增排期`} onClick={() => newSlot(day, minute)} />; })}{dropTarget?.day === day && dropTarget.proposal && <div className={`week-drop-preview${dropTarget.valid ? '' : ' is-conflicting'}`} style={{ top: scheduleGeometry(dropTarget.proposal.start, dropTarget.proposal.end, range.firstHour).top, height: Math.max(30, scheduleGeometry(dropTarget.proposal.start, dropTarget.proposal.end, range.firstHour).height) }} role="status" aria-label="拖动时间预览"><strong>{dropTarget.proposal.start}–{dropTarget.proposal.end}</strong><span>{dropTarget.valid ? '松开后核对调整' : '时段冲突，无法移动'}</span></div>}{schedules.filter((item) => item.day === day).map((item) => <WeekItem key={item.id} item={item} actions={actions} baseStart={range.firstHour} onDragStart={startDrag} onDragEnd={endDrag} onItemClick={itemClick} />)}</div>)}</div></div></div></>;
}

function ShortScheduleList({ actions, schedules }: { actions: PreviewActions; schedules: Schedule[] }) {
  const short = schedules.filter((item) => scheduleGeometry(item.start, item.end).compact);
  if (!short.length) return null;
  return <section className="short-schedule-list"><h2>短时课程</h2>{short.map((item) => <Button variant="outline" key={item.id} className={`short-schedule-card status-${statusClass(item.status)}`} onClick={() => openScheduleDetails(actions, item)} aria-label={`查看 ${item.start} 至 ${item.end} ${scheduleObjectLabel(actions.data, item)} ${item.location || '待补充地点'} ${statusLabel(item.status)} 排期详情`}><dl><div><dt>时间</dt><dd>{formatDate(item.day)} {item.start}–{item.end}</dd></div><div><dt>地点</dt><dd>{item.location || '待补充'}</dd></div><div><dt>对象</dt><dd>{scheduleObjectLabel(actions.data, item)}</dd></div></dl><Badge variant="secondary" className="schedule-status">{statusLabel(item.status)}</Badge></Button>)}</section>;
}

function ScheduleList({ actions, schedules }: { actions: PreviewActions; schedules: Schedule[] }) {
  if (!schedules.length) return <p className="empty schedule-empty">这个范围没有符合筛选条件的课程。</p>;
  return <div className="schedule-list">{schedules.map((item) => <Button variant="outline" className={`schedule-list-card status-${statusClass(item.status)}`} key={item.id} onClick={() => openScheduleDetails(actions, item)} aria-label={`查看 ${formatDate(item.day)} ${item.start} 至 ${item.end} ${scheduleObjectLabel(actions.data, item)} ${item.location || '待补充地点'} ${statusLabel(item.status)} 排期详情`}><dl><div><dt>时间</dt><dd>{formatDate(item.day)}<br /><time>{item.start}–{item.end}</time></dd></div><div><dt>地点</dt><dd>{item.location || '待补充'}</dd></div><div><dt>对象</dt><dd>{scheduleObjectLabel(actions.data, item)}</dd></div></dl><Badge variant="secondary" className="schedule-status">{statusLabel(item.status)}</Badge><span className="schedule-list-action" aria-hidden="true">查看详情 ›</span></Button>)}</div>;
}

function initialView(): ScheduleView {
  return typeof window !== 'undefined' && window.matchMedia?.('(max-width: 720px)').matches ? 'list' : 'week';
}

export function SchedulesPage({ actions }: { actions: PreviewActions }) {
  const today = actions.data.businessDate || fallbackToday;
  const [weekOffset, setWeekOffset] = usePreviewState(actions, 'schedule.weekOffset', 0);
  const [view, setView] = usePreviewState<ScheduleView>(actions, 'schedule.view', initialView());
  const [status, setStatus] = usePreviewState<StatusFilter>(actions, 'schedule.status', '全部');
  const start = mondayFor(today, weekOffset);
  const days = useMemo(() => Array.from({ length: 7 }, (_, index) => dateAdd(start, index)), [start]);
  const schedules = schedulesInRange(actions.data, days[0], days[6]);
  const visibleSchedules = status === '全部' ? schedules : schedules.filter((item) => item.status === status);
  const statusOptions: StatusFilter[] = ['全部', '已排期', '已完成', '已取消'];
  return <section className="page preview-page schedules-page">
    <header className="page-header"><div><h1>日程安排</h1></div><Button onClick={() => actions.open('新增排期', <NewScheduleForm actions={actions} initialDay={days.includes(today) ? today : days[0]} />)}>+ 新增排期</Button></header>
    <div className="calendar-toolbar">
      <div className="calendar-period"><strong>{dateRangeLabel(days[0], days[6])}</strong><div className="schedule-toolbar"><Button variant="ghost" size="sm" onClick={() => setWeekOffset(weekOffset - 1)}>‹ 上一周</Button><Button variant="ghost" size="sm" onClick={() => setWeekOffset(0)}>本周</Button><Button variant="ghost" size="sm" onClick={() => setWeekOffset(weekOffset + 1)}>下一周 ›</Button></div></div>
      <div className="calendar-view-options"><div className="status-filter" aria-label="排期状态">{statusOptions.map((option) => <Button variant="ghost" size="sm" key={option} className={status === option ? 'active' : ''} aria-pressed={status === option} onClick={() => setStatus(option)}>{option === '已排期' ? '待上课' : option}</Button>)}</div><div className="view-toggle" aria-label="排期视图"><Button variant="ghost" size="sm" className={view === 'week' ? 'active' : ''} aria-pressed={view === 'week'} onClick={() => setView('week')}>周历</Button><Button variant="ghost" size="sm" className={view === 'list' ? 'active' : ''} aria-pressed={view === 'list'} onClick={() => setView('list')}>列表</Button></div></div>
    </div>
    {view === 'week' ? <><ShortScheduleList actions={actions} schedules={visibleSchedules} /><WeekCalendar actions={actions} days={days} schedules={visibleSchedules} allSchedules={schedules} /></> : <ScheduleList actions={actions} schedules={visibleSchedules} />}
  </section>;
}
