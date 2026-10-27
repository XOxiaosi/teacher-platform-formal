import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I2Inbox } from './I2Inbox';
import { ApiError } from '../../api/client';
const api = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), register: vi.fn(), registration: vi.fn(), deactivate: vi.fn() }));
vi.mock('./i2-api', () => ({ i2Api: api }));
const row = { id: 'package-a', title: '合成物理小测', payloadDigest: 'a'.repeat(64), assessmentRef: { system: 'question-bank-c2', id: 'assessment-a', releaseVersion: 2 }, registrationState: 'pending', status: 'active', accessState: 'available',
  questions: [{ itemId: 'item-a', displayNumber: 1, maxScore: 5, type: 'written', knowledgePoints: ['欧姆定律'] }] };
const receipt = { receiptId: 'receipt-a', examId: 'exam-a', documentVersion: 1, items: [{ itemId: 'item-a', questionId: 'q-a' }] };
beforeEach(() => { vi.resetAllMocks(); api.list.mockResolvedValue({ items: [row] }); api.get.mockResolvedValue(row); });
describe('teacher-initiated I2 registration', () => {
  it('shows fixed package and registers only after an explicit teacher action', async () => {
    const changed = vi.fn(); api.register.mockResolvedValue(receipt);
    render(<I2Inbox teacherId="teacher-a" onRegistered={changed} />);
    fireEvent.click(await screen.findByRole('button', { name: /合成物理小测/u }));
    expect(await screen.findByRole('table')).toHaveTextContent('欧姆定律');
    expect(api.register).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '核对完成，登记为正式试卷' }));
    expect(await screen.findByText(/本地试卷：exam-a/u)).toBeInTheDocument();
    expect(api.register).toHaveBeenCalledWith('package-a', expect.any(String), row.payloadDigest);
    expect(changed).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole('heading', { name: row.title })).toHaveFocus());
    expect(screen.queryByRole('button', { name: '核对完成，登记为正式试卷' })).not.toBeInTheDocument();
  });
  it('queries a lost registration response without creating another operation', async () => {
    api.register.mockRejectedValue(new Error('网络结果未知')); api.registration.mockResolvedValue({ registration: receipt, registrationState: 'registered' });
    render(<I2Inbox teacherId="teacher-a" onRegistered={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /合成物理小测/u }));
    fireEvent.click(await screen.findByRole('button', { name: '核对完成，登记为正式试卷' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('网络结果未知');
    expect(screen.getByRole('button', { name: '返回交接列表' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '查询原登记结果' }));
    expect(await screen.findByText(/本地试卷：exam-a/u)).toBeInTheDocument(); expect(api.register).toHaveBeenCalledTimes(1);
  });
  it('reuses the operation id after query confirms no registration', async () => {
    api.register.mockRejectedValueOnce(new Error('断连')).mockResolvedValue(receipt);
    api.registration.mockResolvedValue({ registration: null, registrationState: 'pending' });
    render(<I2Inbox teacherId="teacher-a" onRegistered={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /合成物理小测/u }));
    fireEvent.click(await screen.findByRole('button', { name: '核对完成，登记为正式试卷' }));
    fireEvent.click(await screen.findByRole('button', { name: '查询原登记结果' }));
    fireEvent.click(await screen.findByRole('button', { name: '核对完成，登记为正式试卷' }));
    await screen.findByText(/本地试卷：exam-a/u);
    expect(api.register.mock.calls[0]).toEqual(api.register.mock.calls[1]);
  });
  it('discards a late private package response when the account changes', async () => {
    let deliver!: (value: typeof row) => void; api.get.mockImplementation(() => new Promise(resolve => { deliver = resolve; }));
    const { rerender } = render(<I2Inbox teacherId="teacher-a" onRegistered={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /合成物理小测/u }));
    api.list.mockResolvedValue({ items: [] }); rerender(<I2Inbox teacherId="teacher-b" onRegistered={vi.fn()} />);
    await screen.findByText('暂无待登记的题库试卷。'); deliver(row);
    await waitFor(() => expect(screen.queryByRole('table')).not.toBeInTheDocument());
    expect(screen.queryByText(row.payloadDigest)).not.toBeInTheDocument();
  });
  it('keeps receipt lookup and independent deactivation reachable for a restricted audit entry', async () => {
    api.list.mockResolvedValue({ items: [{ id: row.id, payloadDigest: row.payloadDigest, unavailable: true, registrationState: 'registered', status: 'active', diagnostic: '来源访问权限已撤销。' }] });
    api.registration.mockResolvedValue({ registration: receipt, registrationState: 'registered' }); api.deactivate.mockResolvedValue({});
    render(<I2Inbox teacherId="teacher-a" onRegistered={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /交接审计记录/u }));
    expect(api.get).not.toHaveBeenCalled(); expect(screen.queryByRole('table')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查询原登记结果' }));
    expect(await screen.findByText(/本地试卷：exam-a/u)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '停用此试卷' }));
    expect(await screen.findByText('已停用；冻结试卷与原映射保留。')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '核对完成，登记为正式试卷' })).not.toBeInTheDocument();
  });
  it('queries an unknown deactivation before allowing another mutation', async () => {
    api.get.mockResolvedValue({ ...row, registration: receipt }); api.deactivate.mockRejectedValue(new Error('响应丢失'));
    render(<I2Inbox teacherId="teacher-a" onRegistered={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /合成物理小测/u }));
    fireEvent.click(await screen.findByRole('button', { name: '停用此试卷' }));
    const query = await screen.findByRole('button', { name: '查询原停用结果' });
    expect(screen.queryByRole('button', { name: '停用此试卷' })).not.toBeInTheDocument();
    api.list.mockResolvedValue({ items: [{ ...row, status: 'inactive' }] }); fireEvent.click(query);
    expect(await screen.findByText('已找回原停用结果。')).toBeInTheDocument(); expect(api.deactivate).toHaveBeenCalledTimes(1);
  });
  it('keeps an explicit refusal distinct from an unknown network result', async () => {
    api.register.mockRejectedValue(new ApiError({ code: 'VALIDATION_ERROR', message: '来源已下架' }, 409));
    render(<I2Inbox teacherId="teacher-a" onRegistered={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /合成物理小测/u }));
    fireEvent.click(await screen.findByRole('button', { name: '核对完成，登记为正式试卷' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('来源已下架');
    expect(screen.queryByRole('button', { name: '查询原登记结果' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '返回交接列表' })).toBeEnabled();
  });
  it('does not offer registration for withdrawn material and preserves keyboard focus between views', async () => {
    api.get.mockResolvedValue({ ...row, accessState: 'withdrawn', diagnostic: '来源已下架，不能新登记。' });
    render(<I2Inbox teacherId="teacher-a" onRegistered={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /合成物理小测/u }));
    expect(await screen.findByRole('heading', { name: row.title })).toHaveFocus();
    expect(screen.queryByRole('button', { name: '核对完成，登记为正式试卷' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '返回交接列表' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '刷新交接' })).toHaveFocus());
  });
  it('labels a deactivated pending package without claiming an exam was created', async () => {
    api.deactivate.mockResolvedValue({});
    render(<I2Inbox teacherId="teacher-a" onRegistered={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /合成物理小测/u }));
    fireEvent.click(await screen.findByRole('button', { name: '停用此试卷' }));
    expect(await screen.findByText('已停用；材料保留，不会新建正式试卷。')).toBeInTheDocument();
    expect(screen.getByText('发布版 2 · 已停用')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('heading', { name: row.title })).toHaveFocus());
    expect(screen.queryByText(/本地试卷：/u)).not.toBeInTheDocument();
  });
  it('restores keyboard focus after an asynchronous return-list refresh has completed', async () => {
    let finish!: (value: { items: typeof row[] }) => void;
    render(<I2Inbox teacherId="teacher-a" onRegistered={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /合成物理小测/u }));
    await screen.findByRole('heading', { name: row.title });
    api.list.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: '返回交接列表' }));
    expect(screen.getByRole('button', { name: '刷新交接' })).toBeDisabled(); finish({ items: [row] });
    await waitFor(() => expect(screen.getByRole('button', { name: '刷新交接' })).toHaveFocus());
  });
});
