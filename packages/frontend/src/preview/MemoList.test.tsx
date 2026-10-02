import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MemoList } from './MemoList';
import { isTeacherMemo } from '../shared/memo-display';
describe('teacher memo history', () => {
  it('keeps checked entries in expandable history and restores using the same identity', () => {
    const toggle = vi.fn();
    render(<MemoList memos={[{ id: 'active', text: '准备作业', done: false }, { id: 'past', text: '已沟通', done: true }]} onToggle={toggle} />);
    const history = screen.getByText('已完成备忘 · 1').closest('details')!;
    expect(history.open).toBe(false);
    fireEvent.click(screen.getByText('已完成备忘 · 1'));
    fireEvent.click(within(history).getByRole('checkbox'));
    expect(toggle).toHaveBeenCalledWith('past');
  });
  it('collapses long text and only hides explicit internal output', () => {
    const long = '课后需要核对作业。'.repeat(30);
    render(<MemoList memos={[{ id: 'long', text: long, done: false }, { id: 'log', text: '[工具返回] {"ok":true}', done: false }]} onToggle={vi.fn()} />);
    expect(screen.queryByText(long)).toBeNull();
    expect(screen.queryByText('[工具返回] {"ok":true}')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '展开全文' }));
    expect(screen.getByText(long)).toBeInTheDocument();
    expect(isTeacherMemo({ content: '下次带绘图工具' })).toBe(true);
    expect(isTeacherMemo({ content: '任意内部内容', tags: { visibility: 'internal' } })).toBe(false);
    expect(isTeacherMemo({ content: '{"role":"tool","content":"internal"}' })).toBe(false);
    expect(isTeacherMemo({ content: '{"下次安排":"复习"}' })).toBe(true);
  });
});
