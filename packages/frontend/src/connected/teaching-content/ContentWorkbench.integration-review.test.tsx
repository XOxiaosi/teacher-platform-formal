import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ContentWorkbench } from './ContentWorkbench';
import { AssessmentPanel } from './AssessmentPanel';
import type { ContentDocument } from './api';

const api = vi.hoisted(() => ({ list: vi.fn(), grants: vi.fn(), get: vi.fn(), create: vi.fn(), upload: vi.fn(), annotations: vi.fn(), analytics: vi.fn(),
  recognize: vi.fn(), recognition: vi.fn(), applyRecognition: vi.fn(), versions: vi.fn() }));
vi.mock('./api', () => ({ contentApi: api, downloadContent: vi.fn() }));
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
function resource(id: string): ContentDocument {
  return { id, teacherId: 'teacher', kind: 'resource', studentId: null, parentId: null, visibility: 'private', version: 1, deletedAt: null,
    createdAt: '2026-10-18T00:00:00Z', updatedAt: '2026-10-18T00:00:00Z', payload: { title: `资料${id}`, extractedText: `正文${id}` } };
}
beforeEach(() => {
  vi.resetAllMocks(); api.list.mockResolvedValue({ items: [], total: 0 }); api.grants.mockResolvedValue({ items: [] }); api.annotations.mockResolvedValue({ items: [] });
});

