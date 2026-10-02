import type { Memo } from './data';
import { isTeacherMemo, MemoText } from '../shared/memo-display';

export function MemoList({ memos, onToggle }: { memos: Memo[]; onToggle: (id: string) => void }) {
  const visible = memos.filter(isTeacherMemo);
  const row = (item: Memo) => <article key={item.id} className={item.done ? 'memo done' : 'memo'}>
    <input type="checkbox" aria-label={`${item.done ? '恢复待办' : '完成备忘'}：${Array.from(item.text).slice(0, 24).join('')}`} checked={item.done} onChange={() => onToggle(item.id)} />
    <MemoText text={item.text} />
  </article>;
  const history = visible.filter(item => item.done);
  return <>{visible.filter(item => !item.done).map(row)}
    {!visible.some(item => !item.done) && <p className="muted">暂无未完成备忘。</p>}
    <details className="memo-history"><summary>已完成备忘 · {history.length}</summary>
      <p className="form-hint">勾选后收进这里，可回看内容或取消勾选恢复待办。</p>{history.map(row)}
    </details>
  </>;
}
