import type { RecurrenceRule } from './data';
import { today as fallbackToday } from './data';
import type { PreviewActions } from './PreviewApp';
import { groupObjectLabel, recurrenceConflict } from './recurrence';
import { RuleEditor } from './ScheduleForm';
import { commitAction } from './action-result';
import { formatDate } from '../shared/date-format';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import './schedule.css';

function ruleObject(actions: PreviewActions, rule: RecurrenceRule) {
  if (rule.format === '小班') return groupObjectLabel(actions.data, rule.participants);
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

export function StudentRecurrenceRules({ actions, studentId }: { actions: PreviewActions; studentId: string }) {
  const today = actions.data.businessDate || fallbackToday;
  const rules = actions.data.recurrenceRules.filter((rule) => rule.participants.includes(studentId));
  if (!rules.length) return <section className="recurrence-rules"><h2>重复规则</h2><p className="empty">暂无关联的重复排期规则。</p></section>;
  const openDetails = (rule: RecurrenceRule) => actions.open('重复规则详情', <RuleDetails actions={actions} rule={rule} />);
  const toggle = (rule: RecurrenceRule) => {
    if (!rule.enabled && recurrenceConflict(actions.data, { ...rule, enabled: true }, rule.id)) {
      actions.toast('启用会与未来排期冲突，规则仍保持暂停。', 'warn');
      return;
    }
    commitAction(actions, () => actions.setRuleEnabled(rule.id, !rule.enabled), () => actions.toast(rule.enabled ? '已暂停自动排期；单次调整及历史记录保留。' : '已启用自动排期'));
  };
  return <section className="recurrence-rules"><h2>重复规则</h2>{rules.map((rule) => {
    const ended = Boolean(rule.endDate && rule.endDate < today);
    return <Card className="white-card" key={rule.id}><Button variant="ghost" className="rule-summary" onClick={() => openDetails(rule)}><b>{ended ? '已结束' : rule.enabled ? '已启用' : '已暂停'} · 每周 {ruleDays(rule)}</b><span>{rule.start}–{rule.end} · {ruleObject(actions, rule)} · {rule.location || '待补充'}</span><small>{formatDate(rule.startDate)} 起{rule.endDate ? `，至 ${formatDate(rule.endDate)}` : '，无结束日期'}</small></Button><div className="rule-actions"><Button variant="outline" size="sm" onClick={() => openDetails(rule)}>详情</Button><Button variant="outline" size="sm" disabled={ended} onClick={() => toggle(rule)}>{ended ? '规则已结束' : rule.enabled ? '暂停规则' : '启用规则'}</Button></div></Card>;
  })}</section>;
}
