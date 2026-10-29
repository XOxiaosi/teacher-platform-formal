import { useRef, useState } from 'react';
import type { Schedule } from './data';
import type { PreviewActions } from './PreviewApp';
import { ruleFor } from './recurrence';

function DeleteButton({ actions, item, scope = 'this', label = '删除课程' }: { actions: PreviewActions; item: Schedule; scope?: 'this' | 'future'; label?: string }) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    if (pending.current) return;
    pending.current = true; setBusy(true);
    try {
      let summary: string;
      if (item.status === '已完成') {
        if (!actions.deleteCompletedSchedule) throw new Error('当前无法删除已完成课程，请刷新后重试。');
        summary = await actions.deleteCompletedSchedule(item);
      } else if (scope === 'future') {
        if (!item.recurrenceRuleId || !actions.endRuleBefore) throw new Error('重复规则未找到，请刷新后重试。');
        const rule = ruleFor(actions.data, item);
        const version = rule?.version ?? rule?.updatedAt;
        if (actions.connected && !version) throw new Error('重复规则版本缺失，请刷新课程后重试。');
        await actions.endRuleBefore(item.recurrenceRuleId, item.recurrenceDay || item.day, version);
        summary = '已删除本次及以后的待上课程；已完成课程和课时记录保留。';
      } else {
        await actions.cancelSchedule(item.id, item);
        summary = '已删除本次待上课程，未扣课时；可在已取消课程中恢复。';
      }
      actions.close(); actions.toast(summary);
    } catch (cause) {
      actions.toast(cause instanceof Error ? cause.message : '删除结果暂时无法确认，请重试。', 'warn');
    } finally { pending.current = false; setBusy(false); }
  };
  return <button className="button secondary" disabled={busy} onClick={() => void remove()}>{busy ? '正在删除…' : label}</button>;
}

export function DeleteCourseAction({ actions, item }: { actions: PreviewActions; item: Schedule }) {
  if (item.voided || item.status === '已取消' || (item.status === '已完成' && !actions.deleteCompletedSchedule)) return null;
  const repeated = item.status === '已排期' && !!ruleFor(actions.data, item);
  const chooseScope = () => actions.open('删除重复课程', <><p className="dialog-copy">选择删除范围后执行，待上课程不扣课；已完成课程和课时记录保留。</p><div className="dialog-actions scope-actions"><DeleteButton actions={actions} item={item} label="仅删除本次" /><DeleteButton actions={actions} item={item} scope="future" label="删除本次及以后" /></div></>);
  return <section aria-label="删除课程"><p className="dialog-copy">{item.status === '已完成' ? '删除会撤销本次出勤，退回本次实际扣除的课时，并保留原流水。仅影响本次课程。' : '删除待上课程不会扣课，可从已取消课程中恢复。'}</p><div className="dialog-actions">{repeated ? <button className="button secondary" onClick={chooseScope}>删除课程</button> : <DeleteButton actions={actions} item={item} />}</div></section>;
}
