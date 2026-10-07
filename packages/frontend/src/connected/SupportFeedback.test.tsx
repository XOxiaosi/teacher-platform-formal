import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SupportFeedback } from './SupportFeedback';
import { SupportFeedbackEntry } from './SupportFeedbackEntry';
import * as api from '../api/support-feedback';
import type { PreviewActions } from '../preview/PreviewApp';
import { createDemoData } from '../preview/data';
vi.mock('../api/support-feedback');
const record: api.SupportFeedbackItem = { id: 'issue-0001', title: '保存后尚未显示', description: '所在页面：学生记录\n\n保存后尚未显示', attachmentExcerpt: null, category: 'bug_report', status: 'in_progress', createdAtTs: '2026-10-02T01:00:00Z', updatedAtTs: '2026-10-02T02:00:00Z', replies: [{ id: 'reply-1', body: '平台正在核对保存状态。', createdAtTs: '2026-10-02T02:00:00Z' }] };
function Harness() {
  const [data, setData] = useState(createDemoData); const [ui, setUi] = useState<Record<string, unknown>>({}); const [visible, setVisible] = useState(true);
  const actions: PreviewActions = { connected: true, data, setData, ui, setUi, open: vi.fn(), close: vi.fn(), toast: vi.fn(), complete: vi.fn(), saveSchedule: vi.fn(), cancelSchedule: vi.fn(), saveRule: vi.fn(), replaceRuleFrom: vi.fn(), setRuleEnabled: vi.fn(), addPayment: vi.fn() };
  return <><button onClick={() => setVisible(old => !old)}>切换页面</button>{visible && <SupportFeedback actions={actions} pageName="学生记录" />}</>;
}
beforeEach(() => { vi.resetAllMocks(); vi.mocked(api.listSupportFeedback).mockResolvedValue({ items: [], total: 0 }); vi.mocked(api.submitSupportFeedback).mockResolvedValue(record); });
function fill() {
  fireEvent.click(screen.getByText('记录一个使用问题'));
  fireEvent.change(screen.getByLabelText('反馈内容'), { target: { value: '保存后尚未显示' } });
}
describe('SupportFeedback', () => {
  it('submits only visible feedback text and reads the saved issue and reply', async () => {
    render(<Harness />); fill();
    expect(screen.getByText('仅提交你填写的内容和当前页面名称。')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('问题标题')).not.toBeInTheDocument();
    vi.mocked(api.listSupportFeedback).mockResolvedValue({ items: [record], total: 1 });
    fireEvent.click(screen.getByRole('button', { name: '提交问题' }));
    await screen.findByText(/问题已提交，编号：issue-0001/);
    expect(screen.getByText('问题发生页面：').parentElement).toHaveTextContent('学生记录');
    expect(api.submitSupportFeedback).toHaveBeenCalledWith(expect.objectContaining({
      title: '保存后尚未显示', description: '所在页面：学生记录\n\n保存后尚未显示',
      shareExcerpt: false, attachmentExcerpt: undefined,
    }));
    fireEvent.click(screen.getByText('保存后尚未显示 · 处理中'));
    expect(screen.getByText('平台正在核对保存状态。')).toBeInTheDocument();
    expect(screen.getByLabelText('反馈内容')).toHaveValue('');
  });
  it('preserves failed draft and submission key across page switches and retries without fake success', async () => {
    vi.mocked(api.submitSupportFeedback).mockRejectedValueOnce(new Error('网络中断'));
    render(<Harness />); fill(); fireEvent.click(screen.getByRole('button', { name: '提交问题' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('输入已保留');
    expect(screen.queryByText(/问题已提交/)).not.toBeInTheDocument();
    const first = vi.mocked(api.submitSupportFeedback).mock.calls[0][0];
    fireEvent.click(screen.getByRole('button', { name: '切换页面' })); fireEvent.click(screen.getByRole('button', { name: '切换页面' }));
    fireEvent.click(screen.getByText('记录一个使用问题'));
    expect(screen.getByLabelText('反馈内容')).toHaveValue('保存后尚未显示');
    fireEvent.click(screen.getByRole('button', { name: '提交问题' })); await screen.findByText(/问题已提交/);
    expect(vi.mocked(api.submitSupportFeedback).mock.calls[1][0].submissionKey).toBe(first.submissionKey);
  });
  it('derives the title from the single body and disables duplicate clicks while pending', async () => {
    let resolve!: (value: api.SupportFeedbackItem) => void;
    vi.mocked(api.submitSupportFeedback).mockImplementation(() => new Promise(done => { resolve = done; }));
    render(<Harness />); fill();
    fireEvent.click(screen.getByRole('button', { name: '提交问题' }));
    expect(screen.getByRole('button', { name: '正在提交…' })).toBeDisabled();
    expect(api.submitSupportFeedback).toHaveBeenCalledTimes(1);
    expect(api.submitSupportFeedback).toHaveBeenCalledWith(expect.objectContaining({ title: '保存后尚未显示', category: 'other', shareExcerpt: false, attachmentExcerpt: undefined }));
    resolve(record); await waitFor(() => expect(screen.getByLabelText('反馈内容')).toHaveValue(''));
  });

  it('opens a reusable page-local entry only on demand and never submits route or URL data', async () => {
    render(<SupportFeedbackEntry pageName="学生记录/record-123?studentId=private#section" />);
    expect(api.listSupportFeedback).not.toHaveBeenCalled();
    expect(api.submitSupportFeedback).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '反馈此页面' }));
    expect(await screen.findByText('当前功能页面')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('反馈内容'), { target: { value: '点击保存后列表没有更新。' } });
    expect(api.submitSupportFeedback).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '提交问题' }));
    await screen.findByText(/问题已提交/);
    const submitted = vi.mocked(api.submitSupportFeedback).mock.calls[0][0];
    expect(submitted.description).toBe('所在页面：当前功能页面\n\n点击保存后列表没有更新。');
    expect(submitted.description).not.toMatch(/record-123|studentId|section|https?:|#/u);
  });

  it('preserves header feedback drafts after Escape and restores focus to its trigger', async () => {
    render(<SupportFeedbackEntry pageName="学生记录" />);
    const trigger = screen.getByRole('button', { name: '反馈此页面' });
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: '反馈此页面' });
    fireEvent.change(screen.getByLabelText('反馈内容'), { target: { value: '保留这份草稿' } });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
        expect(screen.getByLabelText('反馈内容')).toHaveValue('保留这份草稿');
    expect(api.submitSupportFeedback).not.toHaveBeenCalled();
  });

  it('keeps the feedback dialog open while submission is pending', async () => {
    let resolve!: (value: api.SupportFeedbackItem) => void;
    vi.mocked(api.submitSupportFeedback).mockImplementation(() => new Promise(done => { resolve = done; }));
    render(<SupportFeedbackEntry pageName="学生记录" />);
    fireEvent.click(screen.getByRole('button', { name: '反馈此页面' }));
    fireEvent.change(screen.getByLabelText('反馈内容'), { target: { value: '详情' } });
    fireEvent.click(screen.getByRole('button', { name: '提交问题' }));
    expect(screen.getByRole('button', { name: '关闭反馈' })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    resolve(record);
    await screen.findByText(/问题已提交/);
    expect(screen.getByRole('button', { name: '关闭反馈' })).toBeEnabled();
  });

  it('shows legacy title in the single field but never sends hidden unselected material or its old category', async () => {
    render(<SupportFeedback showFormToggle={false} pageName="学生记录" actions={{ ui: { 'support.form.draft': {
      submissionKey: 'legacy-key', title: '旧标题', description: '正文'.repeat(70), category: 'privacy', shareExcerpt: false, attachmentExcerpt: '不可发送的旧隐藏片段',
    } } }} />);
    const input = screen.getByLabelText('反馈内容');
    expect(input).toHaveValue(`旧标题\n\n${'正文'.repeat(70)}`);
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '提交问题' }));
    await screen.findByText(/问题已提交/);
    const submitted = vi.mocked(api.submitSupportFeedback).mock.calls[0][0];
    expect(submitted.title).toHaveLength(80);
    expect(submitted.category).toBe('other');
    expect(submitted.shareExcerpt).toBe(false);
    expect(submitted.attachmentExcerpt).toBeUndefined();
    expect(JSON.stringify(submitted)).not.toContain('不可发送的旧隐藏片段');
  });

  it('keeps each field label bound to its own control when two feedback forms are mounted', () => {
    render(<>
      <SupportFeedback pageName="学生记录" />
      <SupportFeedback pageName="家长沟通" />
    </>);
    for (const disclosure of screen.getAllByText('记录一个使用问题')) fireEvent.click(disclosure);

    const details = screen.getAllByLabelText('反馈内容');
    expect(details).toHaveLength(2);
    expect(new Set(details.map(control => control.id)).size).toBe(2);
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();

  });
});
