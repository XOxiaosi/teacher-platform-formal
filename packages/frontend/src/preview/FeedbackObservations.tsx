import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

const dimensions = [
  { label: '课堂表现', choices: ['参与积极', '听课专注', '需要提醒保持专注'] },
  { label: '知识掌握', choices: ['掌握不错', '方法有进步', '还需巩固'] },
  { label: '需要跟进', choices: ['审题待加强', '步骤待规范'] },
  { label: '课堂小测', choices: ['小测不错', '小测有错漏', '未安排小测'] },
  { label: '上次作业', choices: ['完成认真，准确率不错', '按时完成', '还有题目需要订正', '未检查上次作业'] },
  { label: '本次作业', choices: ['已交代给孩子', '本次未布置作业'] },
] as const;

export interface FeedbackObservation {
  selected: Record<string, string>;
  note: string;
}

export function summarizeFeedbackObservation({ selected, note }: FeedbackObservation) {
  return [...dimensions.flatMap(({ label }) => selected[label] ? [`${label}：${selected[label]}`] : []),
    ...(note.trim() ? [`教师补充：${note.trim()}`] : [])].join('\n');
}

export function FeedbackObservations({ value, onChange, disabled }: {
  value: FeedbackObservation;
  onChange: (value: FeedbackObservation) => void;
  disabled?: boolean;
}) {
  return <fieldset className="feedback-observations" disabled={disabled}>
    <legend>本次课程观察</legend>
    <div className="button-row">
      <Button type="button" variant="outline" size="sm" onClick={() => onChange({ ...value,
        selected: { '课堂表现': '参与积极', '知识掌握': '掌握不错', ...value.selected } })}>一键填入常用状态</Button>
    </div>
    <p className="form-hint">按实际情况勾选，空着的维度可以不写。</p>
    {dimensions.map(({ label, choices }) => <div className="feedback-observation-row" key={label} role="group" aria-label={label}>
      <span>{label}</span><div className="feedback-observation-options">{choices.map(choice => <label className="feedback-observation-chip" key={choice}>
        <input type="checkbox" checked={value.selected[label] === choice} onChange={event => {
          const selected = { ...value.selected };
          if (event.target.checked) selected[label] = choice;
          else delete selected[label];
          onChange({ ...value, selected });
        }} /><span>{choice}</span>
      </label>)}</div>
    </div>)}
    <label>教师补充<Textarea value={value.note} maxLength={800} placeholder="可补充这节课讲了什么、学生的具体表现，或作业内容。"
      onChange={event => onChange({ ...value, note: event.target.value })} /></label>
  </fieldset>;
}
