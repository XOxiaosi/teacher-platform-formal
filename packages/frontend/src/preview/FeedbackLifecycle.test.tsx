import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FeedbackPage } from './FeedbackSettings';
import { createDemoData, type Feedback } from './data';
import type { PreviewActions } from './PreviewApp';

beforeEach(() => { location.hash = '#/feedback'; });
const feedback: Feedback = { id: 'feedback-1', studentId: 's1', title: '正式反馈', content: '已核对的课堂事实', status: '草稿', updatedAt: '2026-10-01', version: '2026-10-01T12:00:00Z' };
function Harness({ item = feedback, extra = {} }: { item?: Feedback; extra?: Partial<PreviewActions> }) {
  const [dialog, setDialog] = useState<ReactNode>(null);
  const actions: PreviewActions = { data: { ...createDemoData(), feedbacks: [item] }, setData: vi.fn(), toast: vi.fn(),
    open: (_title, body) => setDialog(body), close: () => setDialog(null), complete: vi.fn(), saveSchedule: vi.fn(), cancelSchedule: vi.fn(), saveRule: vi.fn(), replaceRuleFrom: vi.fn(), setRuleEnabled: vi.fn(), addPayment: vi.fn(), ...extra };
  return <><FeedbackPage actions={actions} />{dialog && <div role="dialog">{dialog}</div>}</>;
}
describe('formal feedback lifecycle controls', () => {
  it('requires an explicit review confirmation against the displayed version', async () => {
    const change = vi.fn().mockResolvedValue(undefined); render(<Harness extra={{ changeFeedbackStatus: change }} />);
    fireEvent.click(screen.getByRole('button', { name: '标记已核对' }));
    expect(change).not.toHaveBeenCalled();
    expect(within(screen.getByRole('dialog')).getByText(feedback.content)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认保存' }));
    await waitFor(() => expect(change).toHaveBeenCalledWith(feedback, 'reviewed', undefined));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('records a teacher supplied Beijing sent time and keeps the dialog on a conflict', async () => {
    const change = vi.fn().mockRejectedValue(new Error('反馈版本已变化，请刷新'));
    render(<Harness item={{ ...feedback, status: '已核对' }} extra={{ changeFeedbackStatus: change }} />);
    fireEvent.click(screen.getByRole('button', { name: '记录已发送' }));
    fireEvent.change(screen.getByLabelText('实际发送时间（北京时间）'), { target: { value: '2026-10-01T18:20' } });
    fireEvent.click(screen.getByRole('button', { name: '确认保存' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('反馈版本已变化');
    expect(change).toHaveBeenCalledWith(expect.objectContaining({ version: feedback.version }), 'sent', '2026-10-01T10:20:00.000Z');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
  it('keeps archived feedback readable and filterable, without content or state mutation controls', () => {
    render(<Harness item={{ ...feedback, status: '已归档' }} extra={{ changeFeedbackStatus: vi.fn() }} />);
    fireEvent.change(screen.getByLabelText('反馈状态'), { target: { value: '已归档' } });
    expect(screen.getByText(feedback.content)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '编辑草稿' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^归档$/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '导出正文' })).toBeInTheDocument();
  });
  it('reads sent snapshot history and exposes paging instead of silently truncating old versions', async () => {
    const history = vi.fn().mockResolvedValue({ current: { ...feedback, status: 'sent', sentAt: '2026-10-01T10:20:00Z' }, total: 21,
      items: [{ id: 'version-1', timestamp: '2026-10-01T10:21:00Z', before: { title: '旧标题', content: '上一版正文', status: 'reviewed', sentAt: null }, after: { title: feedback.title, content: feedback.content, status: 'sent', sentAt: '2026-10-01T10:20:00Z' } }] });
    render(<Harness extra={{ viewFeedbackHistory: history }} />);
    fireEvent.click(screen.getByRole('button', { name: '版本与发送记录' }));
    expect(await screen.findByText('上一版正文')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await waitFor(() => expect(history).toHaveBeenLastCalledWith(feedback.id, 2));
  });
});
