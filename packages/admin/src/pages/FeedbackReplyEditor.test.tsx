import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FeedbackReplyDraftProvider, FeedbackReplyEditor } from './FeedbackReplyEditor';
import * as api from '../api/adminFeedback';
vi.mock('../api/adminFeedback');
const item: api.FeedbackBoardItem = { id: 'support-1', teacherId: 'teacher-1', verbatimQuote: '问题原话', contextSummary: '问题标题', sourceType: 'support_form', sourceDbName: null, sourceTurnId: null, parsedIntent: null, occurredAtTs: '2026-10-02T01:00:00Z', category: 'bug_report', priority: 'normal', status: 'new', linkedDesignDoc: null, linkedTaskId: null, linkedCommitSha: null, createdAtTs: '2026-10-02T01:00:00Z', updatedAtTs: '2026-10-02T01:00:00Z', replies: [] };
function Harness() {
  const [current, setCurrent] = useState(item); const [visible, setVisible] = useState(true);
  return <FeedbackReplyDraftProvider><button onClick={() => setVisible(old => !old)}>重载列表</button>{visible && <FeedbackReplyEditor item={current} onSaved={setCurrent} />}</FeedbackReplyDraftProvider>;
}
beforeEach(() => vi.resetAllMocks());
describe('FeedbackReplyEditor', () => {
  it('keeps draft and idempotency key through error, list remount and detail refresh, then reads saved reply', async () => {
    const updated = { ...item, updatedAtTs: '2026-10-02T02:00:00Z', replies: [{ id: 'reply-1', body: '我们正在核对。', createdAtTs: '2026-10-02T02:00:00Z' }] };
    vi.mocked(api.replyToFeedback).mockRejectedValueOnce(new Error('版本冲突')).mockResolvedValue(updated);
    vi.mocked(api.getFeedbackDetail).mockResolvedValue({ ...item, updatedAtTs: '2026-10-02T01:30:00Z' });
    render(<Harness />);
    fireEvent.change(screen.getByLabelText('回复内容'), { target: { value: '我们正在核对。' } });
    fireEvent.click(screen.getByRole('button', { name: '发送回复' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('输入已保留');
    const original = vi.mocked(api.replyToFeedback).mock.calls[0][0];
    fireEvent.click(screen.getByRole('button', { name: '重载列表' })); fireEvent.click(screen.getByRole('button', { name: '重载列表' }));
    expect(screen.getByLabelText('回复内容')).toHaveValue('我们正在核对。');
    fireEvent.click(screen.getByRole('button', { name: '重新加载此问题' }));
    await screen.findByText('已重新加载问题，未发送的回复仍保留。');
    expect(screen.queryByText(/回复已保存/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '发送回复' }));
    await waitFor(() => expect(screen.getByLabelText('回复内容')).toHaveValue(''));
    expect(vi.mocked(api.replyToFeedback).mock.calls[1][0]).toMatchObject({ requestKey: original.requestKey, expectedUpdatedAt: '2026-10-02T01:30:00Z', body: original.body });
    expect(screen.getByText('我们正在核对。')).toBeInTheDocument();
  });
});
