import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ContentEditor } from './ContentEditor';
import { ContentWorkbench } from './ContentWorkbench';
import { AssessmentPanel } from './AssessmentPanel';
import { CollaborationPanel } from './CollaborationPanel';
import { downloadContent, type ContentDocument } from './api';

const api = vi.hoisted(() => ({ list: vi.fn(), grants: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), upload: vi.fn(), annotations: vi.fn(), analytics: vi.fn(), importCsv: vi.fn(), grant: vi.fn(), revoke: vi.fn(), remove: vi.fn(), restore: vi.fn() }));
vi.mock('./api', () => ({ contentApi: api, downloadContent: vi.fn() }));
const students = [{ id: 'student-one', name: '合成学生甲' }, { id: 'student-two', name: '合成学生乙' }];
function document(kind: ContentDocument['kind'] = 'resource', id = 'saved'): ContentDocument {
  return { id, teacherId: 'teacher', kind, studentId: null, parentId: null, visibility: 'private', version: 1, deletedAt: null,
    createdAt: '2026-10-18T00:00:00Z', updatedAt: '2026-10-18T00:00:00Z', payload: { title: kind === 'exam' ? '合成电学测验' : '合成资料', markdown: '已保存正文', ...(kind === 'exam' ? { questions: [{ id: '1', fullScore: 5, type: '选择题', knowledgePoints: ['欧姆定律'] }, { id: '2', fullScore: 10, type: '计算题', knowledgePoints: ['电功率'] }] } : {}) } };
}
beforeEach(() => { vi.resetAllMocks(); api.list.mockResolvedValue({ items: [], total: 0 }); api.grants.mockResolvedValue({ items: [] }); api.annotations.mockResolvedValue({ items: [] }); });
const editor = (onSaved = vi.fn(async () => undefined)) => <ContentEditor kind="resource" studentId="" parentId="" students={students} onSaved={onSaved} onCancel={vi.fn()} />;
const fillBody = () => { fireEvent.change(screen.getByLabelText('标题'), { target: { value: '自由资料' } }); fireEvent.change(screen.getByLabelText('正文'), { target: { value: '保留原输入 $F=ma$' } }); };