describe('independent teaching-workbench integration review', () => {
  it('never attaches an older document annotation response to the newly selected document', async () => {
    const a = resource('A'); const b = resource('B'); const firstNotes = deferred<{ items: ContentDocument[] }>();
    api.list.mockImplementation(async (params: URLSearchParams) => ({ items: params.get('kind') === 'resource' ? [a, b] : [], total: 2 }));
    api.get.mockImplementation(async id => id === 'A' ? a : b);
    api.annotations.mockImplementation(id => id === 'A' ? firstNotes.promise : Promise.resolve({ items: [] }));
    render(<ContentWorkbench teacherId="teacher" students={[]} />);
    fireEvent.click(await screen.findByRole('button', { name: /^资料A/u }));
    await waitFor(() => expect(api.annotations).toHaveBeenCalledWith('A'));
    fireEvent.click(screen.getByRole('button', { name: /^资料B/u }));
    await waitFor(() => expect(within(screen.getByRole('region', { name: '教学内容详情' })).getByRole('heading', { name: /资料B/u })).toBeInTheDocument());
    await act(async () => firstNotes.resolve({ items: [{ ...a, kind: 'annotation', payload: { title: '旧备注', markdown: '仅属于A的课堂情况' } }] }));
    expect(within(screen.getByRole('region', { name: '教学内容详情' })).queryByText('仅属于A的课堂情况')).not.toBeInTheDocument();
  });

  it('does not display an earlier student analysis under a later student selection', async () => {
    const result = deferred<Record<string, unknown>>(); api.analytics.mockReturnValue(result.promise);
    render(<AssessmentPanel students={[{ id: 'a', name: '学生A' }, { id: 'b', name: '学生B' }]} exams={[]} onSaved={async () => undefined} />);
    const select = screen.getByLabelText('学生') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'a' } });
    fireEvent.click(screen.getByRole('button', { name: '查看学情统计' }));
    await waitFor(() => expect(api.analytics).toHaveBeenCalledWith('a'));
    if (!select.disabled) fireEvent.change(select, { target: { value: 'b' } });
    await act(async () => result.resolve({ history: [{ title: '仅属于学生A的考试', score: 4, fullScore: 10 }] }));
    if (select.value === 'b') expect(screen.queryByText(/仅属于学生A的考试/u)).not.toBeInTheDocument();
    else expect(select).toHaveValue('a');
  });

  it('reuses the original upload request when a committed upload loses its response', async () => {
    api.upload.mockRejectedValueOnce(new Error('网络回执丢失')).mockResolvedValueOnce(resource('saved'));
    render(<ContentWorkbench teacherId="teacher" students={[]} />);
    const file = new File(['同一份真实原件'], '原件.txt', { type: 'text/plain', lastModified: 123456 });
    await waitFor(() => expect(screen.getByLabelText('上传教学资料')).toBeEnabled());
    fireEvent.change(screen.getByLabelText('上传教学资料'), { target: { files: [file] } });
    expect(await screen.findByRole('alert')).toHaveTextContent('网络回执丢失');
    await waitFor(() => expect(screen.getByLabelText('上传教学资料')).toBeEnabled());
    fireEvent.change(screen.getByLabelText('上传教学资料'), { target: { files: [file] } });
    await waitFor(() => expect(api.upload).toHaveBeenCalledTimes(2));
    expect(api.upload.mock.calls[1][1]).toBe(api.upload.mock.calls[0][1]);
  });

  it('keeps a new editor draft when a previously closed editor finishes saving', async () => {
    const previousSave = deferred<ContentDocument>(); api.create.mockReturnValue(previousSave.promise); api.get.mockResolvedValue(resource('saved'));
    const view = render(<ContentWorkbench key="resources" teacherId="teacher" students={[]} />);
    await waitFor(() => expect(api.list).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: '新建资料' }));
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: '资源A' } });
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '资源A的正文' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    view.rerender(<ContentWorkbench key="results" section="results" teacherId="teacher" students={[]} />);
    fireEvent.click(screen.getByRole('button', { name: '练习' }));
    fireEvent.click(screen.getByRole('button', { name: '新建练习' }));
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: '练习B' } });
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '另一个尚未保存的练习正文' } });
    await act(async () => previousSave.resolve(resource('saved')));
    expect(screen.getByLabelText('标题')).toHaveValue('练习B');
    expect(screen.getByLabelText('正文')).toHaveValue('另一个尚未保存的练习正文');
  });

  it('keeps the selected document when recognition from a previously opened document finishes applying', async () => {
    const a = { ...resource('A'), payload: { ...resource('A').payload, fileName: '合成扫描件.png', parseStatus: 'needs_ocr' } };
    const b = resource('B'); const applied = deferred<ContentDocument>();
    api.list.mockImplementation(async (params: URLSearchParams) => ({ items: params.get('kind') === 'resource' ? [a, b] : [], total: 2 }));
    api.get.mockImplementation(async id => id === 'A' ? a : b);
    api.recognize.mockResolvedValue({ status: 'queued' });
    api.recognition.mockResolvedValue({ status: 'parsed', canApply: true, warnings: [], expectedVersion: 1 });
    api.applyRecognition.mockReturnValue(applied.promise);
    render(<ContentWorkbench teacherId="teacher" students={[]} />);
    fireEvent.click(await screen.findByRole('button', { name: /^资料A/u }));
    fireEvent.click(await screen.findByRole('button', { name: '识别文字／重试' }));
    fireEvent.click(await screen.findByRole('button', { name: '应用识别文字' }));
    await waitFor(() => expect(api.applyRecognition).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: /^资料B/u }));
    await waitFor(() => expect(within(screen.getByRole('region', { name: '教学内容详情' })).getByRole('heading', { name: /资料B/u })).toBeInTheDocument());
    await act(async () => applied.resolve({ ...a, version: 2, payload: { ...a.payload, extractedText: '新识别的A正文' } }));
    expect(within(screen.getByRole('region', { name: '教学内容详情' })).getByRole('heading', { name: /资料B/u })).toBeInTheDocument();
    expect(screen.queryByText('新识别的A正文')).not.toBeInTheDocument();
  });

  it('does not replace document B with a historical version of document A after a late response', async () => {
    const a = resource('A'); const b = resource('B'); const historical = deferred<ContentDocument>();
    api.list.mockImplementation(async (params: URLSearchParams) => ({ items: params.get('kind') === 'resource' ? [a, b] : [], total: 2 }));
    api.get.mockImplementation((id, version) => version ? historical.promise : Promise.resolve(id === 'A' ? a : b)); api.versions.mockResolvedValue({ items: [{ version: 1 }] });
    render(<ContentWorkbench teacherId="teacher" students={[]} />);
    fireEvent.click(await screen.findByRole('button', { name: /^资料A/u }));
    fireEvent.click(await screen.findByText('历史版本')); fireEvent.click(screen.getByRole('button', { name: '查看历史版本' }));
    fireEvent.click(await screen.findByRole('button', { name: '查看 v1' }));
    fireEvent.click(screen.getByRole('button', { name: /^资料B/u }));
    await waitFor(() => expect(within(screen.getByRole('region', { name: '教学内容详情' })).getByRole('heading', { name: '资料B' })).toBeInTheDocument());
    await act(async () => historical.resolve({ ...a, payload: { title: 'A历史版', markdown: '仅属于旧A' } }));
    expect(screen.queryByText('仅属于旧A')).not.toBeInTheDocument(); expect(within(screen.getByRole('region', { name: '教学内容详情' })).getByRole('heading', { name: '资料B' })).toBeInTheDocument();
  });

  it('retries an OCR application with its original request key after a lost response', async () => {
    const row = { ...resource('A'), payload: { ...resource('A').payload, fileName: '合成扫描件.png' } };
    api.list.mockImplementation(async (params: URLSearchParams) => ({ items: params.get('kind') === 'resource' ? [row] : [], total: 1 })); api.get.mockResolvedValue(row);
    api.recognize.mockResolvedValue({ status: 'queued' }); api.recognition.mockResolvedValue({ status: 'parsed', canApply: true, warnings: [], expectedVersion: 1 });
    api.applyRecognition.mockRejectedValueOnce(new Error('应用回执丢失')).mockResolvedValueOnce({ ...row, version: 2 });
    render(<ContentWorkbench teacherId="teacher" students={[]} />); fireEvent.click(await screen.findByRole('button', { name: /^资料A/u }));
    fireEvent.click(await screen.findByRole('button', { name: '识别文字／重试' })); fireEvent.click(await screen.findByRole('button', { name: '应用识别文字' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('应用回执丢失'); fireEvent.click(screen.getByRole('button', { name: '应用识别文字' }));
    await waitFor(() => expect(api.applyRecognition).toHaveBeenCalledTimes(2)); expect(api.applyRecognition.mock.calls[1][1]).toBe(api.applyRecognition.mock.calls[0][1]);
  });

  it.each(['student', 'owner', 'page'] as const)('discards old rows and late details when the %s list scope changes', async scope => {
    const a = resource('A'); const b = { ...resource('B'), ...(scope === 'owner' ? { teacherId: 'owner' } : {}) }; const next = deferred<{ items: ContentDocument[]; total: number }>(); const oldDetail = deferred<ContentDocument>();
    api.grants.mockResolvedValue({ items: [{ ownerTeacherId: 'owner', ownerName: '合成协作教师', status: 'active', scopes: ['resources'] }] });
    api.list.mockImplementation((params: URLSearchParams) => {
      if (params.get('kind') === 'folder') return Promise.resolve({ items: [], total: 0 });
      const changed = scope === 'student' ? params.get('studentId') === 'b' : scope === 'owner' ? params.get('ownerTeacherId') === 'owner' : params.get('page') === '2';
      return changed ? next.promise : Promise.resolve({ items: [a], total: scope === 'page' ? 30 : 1 });
    }); api.get.mockImplementation(id => id === 'A' ? oldDetail.promise : Promise.resolve(b));
    render(<ContentWorkbench teacherId="teacher" students={[{ id: 'a', name: '学生A' }, { id: 'b', name: '学生B' }]} initialStudentId={scope === 'student' ? 'a' : undefined} />);
    const oldRow = await screen.findByRole('button', { name: /^资料A/u }); fireEvent.click(oldRow); await waitFor(() => expect(api.get).toHaveBeenCalledWith('A'));
    if (scope === 'student') fireEvent.change(screen.getByLabelText('关联学生'), { target: { value: 'b' } });
    else if (scope === 'owner') fireEvent.change(await screen.findByLabelText('内容范围'), { target: { value: 'owner' } });
    else fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(screen.queryByRole('button', { name: /^资料A/u })).not.toBeInTheDocument(); fireEvent.click(oldRow); expect(api.get).toHaveBeenCalledTimes(1);
    await act(async () => next.resolve({ items: [b], total: 1 })); await act(async () => oldDetail.resolve(a)); expect(screen.queryByRole('region', { name: '教学内容详情' })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: /^资料B/u })); await waitFor(() => expect(within(screen.getByRole('region', { name: '教学内容详情' })).getByRole('heading', { name: '资料B' })).toBeInTheDocument());
  });

  it('resets the private list and editor state when its section prop changes without a parent key', async () => {
    const a = resource('A'); const oldDetail = deferred<ContentDocument>(); api.list.mockImplementation(async (params: URLSearchParams) => ({ items: params.get('kind') === 'resource' ? [a] : [], total: params.get('kind') === 'resource' ? 1 : 0 })); api.get.mockReturnValue(oldDetail.promise);
    const view = render(<ContentWorkbench section="resources" teacherId="teacher" students={[]} />); fireEvent.click(await screen.findByRole('button', { name: /^资料A/u })); await waitFor(() => expect(api.get).toHaveBeenCalledWith('A'));
    view.rerender(<ContentWorkbench section="results" teacherId="teacher" students={[]} />); await waitFor(() => expect(api.list.mock.lastCall?.[0].get('kind')).toBe('learning_report')); await act(async () => oldDetail.resolve(a));
    expect(screen.queryByText('资料A')).not.toBeInTheDocument(); expect(screen.queryByRole('region', { name: '教学内容详情' })).not.toBeInTheDocument(); expect(screen.getByRole('button', { name: '新建学情报告' })).toBeInTheDocument();
  });
});
