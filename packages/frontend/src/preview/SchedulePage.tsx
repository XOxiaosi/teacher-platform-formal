import { useMemo, useRef, useState, type DragEvent } from 'react';
import type { RecurrenceRule, Schedule } from './data';
import { today as fallbackToday } from './data';
import type { PreviewActions } from './PreviewApp';
import { dateAdd, recurrenceConflict, scheduleConflict, scheduleObjectLabel, schedulesInRange } from './recurrence';
import { openScheduleDetails, openScheduleRescheduleProposal } from './ScheduleDetails';
import { NewScheduleForm, RuleEditor } from './ScheduleForm';
import { usePreviewState } from './ui-state';
import './schedule.css';
import './redesign-business.css';
import { commitAction } from './action-result';
import { formatDate } from '../shared/date-format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';

type StatusFilter = '全部' | Schedule['status'];
type ScheduleView = 'week' | 'list';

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

export function newScheduleSlot(pointerY: number, columnTop: number, baseStart: number) {
  const start = Math.max(0, Math.min(23 * 60 + 45, Math.round((pointerY - columnTop) * 60 / 68 / 15) * 15 + baseStart * 60));
  return { start: minutesClock(start), end: minutesClock(Math.min(start + 120, 23 * 60 + 59)) };
}

/** Snap a calendar-column pointer to the product's 15-minute scheduling grid. */
export function scheduleDropProposal(item: Schedule, day: string, pointerY: number, columnTop: number, baseStart: number): Schedule | null {
  const duration = clockMinutes(item.end) - clockMinutes(item.start);
  if (!Number.isFinite(pointerY) || !Number.isFinite(columnTop) || !Number.isFinite(duration)) return null;
  const snapped = Math.round(((pointerY - columnTop) * 60 / 68) / 15) * 15 + baseStart * 60;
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
  return { firstHour, lastHour, height: (lastHour - firstHour) * 68 };
}

export function scheduleGeometry(start: string, end: string, baseStart = 8) {
  const fromStart = clockMinutes(start) - baseStart * 60;
  const duration = clockMinutes(end) - clockMinutes(start);
  return { top: Math.max(0, fromStart) * 68 / 60, height: Math.max(2, duration * 68 / 60 - 3), compact: duration <= 30 };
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
  return <Button type="button" variant="outline" className={`week-item ${geometry.compact ? 'compact' : ''} status-${statusClass(item.status)}`} style={{ top: geometry.top, height: geometry.height }} onClick={() => onItemClick(item)} draggable={draggable} onDragStart={(event) => onDragStart(event, item)} onDragEnd={onDragEnd} aria-describedby={draggable ? 'schedule-drag-help' : undefined} aria-label={`查看 ${item.start} 至 ${item.end} ${object} ${location} ${statusLabel(item.status)} 排期详情${draggable ? '；可拖动调整，或打开详情修改时间' : '；已取消课程不可拖动'}`}><b>{item.start}–{item.end}</b>{!geometry.compact && <><span className="week-object">{object}</span><span>{location}</span></>}<Badge variant="secondary" className="schedule-status">{statusLabel(item.status)}</Badge></Button>;
}