describe('section pages and recoverable teaching-content forms', () => {
  it('opens and downloads the exact report version from a result link outside the current list', async () => {
    const current = { ...document('learning_report', 'specific-report'), version: 3 };
    const saved = { ...current, version: 2, headVersion: 3, payload: { ...current.payload, title: '合成讲评报告',
      presentation: { title: '电学讲评', slides: [{ title: '电路', bullets: ['确认量程'] }] } } };
    api.get.mockResolvedValue(saved);
    render(<ContentWorkbench section="results" teacherId="teacher" students={students} initialDocumentId={saved.id} initialDocumentVersion={saved.version} />);
    const detail = await screen.findByRole('region', { name: '教学内容详情' });
    expect(api.get).toHaveBeenCalledWith(saved.id, 2);
    expect(within(detail).getByText(/版本 2/u)).toBeInTheDocument();
    expect(within(detail).queryByRole('button', { name: '编辑' })).not.toBeInTheDocument();
    fireEvent.click(within(detail).getByRole('button', { name: '下载讲评课件' }));
    expect(downloadContent).toHaveBeenCalledWith(saved, 'pptx');
  });

  it('preserves a failed resource draft and the idempotency key when retrying unchanged content', async () => {
    const saved = document(); const onSaved = vi.fn(async () => undefined);
    api.create.mockRejectedValueOnce(new Error('连接中断，保存未确认')).mockResolvedValueOnce(saved); api.get.mockResolvedValue(saved);
    render(editor(onSaved)); fillBody(); fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('连接中断');
    expect(screen.getByLabelText('正文')).toHaveValue('保留原输入 $F=ma$'); expect(onSaved).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));
    expect(api.create.mock.calls[0][0].requestId).toBe(api.create.mock.calls[1][0].requestId);
    expect(api.get).toHaveBeenCalledWith(saved.id);
  });

  it('reads back a committed document on retry without creating a duplicate after readback fails', async () => {
    const saved = document(); const onSaved = vi.fn(async () => undefined);
    api.create.mockResolvedValue(saved); api.get.mockRejectedValueOnce(new Error('回读连接失败')).mockResolvedValueOnce(saved);
    render(editor(onSaved)); fillBody(); fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('回读连接失败');
    expect(screen.getByLabelText('正文')).toHaveValue('保留原输入 $F=ma$'); expect(onSaved).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '重新读取保存结果' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));
    expect(api.create).toHaveBeenCalledTimes(1); expect(api.get).toHaveBeenCalledTimes(2);
  });

  it('previews an unsaved formula and table locally, then returns to writing without losing the draft', () => {
    render(editor()); const markdown = '$I=\\frac{U}{R}$\n\n| 名称 | 数值 |\n|---|---|\n| 电压 | 6V |';
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: '未保存预览' } }); fireEvent.change(screen.getByLabelText('正文'), { target: { value: markdown } });
    fireEvent.click(screen.getByRole('button', { name: '预览' })); const preview = screen.getByRole('region', { name: '未保存正文预览' });
    expect(within(preview).getByRole('table')).toBeInTheDocument(); expect(preview.querySelector('.katex')).not.toBeNull(); expect(api.create).not.toHaveBeenCalled(); expect(api.update).not.toHaveBeenCalled(); expect(api.get).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '编写' })); expect(screen.getByLabelText('正文')).toHaveValue(markdown); expect(screen.getByLabelText('标题')).toHaveValue('未保存预览');
  });

  it('shows a compact saved version only after the real document readback succeeds', async () => {
    const saved = { ...document(), version: 3 }; api.create.mockResolvedValue(saved); api.get.mockResolvedValue(saved);
    render(<ContentWorkbench teacherId="teacher" students={[]} />); fireEvent.click(screen.getByRole('button', { name: '新建资料' })); fillBody(); fireEvent.click(screen.getByRole('button', { name: '保存' }));
    const status = await screen.findByText('已保存 · 版本3'); expect(status).toHaveClass('content-inline-status'); expect(api.get).toHaveBeenCalledWith(saved.id); expect(screen.queryByText('已保存并回读')).not.toBeInTheDocument();
  });

  it('creates an exam with the visible question table, then returns the real saved version', async () => {
    const saved = document('exam'); const onSaved = vi.fn(async () => undefined); api.create.mockResolvedValue(saved); api.get.mockResolvedValue(saved);
    render(<ContentEditor kind="exam" studentId="" parentId="" students={students} onSaved={onSaved} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: '可视组卷' } }); fireEvent.click(screen.getByRole('button', { name: '添加题目' }));
    fireEvent.change(screen.getByLabelText('第1题满分'), { target: { value: '8' } }); fireEvent.change(screen.getByLabelText('第1题题型'), { target: { value: '实验题' } }); fireEvent.change(screen.getByLabelText('第1题知识点'), { target: { value: '伏安法、误差分析' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));
    expect(api.create.mock.calls[0][0]).toMatchObject({ kind: 'exam', payload: { title: '可视组卷', questions: [{ id: '1', fullScore: 8, type: '实验题', knowledgePoints: ['伏安法', '误差分析'] }] } });
    expect(screen.queryByLabelText('正文')).not.toBeInTheDocument();
  });

  it('saves table-entered zero scores and reasons using the existing answer import, reads them back and displays real statistics', async () => {
    const exam = document('exam', 'exam'); const answers = document('answers', 'answers'); api.importCsv.mockResolvedValue(answers); api.get.mockResolvedValue(answers);
    api.analytics.mockResolvedValue({ history: [{ id: 'answers', title: exam.payload.title, score: 7, fullScore: 15, rate: 7 / 15, occurredAt: '2026-10-18' }], knowledgePoints: [{ label: '欧姆定律', score: 0, fullScore: 5, rate: 0, loss: 5 }], questionTypes: [{ label: '计算题', score: 7, fullScore: 10, rate: .7 }], wrongReasons: [{ label: '审题,漏项', count: 1, loss: 5 }], comparison: null });
    const onSaved = vi.fn(async () => undefined);
    render(<AssessmentPanel students={students} exams={[exam]} selectedExamId="exam" initialStudentId="student-one" onSaved={onSaved} />);
    fireEvent.change(screen.getByLabelText('第1题得分'), { target: { value: '0' } }); fireEvent.change(screen.getByLabelText('第1题错因'), { target: { value: '审题,漏项' } }); fireEvent.change(screen.getByLabelText('第2题得分'), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: '保存答题明细' }));
    expect(await screen.findByText('已保存 · 版本1，学情统计已更新。')).toBeInTheDocument();
    expect(api.importCsv.mock.calls[0][0]).toMatchObject({ studentId: 'student-one', examId: 'exam', examVersion: 1, csv: '"1","0","审题,漏项"\n"2","7",""' });
    expect(api.get).toHaveBeenCalledWith('answers'); expect(onSaved).toHaveBeenCalledTimes(1);
    const report = within(screen.getByRole('region', { name: '学情统计结果' })); expect(report.getByRole('progressbar', { name: '欧姆定律得分率' })).toHaveAttribute('value', '0'); expect(report.getByText('7 / 15')).toBeInTheDocument();
  });

  it('rejects scores outside the question range and retains them for correction', async () => {
    render(<AssessmentPanel students={students} exams={[document('exam', 'exam')]} selectedExamId="exam" initialStudentId="student-one" onSaved={async () => undefined} />);
    fireEvent.change(screen.getByLabelText('第1题得分'), { target: { value: '6' } }); fireEvent.change(screen.getByLabelText('第2题得分'), { target: { value: '8' } }); fireEvent.click(screen.getByRole('button', { name: '保存答题明细' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('0至该题满分'); expect(screen.getByLabelText('第1题得分')).toHaveValue(6); expect(api.importCsv).not.toHaveBeenCalled();
  });

  it('keeps advanced CSV import available and retries analysis without importing a committed answer again', async () => {
    const answers = document('answers'); api.importCsv.mockResolvedValue(answers); api.get.mockResolvedValue(answers); api.analytics.mockRejectedValueOnce(new Error('统计暂不可读')).mockResolvedValueOnce({ history: [] });
    render(<AssessmentPanel students={students} exams={[document('exam', 'exam')]} selectedExamId="exam" initialStudentId="student-one" onSaved={async () => undefined} />);
    fireEvent.click(screen.getByText('高级：批量粘贴 CSV')); await waitFor(() => expect(screen.getByLabelText('逐题得分')).toBeVisible());
    fireEvent.change(screen.getByLabelText('逐题得分'), { target: { value: '1,3,漏项\n2,6,' } }); fireEvent.click(screen.getByRole('button', { name: '保存答题明细' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('统计暂不可读'); expect(screen.getByLabelText('逐题得分')).toHaveValue('1,3,漏项\n2,6,');
    fireEvent.click(screen.getByRole('button', { name: '保存答题明细' })); await waitFor(() => expect(screen.getByText('已保存 · 版本1，学情统计已更新。')).toBeInTheDocument());
    expect(api.importCsv).toHaveBeenCalledTimes(1); expect(api.importCsv.mock.calls[0][0].csv).toBe('1,3,漏项\n2,6,');
  });

  it('limits results to reports and exercises and preserves the student context in list requests', async () => {
    render(<ContentWorkbench teacherId="teacher" students={students} section="results" initialStudentId="student-two" />);
    await waitFor(() => expect(api.list).toHaveBeenCalled()); expect(api.list.mock.calls[0][0].get('kind')).toBe('learning_report'); expect(api.list.mock.calls[0][0].get('studentId')).toBe('student-two');
    expect(screen.queryByLabelText('上传教学资料')).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '回收站' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '练习' })); await waitFor(() => expect(api.list.mock.lastCall?.[0].get('kind')).toBe('exercise'));
    expect(screen.getByRole('button', { name: '新建练习' })).toBeInTheDocument();
  });

  it('keeps general exams available when opened from a student context', async () => {
    render(<ContentWorkbench teacherId="teacher" students={students} section="assessments" initialStudentId="student-two" />);
    await waitFor(() => expect(api.list).toHaveBeenCalled()); expect(api.list.mock.calls[0][0].get('kind')).toBe('exam'); expect(api.list.mock.calls[0][0].has('studentId')).toBe(false);
    expect(screen.getByLabelText('学生')).toHaveValue('student-two'); expect(screen.queryByLabelText('上传教学资料')).not.toBeInTheDocument();
  });

  it('prioritizes answer entry and keeps exam utilities and notes collapsed until requested', async () => {
    const exam = document('exam', 'exam'); api.get.mockResolvedValue(exam); api.list.mockResolvedValue({ items: [exam], total: 1 });
    render(<ContentWorkbench teacherId="teacher" students={students} section="assessments" initialStudentId="student-one" />);
    fireEvent.click(await screen.findByRole('button', { name: /^合成电学测验/u }));
    expect(await screen.findByLabelText('第1题得分')).toBeVisible(); expect(screen.getByRole('button', { name: '编辑试卷' })).toBeVisible();
    expect(screen.getByText('试卷正文、下载与协作').closest('details')).not.toHaveAttribute('open'); expect(screen.getByLabelText('添加备注')).not.toBeVisible();
    fireEvent.click(screen.getByText('试卷正文、下载与协作')); fireEvent.click(screen.getByText('协作备注（0）')); expect(screen.getByLabelText('添加备注')).toBeVisible();
  });

  it('keeps a folder name and its request key after failure, then reads the saved folder back', async () => {
    const folder = { ...document('folder'), payload: { title: '电学讲义' } }; api.create.mockRejectedValueOnce(new Error('目录保存失败')).mockResolvedValueOnce(folder); api.get.mockResolvedValue(folder);
    render(<ContentWorkbench teacherId="teacher" students={students} />); await waitFor(() => expect(screen.getByLabelText('上传教学资料')).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '新建文件夹' })); fireEvent.change(screen.getByLabelText('文件夹名称'), { target: { value: '电学讲义' } }); fireEvent.click(screen.getByRole('button', { name: '创建' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('目录保存失败'); expect(screen.getByLabelText('文件夹名称')).toHaveValue('电学讲义');
    fireEvent.click(screen.getByRole('button', { name: '创建' })); expect(await screen.findByText('文件夹已保存并回读')).toBeInTheDocument(); expect(api.get).toHaveBeenCalledWith(folder.id); expect(api.create.mock.calls[0][0].requestId).toBe(api.create.mock.calls[1][0].requestId);
  });

  it('shows shared content without private edit, delete or answer-writing controls', async () => {
    const shared = { ...document('exam', 'shared'), teacherId: 'owner' }; api.get.mockResolvedValue(shared);
    api.grants.mockResolvedValue({ items: [{ ownerTeacherId: 'owner', ownerName: '合成协作教师', status: 'active', scopes: ['assessments'] }] });
    api.list.mockImplementation(async (params: URLSearchParams) => ({ items: params.get('ownerTeacherId') === 'owner' ? [shared] : [], total: params.get('ownerTeacherId') === 'owner' ? 1 : 0 }));
    render(<ContentWorkbench teacherId="teacher" students={students} section="assessments" />);
    fireEvent.change(await screen.findByLabelText('内容范围'), { target: { value: 'owner' } }); fireEvent.click(await screen.findByRole('button', { name: /^合成电学测验/u }));
    const detail = within(await screen.findByRole('region', { name: '教学内容详情' })); expect(detail.queryByRole('button', { name: '编辑' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '保存答题明细' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: /移入回收站/u })).not.toBeInTheDocument();
    expect(detail.getByRole('cell', { name: '欧姆定律' })).toBeInTheDocument();
  });

  it('retains collaboration scopes after failure and reads back a committed grant without granting twice', async () => {
    api.grants.mockResolvedValueOnce({ items: [] }).mockRejectedValueOnce(new Error('授权列表回读失败')).mockResolvedValueOnce({ items: [{ id: 'grant', ownerTeacherId: 'teacher', collaboratorTeacherId: 'assistant', collaboratorEmail: 'synthetic@example.test', status: 'active', scopes: ['resources'] }] }); api.grant.mockResolvedValue({});
    render(<CollaborationPanel teacherId="teacher" students={students} />); await waitFor(() => expect(api.grants).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText('助教的教师账号邮箱'), { target: { value: 'synthetic@example.test' } }); fireEvent.click(screen.getByLabelText('合成学生甲')); fireEvent.click(screen.getByRole('button', { name: '保存授权' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('回读失败'); expect(screen.getByLabelText('合成学生甲')).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: '保存授权' })); expect(await screen.findByText('授权已保存。')).toBeInTheDocument(); expect(api.grant).toHaveBeenCalledTimes(1); expect(api.grant.mock.calls[0][0]).toMatchObject({ collaboratorEmail: 'synthetic@example.test', studentIds: ['student-one'], scopes: ['resources'] }); expect(screen.getByText('已授权')).toBeInTheDocument();
  });

  it('creates new logical grant and revoke requests when an unchanged authorization is enabled again', async () => {
    const grant = { id: 'grant', ownerTeacherId: 'teacher', collaboratorTeacherId: 'assistant', collaboratorEmail: 'synthetic@example.test', scopes: ['resources'] }; let status = '';
    api.grants.mockImplementation(async () => ({ items: status ? [{ ...grant, status }] : [] }));
    api.grant.mockImplementation(async () => { status = 'active'; return { ...grant, status }; }); api.revoke.mockImplementation(async () => { status = 'revoked'; });
    render(<CollaborationPanel teacherId="teacher" students={students} />); await waitFor(() => expect(api.grants).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText('助教的教师账号邮箱'), { target: { value: 'synthetic@example.test' } }); fireEvent.click(screen.getByLabelText('合成学生甲'));
    fireEvent.click(screen.getByRole('button', { name: '保存授权' })); await screen.findByText('已授权');
    fireEvent.click(screen.getByRole('button', { name: '撤销授权' })); await screen.findByText('已撤销');
    fireEvent.click(screen.getByRole('button', { name: '保存授权' })); await screen.findByText('已授权');
    expect(api.grant).toHaveBeenCalledTimes(2); expect(api.grant.mock.calls[1][0]).toMatchObject({ collaboratorEmail: 'synthetic@example.test', studentIds: ['student-one'], scopes: ['resources'] }); expect(api.grant.mock.calls[1][0].requestId).not.toBe(api.grant.mock.calls[0][0].requestId);
    fireEvent.click(screen.getByRole('button', { name: '撤销授权' })); await screen.findByText('已撤销');
    expect(api.revoke).toHaveBeenCalledTimes(2); expect(api.revoke.mock.calls[1][1]).not.toBe(api.revoke.mock.calls[0][1]);
  });

  it('retains the grant request key when a save response is unknown', async () => {
    api.grant.mockRejectedValueOnce(new Error('授权回执丢失')).mockResolvedValueOnce({ id: 'grant' });
    render(<CollaborationPanel teacherId="teacher" students={students} />); await waitFor(() => expect(api.grants).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText('助教的教师账号邮箱'), { target: { value: 'synthetic@example.test' } }); fireEvent.click(screen.getByRole('button', { name: '保存授权' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('授权回执丢失'); fireEvent.click(screen.getByRole('button', { name: '保存授权' }));
    await waitFor(() => expect(screen.getByText('授权已保存。')).toBeInTheDocument()); expect(api.grant.mock.calls[1][0].requestId).toBe(api.grant.mock.calls[0][0].requestId);
  });

  it('ignores an initial authorization read that finishes after a newer save and revoke readback', async () => {
    let resolveInitial!: (value: unknown) => void; const initial = new Promise(resolve => { resolveInitial = resolve; });
    const grant = { id: 'grant', ownerTeacherId: 'teacher', collaboratorTeacherId: 'assistant', collaboratorEmail: 'synthetic@example.test', scopes: ['resources'] }; let status = 'active';
    api.grants.mockReturnValueOnce(initial).mockImplementation(async () => ({ items: [{ ...grant, status }] })); api.grant.mockResolvedValue(grant); api.revoke.mockImplementation(async () => { status = 'revoked'; });
    render(<CollaborationPanel teacherId="teacher" students={students} />); await waitFor(() => expect(api.grants).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText('助教的教师账号邮箱'), { target: { value: 'synthetic@example.test' } }); fireEvent.click(screen.getByRole('button', { name: '保存授权' })); await screen.findByText('已授权');
    fireEvent.click(screen.getByRole('button', { name: '撤销授权' })); await screen.findByText('已撤销');
    await act(async () => resolveInitial({ items: [{ ...grant, status: 'active' }] })); expect(screen.queryByText('已授权')).not.toBeInTheDocument(); expect(screen.getByText('已撤销')).toBeInTheDocument(); expect(screen.getByText('授权已撤销。')).toBeInTheDocument();
  });

  it.each([true, false])('uses an authoritative revoked read to enable a real regrant after a lost revoke response (explicit refresh: %s)', async refresh => {
    const grant = { id: 'grant', ownerTeacherId: 'teacher', collaboratorTeacherId: 'assistant', collaboratorEmail: 'synthetic@example.test', scopes: ['resources'] }; let status = '';
    api.grants.mockImplementation(async () => ({ items: status ? [{ ...grant, status }] : [] })); api.grant.mockImplementation(async () => { status = 'active'; return { ...grant, status }; });
    api.revoke.mockImplementationOnce(async () => { status = 'revoked'; throw new Error('撤销回执丢失'); });
    render(<CollaborationPanel teacherId="teacher" students={students} />); await waitFor(() => expect(api.grants).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText('助教的教师账号邮箱'), { target: { value: 'synthetic@example.test' } }); fireEvent.click(screen.getByRole('button', { name: '保存授权' })); await screen.findByText('已授权');
    fireEvent.click(screen.getByRole('button', { name: '撤销授权' })); expect(await screen.findByRole('alert')).toHaveTextContent('撤销回执丢失');
    if (refresh) { fireEvent.click(screen.getByRole('button', { name: '刷新授权' })); await screen.findByText('已撤销'); }
    else { fireEvent.click(screen.getByRole('button', { name: '保存授权' })); expect(await screen.findByRole('alert')).toHaveTextContent('当前已撤销'); expect(screen.queryByText('授权已保存。')).not.toBeInTheDocument(); expect(api.grant).toHaveBeenCalledTimes(1); }
    fireEvent.click(screen.getByRole('button', { name: '保存授权' })); await screen.findByText('已授权');
    expect(api.grant).toHaveBeenCalledTimes(2); expect(api.grant.mock.calls[1][0].requestId).not.toBe(api.grant.mock.calls[0][0].requestId); expect(screen.getByText('授权已保存。')).toBeInTheDocument();
  });

  it('retries removal with the original request key and closes a detail after confirmed removal', async () => {
    const row = document(); let removed = false;
    api.list.mockImplementation(async (params: URLSearchParams) => ({ items: params.get('kind') === 'resource' && !removed ? [row] : [], total: removed ? 0 : 1 })); api.get.mockResolvedValue(row);
    api.remove.mockRejectedValueOnce(new Error('删除回执丢失')).mockImplementationOnce(async () => { removed = true; });
    render(<ContentWorkbench teacherId="teacher" students={[]} />); fireEvent.click(await screen.findByRole('button', { name: /^合成资料/u })); await screen.findByRole('region', { name: '教学内容详情' });
    fireEvent.click(screen.getByRole('button', { name: '将合成资料移入回收站' })); expect(await screen.findByRole('alert')).toHaveTextContent('删除回执丢失');
    fireEvent.click(screen.getByRole('button', { name: '将合成资料移入回收站' })); await waitFor(() => expect(screen.queryByRole('region', { name: '教学内容详情' })).not.toBeInTheDocument());
    expect(api.remove.mock.calls[0][1]).toBe(api.remove.mock.calls[1][1]); expect(api.remove.mock.calls[0][0]).toMatchObject({ id: row.id, version: 1 });
  });

  it('provides a mobile filter toggle and moves into the selected detail with reduced motion, then returns to the list', async () => {
    const scroll = vi.fn(); const previous = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scroll });
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true }))); vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1; });
    try {
      const row = document(); api.get.mockResolvedValue(row); api.list.mockImplementation(async (params: URLSearchParams) => ({ items: params.get('kind') === 'resource' ? [row] : [], total: 1 }));
      const view = render(<ContentWorkbench teacherId="teacher" students={students} />);
      const toggle = screen.getByText('筛选').closest('button')!; expect(toggle).toHaveAttribute('aria-expanded', 'false'); fireEvent.click(toggle); expect(toggle).toHaveAttribute('aria-expanded', 'true');
      fireEvent.change(screen.getByLabelText('关联学生'), { target: { value: 'student-two' } }); await screen.findByRole('button', { name: /^合成资料/u }); fireEvent.change(screen.getByLabelText('搜索资料'), { target: { value: '合成' } });
      fireEvent.click(await screen.findByRole('button', { name: /^合成资料/u })); await screen.findByRole('region', { name: '教学内容详情' });
      expect(view.container.querySelector('.content-browser-layout')).toHaveClass('has-selection'); expect(view.container.querySelector('.teaching-content-workbench')).toHaveAttribute('data-reading', 'true'); expect(scroll).toHaveBeenCalledWith({ block: 'start', behavior: 'auto' });
      fireEvent.click(screen.getByText('返回列表').closest('button')!); await waitFor(() => expect(screen.queryByRole('region', { name: '教学内容详情' })).not.toBeInTheDocument()); expect(view.container.querySelector('.content-browser-layout')).not.toHaveClass('has-selection');
      expect(view.container.querySelector('.teaching-content-workbench')).toHaveAttribute('data-reading', 'false'); expect(screen.getByLabelText('关联学生')).toHaveValue('student-two'); expect(screen.getByLabelText('搜索资料')).toHaveValue('合成'); expect(toggle).toHaveAttribute('aria-expanded', 'true');
    } finally { vi.unstubAllGlobals(); if (previous) Object.defineProperty(Element.prototype, 'scrollIntoView', previous); else Reflect.deleteProperty(Element.prototype, 'scrollIntoView'); }
  });
});
