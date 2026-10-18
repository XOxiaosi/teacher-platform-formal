import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ContentWorkbench } from './ContentWorkbench';
import { TurnContent } from '../assistant/TurnContent';
import type { ConfirmationTurnDto } from '../../api/conversations';

const api = vi.hoisted(() => ({ list: vi.fn(), grants: vi.fn(), get: vi.fn(), create: vi.fn(), upload: vi.fn(), annotations: vi.fn() }));
vi.mock('./api', () => ({ contentApi: api, downloadContent: vi.fn() }));
beforeEach(() => {
  vi.resetAllMocks(); api.list.mockResolvedValue({ items: [], total: 0 }); api.grants.mockResolvedValue({ items: [] }); api.annotations.mockResolvedValue({ items: [] });
});
describe('integrated teaching content without changing the workspace shell', () => {
  it('shows only resource functions on the resource page and omits the cancelled preparation feature', async () => {
    render(<ContentWorkbench teacherId="teacher" students={[]} section="resources" />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '新建资料' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '回收站' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '学情报告' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '试卷与答题' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /备课|教案/u })).not.toBeInTheDocument();
  });
  it('reports an original upload failure without inventing a saved result', async () => {
    api.upload.mockRejectedValue(new Error('解析失败，文件未保存'));
    render(<ContentWorkbench teacherId="teacher" students={[]} />);
    await waitFor(() => expect(screen.getByLabelText('上传教学资料')).toBeEnabled());
    fireEvent.change(screen.getByLabelText('上传教学资料'), { target: { files: [new File(['bad'], '损坏.pdf', { type: 'application/pdf' })] } });
    expect(await screen.findByRole('alert')).toHaveTextContent('文件未保存');
    expect(api.upload).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/已保存 1 份原件/u)).not.toBeInTheDocument();
  });
  it('renders a memo confirmation as one text block and requires the exact explicit confirmation action', () => {
    const confirm = vi.fn();
    const turn: ConfirmationTurnDto = { id: 'one', conversationId: 'conversation', kind: 'confirmation', createdAt: '2026-10-18T00:00:00Z', actionId: 'pending-one',
      actionName: 'assistant.intent', presentationStyle: 'text', target: { type: 'TeacherPreference', id: 'teacher' }, beforeSummary: null,
      afterSummary: '提醒明天下午联系合成学生家长。', parameterSummary: {}, status: 'pending', expiresAt: '2099-01-01T00:00:00Z', actionToken: 'signed-test-token', error: null };
    const { container } = render(<TurnContent turn={turn} confirmation={{ status: 'pending', onConfirm: confirm }} />);
    expect(screen.getByText(turn.afterSummary)).toBeInTheDocument();
    expect(container.querySelector('.assistant-confirmation')).toBeNull();
    expect(confirm).not.toHaveBeenCalled(); fireEvent.click(screen.getByRole('button', { name: '确认' }));
    expect(confirm).toHaveBeenCalledTimes(1);
  });
  it('renders mathematics and tables without executing supplied HTML', async () => {
    const row = { id: 'resource', teacherId: 'teacher', kind: 'resource', version: 1, payload: { title: '电学', markdown: '$I=\\frac{U}{R}$\n\n| 名称 | 数值 |\n|---|---|\n| 电压 | 6V |\n\n<img src=x onerror=alert(1)>' }, updatedAt: '2026-10-18T00:00:00Z', deletedAt: null };
    api.list.mockImplementation(async (params: URLSearchParams) => ({ items: params.get('kind') === 'resource' ? [row] : [], total: 1 })); api.get.mockResolvedValue(row);
    const { container } = render(<ContentWorkbench teacherId="teacher" students={[]} />);
    fireEvent.click(await screen.findByRole('button', { name: /^电学/u }));
    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(container.querySelector('.katex')).not.toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });
});
