import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';

// Adapted structure from the local education knowledgebase S11 p3–4:
// observed performance → specific difficulty → next lesson → one action at home.
const tags = [
  { id: 'participation', label: '参与积极', observation: '课堂讨论中愿意表达自己的思路', focus: '继续练习把解题理由讲完整', next: '安排讲解练习，让孩子把关键步骤说清楚', home: '请孩子用自己的话讲一道今天练习过的题，听完后肯定清楚的步骤' },
  { id: 'progress', label: '方法有进步', observation: '练习中开始主动使用学过的方法', focus: '继续巩固方法在不同题目中的运用', next: '用同类题和少量变化题检查方法是否掌握', home: '请孩子挑一道订正题，说一说这次用了什么方法' },
  { id: 'reading', label: '审题待加强', observation: '读题时还需要提醒抓住条件和问题', focus: '先把题目要求看清楚，再开始作答', next: '带孩子练习圈出条件、说明问题和核对答案', home: '做作业前请孩子先复述题目要求，避免直接催促速度' },
  { id: 'steps', label: '步骤待规范', observation: '解题过程还需要补充关键步骤', focus: '把思路写清楚，方便检查错误发生在哪里', next: '用示范题带孩子整理完整的解题过程', home: '选一道题检查步骤是否完整，让孩子自己补充遗漏' },
  { id: 'review', label: '复习待跟进', observation: '已学内容还需要通过复习继续巩固', focus: '先复查容易重复出现的问题', next: '从订正和回顾入手，再安排针对性练习', home: '留出一小段时间回看订正，问孩子下次怎样避免同类错误' },
] as const;

export function buildTagFeedback(name: string, selected: string[]) {
  const chosen = tags.filter(tag => selected.includes(tag.id));
  if (!chosen.length) return '';
  return `家长您好，和您同步一下${name}的课堂情况。\n\n具体表现：${chosen.map(tag => tag.observation).join('；')}。\n学习重点：${chosen.map(tag => tag.focus).join('；')}。\n下节安排：${chosen.map(tag => tag.next).join('；')}。\n家里配合：${chosen[0].home}。`;
}

export function FeedbackTags({ name, content, onDraft, onObservation, disabled }: { name: string; content: string; onDraft?: (content: string) => void; onObservation?: (observation: string) => void; disabled?: boolean }) {
  const [selected, setSelected] = useState<string[]>([]);
  const lastApplied = useRef('');
  const generated = buildTagFeedback(name, selected);
  const change = (id: string, checked: boolean) => {
    const next = checked ? [...selected, id] : selected.filter(value => value !== id);
    setSelected(next);
    if (onObservation) { onObservation(tags.filter(tag => next.includes(tag.id)).map(tag => tag.label).join('、')); return; }
    const nextContent = buildTagFeedback(name, next);
    if (!content.trim() || content === lastApplied.current) {
      onDraft?.(nextContent); lastApplied.current = nextContent;
    }
  };
  const needsApply = Boolean(generated && content !== generated);
  return <fieldset className="feedback-tags" disabled={disabled}>
    <legend>{onObservation ? '选择本次观察，供 AI 写作参考' : '选择本次表现，生成家长反馈'}</legend>
    <p className="form-hint">{onObservation ? '标签仅提示写作重点，AI 仍依据真实教学记录成稿；不会用固定文案覆盖正文。' : '只选择你实际观察到的表现。初稿可编辑、复制，发送前请核对具体内容和下节安排。'}</p>
    <div className="feedback-tag-options">{tags.map(tag => <label key={tag.id}><input type="checkbox" checked={selected.includes(tag.id)} onChange={event => change(tag.id, event.target.checked)} />{tag.label}</label>)}</div>
    {!onObservation && needsApply && <><p className="form-hint">已保留你编辑过的正文，下面是新标签生成的建议初稿。</p><details><summary>查看标签初稿</summary><p className="feedback-body">{generated}</p></details><Button type="button" variant="outline" size="sm" onClick={() => { onDraft?.(generated); lastApplied.current = generated; }}>用标签初稿替换正文</Button></>}
  </fieldset>;
}