function WeekCalendar({ actions, days, schedules, allSchedules }: { actions: PreviewActions; days: string[]; schedules: Schedule[]; allSchedules: Schedule[] }) {
  const today = actions.data.businessDate || fallbackToday;
  const range = weekTimeRange(schedules);
  const [dragged, setDragged] = useState<Schedule | null>(null);
  const [dropTarget, setDropTarget] = useState<{ day: string; valid: boolean } | null>(null);
  const suppressClickAfterDrop = useRef(false);
  const proposalAt = (item: Schedule, day: string, event: DragEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return scheduleDropProposal(item, day, event.clientY, rect.top, range.firstHour);
  };
  const isValid = (proposal: Schedule | null) => Boolean(proposal && !scheduleConflict(allSchedules, proposal));
  const startDrag = (event: DragEvent<HTMLButtonElement>, item: Schedule) => {
    if (item.status === '已取消') return;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', item.id);
    setDragged(item);
  };
  const endDrag = () => { setDragged(null); setDropTarget(null); };
  const dragOver = (day: string, event: DragEvent<HTMLDivElement>) => {
    if (!dragged) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setDropTarget({ day, valid: isValid(proposalAt(dragged, day, event)) });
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
  const newSlot = (day: string, button: HTMLButtonElement, pointerY?: number) => {
    if (suppressClickAfterDrop.current || dragged) return;
    const top = button.getBoundingClientRect().top;
    const slot = newScheduleSlot(pointerY ?? top + 136, top, range.firstHour);
    actions.open('新增排期', <NewScheduleForm actions={actions} initialDay={day} initialStart={slot.start} initialEnd={slot.end} />);
  };
  return <><p id="schedule-drag-help" className="schedule-drag-help">点击空白时段可直接新增排期；也可将待上课或已完成课程拖到周历中的日期和时段；时间会按 15 分钟对齐，原时长保持不变。也可打开详情，用日期和时间输入框调整。</p><div className="week-scroll"><div className="week-frame"><div className="week-head"><div className="week-corner">时间</div>{days.map((day) => <div className={day === today ? 'week-day is-today' : 'week-day'} key={day}>{weekday(day)}<strong>{Number(day.slice(8))}</strong>{day === today && <small>今天</small>}</div>)}</div><div className="week-body"><div className="week-times" style={{ height: range.height }}>{Array.from({ length: range.lastHour - range.firstHour + 1 }, (_, index) => <span key={index} style={{ top: `${index * 68}px` }}>{String(range.firstHour + index).padStart(2, '0')}:00</span>)}</div>{days.map((day) => <div className={`${day === today ? 'week-column is-today' : 'week-column'}${dropTarget?.day === day ? dropTarget.valid ? ' is-drop-target' : ' is-drop-forbidden' : ''}`} style={{ height: range.height }} key={day} onDragOver={(event) => dragOver(day, event)} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget((current) => current?.day === day ? null : current); }} onDrop={(event) => drop(day, event)}><button type="button" className="week-new-slot" aria-label={`在 ${day} 新增排期`} onClick={(event) => newSlot(day, event.currentTarget, event.detail ? event.clientY : undefined)} />{schedules.filter((item) => item.day === day).map((item) => <WeekItem key={item.id} item={item} actions={actions} baseStart={range.firstHour} onDragStart={startDrag} onDragEnd={endDrag} onItemClick={itemClick} />)}</div>)}</div></div></div></>;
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

function ruleObject(actions: PreviewActions, rule: RecurrenceRule) {
  if (rule.format === '小班') return `小班 · ${rule.participants.length} 人`;
  return actions.data.students.find((student) => student.id === rule.participants[0])?.name || '待补充参与人';
}

function ruleDays(rule: RecurrenceRule) {
  return rule.weekdays.map((day) => ['一', '二', '三', '四', '五', '六', '日'][day - 1]).join('、');
}

function openRuleEditor(actions: PreviewActions, rule: RecurrenceRule) {
  actions.open('编辑重复规则', <RuleEditor actions={actions} rule={rule} />);
}

function RuleDetails({ actions, rule }: { actions: PreviewActions; rule: RecurrenceRule }) {
  const today = actions.data.businessDate || fallbackToday;
  const ended = Boolean(rule.endDate && rule.endDate < today);
  const setEnabled = () => {
    if (!rule.enabled && recurrenceConflict(actions.data, { ...rule, enabled: true }, rule.id)) {
      actions.toast('启用会与未来排期冲突，规则仍保持暂停。', 'warn');
      return;
    }
    commitAction(actions, () => actions.setRuleEnabled(rule.id, !rule.enabled), () => { actions.close(); actions.toast(rule.enabled ? '已暂停自动排期；单次调整及历史记录保留。' : '已启用自动排期'); });
  };
  const people = rule.participants.map((id) => actions.data.students.find((student) => student.id === id)?.name || '待补充').join('、');
  return <><dl className="schedule-detail"><div><dt>状态</dt><dd>{ended ? '已结束' : rule.enabled ? '已启用' : '已暂停'}</dd></div><div><dt>重复日期</dt><dd>每周 {ruleDays(rule)}</dd></div><div><dt>开始与结束</dt><dd>{formatDate(rule.startDate)} 起{rule.endDate ? `，至 ${formatDate(rule.endDate)}` : '，无结束日期'}</dd></div><div><dt>时间</dt><dd>{rule.start}–{rule.end}</dd></div><div><dt>地点</dt><dd>{rule.location || '待补充'}</dd></div><div><dt>{rule.format === '小班' ? '名单' : '参与人'}</dt><dd>{people}</dd></div><div><dt>形式</dt><dd>{rule.format}</dd></div><div><dt>备注</dt><dd>{rule.note || '暂无备注'}</dd></div></dl>{ended ? <p className="dialog-copy">该规则已结束，仅保留查看，不会修改历史排期。</p> : <div className="dialog-actions"><button className="button secondary" onClick={() => openRuleEditor(actions, rule)}>编辑规则</button><button className="button primary" onClick={setEnabled}>{rule.enabled ? '暂停自动排期' : '启用自动排期'}</button></div>}</>;
}

