import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SupportFeedback } from './SupportFeedback';
import { SupportFeedbackEntry } from './SupportFeedbackEntry';
import * as api from '../api/support-feedback';
import type { PreviewActions } from '../preview/PreviewApp';
import { createDemoData } from '../preview/data';
vi.mock('../api/support-feedback');
const record: api.SupportFeedbackItem = { id: 'issue-0001', title: '找不到记录', description: '所在页面：学生记录\n\n保存后尚未显示', attachmentExcerpt: null, category: 'bug_report', status: 'in_progress', createdAtTs: '2026-10-02T01:00:00Z', updatedAtTs: '2026-10-02T02:00:00Z', replies: [{ id: 'reply-1', body: '平台正在核对保存状态。', createdAtTs: '2026-10-02T02:00:00Z' }] };
function Harness() {
  const [data, setData] = useState(createDemoData); const [ui, setUi] = useState<Record<string, unknown>>({}); const [visible, setVisible] = useState(true);
  const actions: PreviewActions = { connected: true, data, setData, ui, setUi, open: vi.fn(), close: vi.fn(), toast: vi.fn(), complete: vi.fn(), saveSchedule: vi.fn(), cancelSchedule: vi.fn(), saveRule: vi.fn(), replaceRuleFrom: vi.fn(), setRuleEnabled: vi.fn(), addPayment: vi.fn() };
  return <><button onClick={() => setVisible(old => !old)}>切换页面</button>{visible && <SupportFeedback actions={actions} pageName="学生记录" />}</>;
}
beforeEach(() => { vi.resetAllMocks(); vi.mocked(api.listSupportFeedback).mockResolvedValue({ items: [], total: 0 }); vi.mocked(api.submitSupportFeedback).mockResolvedValue(record); });
function fill() {
  fireEvent.click(screen.getByText('记录一个使用问题'));
  fireEvent.change(screen.getByLabelText('问题标题'), { target: { value: '找不到记录' } });
  fireEvent.change(screen.getByLabelText('具体情况'), { target: { value: '保存后尚未显示' } });
}
describe('SupportFeedback', () => {
  it('discloses payload, only submits selected excerpts and reads the saved issue and reply', async () => {
    render(<Harness />); fill();
    fireEvent.click(screen.getByLabelText('自选并附带必要文字片段'));
    fireEvent.change(screen.getByLabelText('补充片段'), { target: { value: '用户自选片段' } });
    fireEvent.click(screen.getByLabelText('自选并附带必要文字片段'));
    expect(screen.getByText(/不会自动附上完整网址、页面 ID、聊天、学生档案、截图或原始材料/)).toBeInTheDocument();
    vi.mocked(api.listSupportFeedback).mockResolvedValue({ items: [record], total: 1 });
    fireEvent.click(screen.getByRole('button', { name: '提交问题' }));
    await screen.findByText(/问题已提交，编号：issue-0001/);
    expect(screen.getByText('问题发生页面：').parentElement).toHaveTextContent('学生记录');
    expect(api.submitSupportFeedback).toHaveBeenCalledWith(expect.objectContaining({
      title: '找不到记录', description: '所在页面：学生记录\n\n保存后尚未显示',
      shareExcerpt: false, attachmentExcerpt: undefined,
    }));
    fireEvent.click(screen.getByText('找不到记录 · 处理中'));
    expect(screen.getByText('平台正在核对保存状态。')).toBeInTheDocument();
    expect(screen.getByLabelText('具体情况')).toHaveValue('');
  });
  it('preserves failed draft and submission key across page switches and retries without fake success', async () => {
    vi.mocked(api.submitSupportFeedback).mockRejectedValueOnce(new Error('网络中断'));
    render(<Harness />); fill(); fireEvent.click(screen.getByRole('button', { name: '提交问题' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('输入已保留');
    expect(screen.queryByText(/问题已提交/)).not.toBeInTheDocument();
    const first = vi.mocked(api.submitSupportFeedback).mock.calls[0][0];
    fireEvent.click(screen.getByRole('button', { name: '切换页面' })); fireEvent.click(screen.getByRole('button', { name: '切换页面' }));
    fireEvent.click(screen.getByText('记录一个使用问题'));
    expect(screen.getByLabelText('具体情况')).toHaveValue('保存后尚未显示');
    fireEvent.click(screen.getByRole('button', { name: '提交问题' })); await screen.findByText(/问题已提交/);
    expect(vi.mocked(api.submitSupportFeedback).mock.calls[1][0].submissionKey).toBe(first.submissionKey);
  });
  it('submits only consented material and disables duplicate clicks while pending', async () => {
    let resolve!: (value: api.SupportFeedbackItem) => void;
    vi.mocked(api.submitSupportFeedback).mockImplementation(() => new Promise(done => { resolve = done; }));
    render(<Harness />); fill(); fireEvent.click(screen.getByLabelText('自选并附带必要文字片段'));
    fireEvent.change(screen.getByLabelText('补充片段'), { target: { value: '自选合成片段' } });
    fireEvent.click(screen.getByRole('button', { name: '提交问题' }));
    expect(screen.getByRole('button', { name: '正在提交…' })).toBeDisabled();
    expect(api.submitSupportFeedback).toHaveBeenCalledTimes(1);
    expect(api.submitSupportFeedback).toHaveBeenCalledWith(expect.objectContaining({ shareExcerpt: true, attachmentExcerpt: '自选合成片段' }));
    resolve(record); await waitFor(() => expect(screen.getByLabelText('问题标题')).toHaveValue(''));
  });

  it('opens a reusable page-local entry only on demand and never submits route or URL data', async () => {
    render(<SupportFeedbackEntry pageName="学生记录/record-123?studentId=private#section" />);
    expect(api.listSupportFeedback).not.toHaveBeenCalled();
    expect(api.submitSupportFeedback).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '反馈此页面' }));
    expect(await screen.findByText('当前功能页面')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('问题标题'), { target: { value: '保存后未显示' } });
    fireEvent.change(screen.getByLabelText('具体情况'), { target: { value: '点击保存后列表没有更新。' } });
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
    fireEvent.change(screen.getByLabelText('问题标题'), { target: { value: '列表未刷新' } });
    fireEvent.change(screen.getByLabelText('具体情况'), { target: { value: '保留这份草稿' } });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    expect(await screen.findByLabelText('问题标题')).toHaveValue('列表未刷新');
    expect(screen.getByLabelText('具体情况')).toHaveValue('保留这份草稿');
    expect(api.submitSupportFeedback).not.toHaveBeenCalled();
  });

  it('keeps the feedback dialog open while submission is pending', async () => {
    let resolve!: (value: api.SupportFeedbackItem) => void;
    vi.mocked(api.submitSupportFeedback).mockImplementation(() => new Promise(done => { resolve = done; }));
    render(<SupportFeedbackEntry pageName="学生记录" />);
    fireEvent.click(screen.getByRole('button', { name: '反馈此页面' }));
    fireEvent.change(screen.getByLabelText('问题标题'), { target: { value: '问题' } });
    fireEvent.change(screen.getByLabelText('具体情况'), { target: { value: '详情' } });
    fireEvent.click(screen.getByRole('button', { name: '提交问题' }));
    expect(screen.getByRole('button', { name: '关闭反馈' })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    resolve(record);
    await screen.findByText(/问题已提交/);
    expect(screen.getByRole('button', { name: '关闭反馈' })).toBeEnabled();
  });

  it('keeps each field label bound to its own control when two feedback forms are mounted', () => {
    render(<>
      <SupportFeedback pageName="学生记录" />
      <SupportFeedback pageName="家长沟通" />
    </>);
    for (const disclosure of screen.getAllByText('记录一个使用问题')) fireEvent.click(disclosure);

    const titles = screen.getAllByLabelText('问题标题');
    const details = screen.getAllByLabelText('具体情况');
    const categories = screen.getAllByLabelText('问题类型');
    expect(titles).toHaveLength(2);
    expect(new Set(titles.map(control => control.id)).size).toBe(2);
    expect(new Set(details.map(control => control.id)).size).toBe(2);
    expect(new Set(categories.map(control => control.id)).size).toBe(2);

    for (const checkbox of screen.getAllByLabelText('自选并附带必要文字片段')) fireEvent.click(checkbox);
    const excerpts = screen.getAllByLabelText('补充片段');
    expect(excerpts).toHaveLength(2);
    expect(new Set(excerpts.map(control => control.id)).size).toBe(2);
  });
});
