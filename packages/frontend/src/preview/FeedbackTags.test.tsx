import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FeedbackTags } from './FeedbackTags';
function Editor({ initial = '' }: { initial?: string }) {
  const [content, setContent] = useState(initial);
  return <><FeedbackTags name="王浩然" content={content} onDraft={setContent} /><textarea aria-label="正文" value={content} onChange={event => setContent(event.target.value)} /></>;
}
describe('tag-guided parent feedback', () => {
  it('fills an editable draft from selected observations and removes deselected observations', () => {
    render(<Editor />);
    fireEvent.click(screen.getByLabelText('参与积极'));
    expect((screen.getByLabelText('正文') as HTMLTextAreaElement).value).toContain('王浩然');
    expect((screen.getByLabelText('正文') as HTMLTextAreaElement).value).toContain('具体表现：课堂讨论');
    fireEvent.click(screen.getByLabelText('审题待加强'));
    expect((screen.getByLabelText('正文') as HTMLTextAreaElement).value).toContain('抓住条件和问题');
    fireEvent.click(screen.getByLabelText('参与积极'));
    expect((screen.getByLabelText('正文') as HTMLTextAreaElement).value).not.toContain('课堂讨论');
    fireEvent.click(screen.getByLabelText('审题待加强'));
    expect(screen.getByLabelText('正文')).toHaveValue('');
  });
  it('keeps teacher edits until an explicit replacement and does not invent a score', () => {
    render(<Editor initial="教师填写的实际观察" />);
    fireEvent.click(screen.getByLabelText('方法有进步'));
    expect(screen.getByLabelText('正文')).toHaveValue('教师填写的实际观察');
    fireEvent.click(screen.getByRole('button', { name: '用标签初稿替换正文' }));
    expect((screen.getByLabelText('正文') as HTMLTextAreaElement).value).toContain('家里配合：');
    expect((screen.getByLabelText('正文') as HTMLTextAreaElement).value).not.toContain('分数');
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '手动调整后的反馈' } });
    fireEvent.click(screen.getByLabelText('步骤待规范'));
    expect(screen.getByLabelText('正文')).toHaveValue('手动调整后的反馈');
  });
});