function RuleList({ actions }: { actions: PreviewActions }) {
  const today = actions.data.businessDate || fallbackToday;
  if (!actions.data.recurrenceRules.length) return null;
  const openDetails = (rule: RecurrenceRule) => actions.open('重复规则详情', <RuleDetails actions={actions} rule={rule} />);
  const toggle = (rule: RecurrenceRule) => {
    if (!rule.enabled && recurrenceConflict(actions.data, { ...rule, enabled: true }, rule.id)) {
      actions.toast('启用会与未来排期冲突，规则仍保持暂停。', 'warn');
      return;
    }
    commitAction(actions, () => actions.setRuleEnabled(rule.id, !rule.enabled), () => actions.toast(rule.enabled ? '已暂停自动排期；单次调整及历史记录保留。' : '已启用自动排期'));
  };
  return <section className="recurrence-rules"><h2>重复规则</h2>{actions.data.recurrenceRules.map((rule) => {
    const ended = Boolean(rule.endDate && rule.endDate < today);
    return <Card className="white-card" key={rule.id}><Button variant="ghost" className="rule-summary" onClick={() => openDetails(rule)}><b>{ended ? '已结束' : rule.enabled ? '已启用' : '已暂停'} · 每周 {ruleDays(rule)}</b><span>{rule.start}–{rule.end} · {ruleObject(actions, rule)} · {rule.location || '待补充'}</span><small>{formatDate(rule.startDate)} 起{rule.endDate ? `，至 ${formatDate(rule.endDate)}` : '，无结束日期'}</small></Button><div className="rule-actions"><Button variant="outline" size="sm" onClick={() => openDetails(rule)}>详情</Button><Button variant="outline" size="sm" disabled={ended} onClick={() => toggle(rule)}>{ended ? '规则已结束' : rule.enabled ? '暂停规则' : '启用规则'}</Button></div></Card>;
  })}</section>;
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
  return <section className="page preview-page"><header className="page-header"><div><h1>日程安排</h1><p>{dateRangeLabel(days[0], days[6])}</p></div><div className="schedule-head-actions"><div className="schedule-toolbar"><Button variant="outline" size="sm" onClick={() => setWeekOffset(weekOffset - 1)}>‹ 上一周</Button><Button variant="outline" size="sm" onClick={() => setWeekOffset(0)}>本周</Button><Button variant="outline" size="sm" onClick={() => setWeekOffset(weekOffset + 1)}>下一周 ›</Button></div><div className="view-toggle" aria-label="排期视图"><Button variant="ghost" size="sm" className={view === 'week' ? 'active' : ''} onClick={() => setView('week')}>周历</Button><Button variant="ghost" size="sm" className={view === 'list' ? 'active' : ''} onClick={() => setView('list')}>列表</Button></div><Button onClick={() => actions.open('新增排期', <NewScheduleForm actions={actions} initialDay={days.includes(today) ? today : days[0]} />)}>+ 新增排期</Button></div></header><div className="status-filter" aria-label="排期状态">{statusOptions.map((option) => <Button variant="ghost" size="sm" key={option} className={status === option ? 'active' : ''} onClick={() => setStatus(option)}>{option === '已排期' ? '待上课' : option}</Button>)}</div>{view === 'week' ? <><ShortScheduleList actions={actions} schedules={visibleSchedules} /><WeekCalendar actions={actions} days={days} schedules={visibleSchedules} allSchedules={schedules} /></> : <ScheduleList actions={actions} schedules={visibleSchedules} />}<RuleList actions={actions} /></section>;
}
