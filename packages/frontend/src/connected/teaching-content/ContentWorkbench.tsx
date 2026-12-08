import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, FilePlus2, FolderOpen, FolderPlus, Plus, RefreshCw, Search, SlidersHorizontal, Trash2, Upload } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { contentApi, type ContentDocument, type ContentKind } from './api';
import { ContentEditor } from './ContentEditor';
import { AssessmentPanel } from './AssessmentPanel';
import { ContentDetail } from './ContentDetail';
import { I2Inbox } from './I2Inbox';
import './content-workbench.css';

export interface ContentStudent { id: string; name: string; grade?: string }
export type ContentSection = 'resources' | 'assessments' | 'results';
export interface ContentWorkbenchProps { students: ContentStudent[]; teacherId: string; externalUrl?: string; section?: ContentSection; initialStudentId?: string; initialDocumentId?: string; initialDocumentVersion?: number }
export function ContentWorkbench(props: ContentWorkbenchProps) {
  return <ContentWorkbenchPanel key={`${props.teacherId}:${props.section || 'resources'}:${props.initialStudentId || ''}:${props.initialDocumentId || ''}:${props.initialDocumentVersion || ''}`} {...props} />;
}
function ContentWorkbenchPanel({ students, teacherId, externalUrl, section = 'resources', initialStudentId = '', initialDocumentId, initialDocumentVersion }: ContentWorkbenchProps) {
  const [tab, setTab] = useState<string>(section === 'assessments' ? 'exam' : section === 'results' ? 'learning_report' : 'resource');
  const [query, setQuery] = useState(''); const [studentId, setStudentId] = useState(initialStudentId);
  const [rows, setRows] = useState<ContentDocument[]>([]); const [selected, setSelected] = useState<ContentDocument | null>(null);
  const [editing, setEditing] = useState<ContentDocument | 'new' | null>(null);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [folder, setFolder] = useState(''); const [folders, setFolders] = useState<ContentDocument[]>([]);
  const [owner, setOwner] = useState(''); const [sharedOwners, setSharedOwners] = useState<Array<{ id: string; label: string; scopes: string[] }>>([]);
  const [page, setPage] = useState(1); const [total, setTotal] = useState(0); const [notes, setNotes] = useState<ContentDocument[]>([]);
  const [filterRevision, setFilterRevision] = useState(0);
  const [folderTitle, setFolderTitle] = useState(''); const [creatingFolder, setCreatingFolder] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false); const detailPane = useRef<HTMLDivElement>(null); const libraryPane = useRef<HTMLElement>(null);
  const currentRequest = useRef(0); const detailRequest = useRef(0); const uploadRequests = useRef(new Map<string, string>()); const folderRequest = useRef<{ title: string; parent: string; id: string } | null>(null);
  const editSession = useRef(0); const mounted = useRef(true); const mutation = useRef(false);
  const mutationRequests = useRef(new Map<string, string>());
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; currentRequest.current += 1; detailRequest.current += 1; }; }, []);
  useEffect(() => { if (selected && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 700px)').matches) detailPane.current?.scrollIntoView?.({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }, [selected?.id]);
  useEffect(() => { let cancelled = false; void contentApi.grants().then(data => {
    const grants = (data as { items?: Array<{ ownerTeacherId: string; ownerEmail?: string; ownerName?: string; status: string; scopes?: string[] }> }).items || [];
    if (!cancelled) setSharedOwners(grants.filter(g => g.status === 'active' && g.ownerTeacherId !== teacherId).map(g => ({ id: g.ownerTeacherId, label: g.ownerName || g.ownerEmail || '协作教师', scopes: g.scopes || [] })));
  }).catch(() => { /* Own content remains usable without collaboration. */ }); return () => { cancelled = true; }; }, [teacherId]);
  const load = useCallback(async () => {
    const request = ++currentRequest.current; setRows([]); setBusy(true); setError('');
    try {
      const params = new URLSearchParams(); if (tab === 'trash') params.set('deleted', 'true'); else params.set('kind', tab);
      if (studentId && tab !== 'exam') params.set('studentId', studentId); if (query.trim()) params.set('query', query.trim());
      if (folder && tab === 'resource') params.set('parentId', folder); if (owner) params.set('ownerTeacherId', owner);
      params.set('page', String(page)); params.set('pageSize', '25');
      const readFolders = async () => {
        if (section !== 'resources') return [];
        const items: ContentDocument[] = []; let directoryPage = 1;
        do { const result = await contentApi.list(new URLSearchParams({ kind: 'folder', page: String(directoryPage++), pageSize: '100', ...(owner ? { ownerTeacherId: owner } : {}) }));
          items.push(...result.items); if (!result.items.length || !Number.isFinite(result.total) || items.length >= result.total) return items;
        } while (directoryPage <= 100); return items;
      };
      const [result, dirs] = await Promise.all([contentApi.list(params), readFolders()]);
      if (request !== currentRequest.current || !mounted.current) return;
      setRows(result.items); setTotal(result.total ?? result.items.length); setFolders(dirs);
    } catch (failure) { if (request === currentRequest.current && mounted.current) setError(failure instanceof Error ? failure.message : '读取失败，请重试'); }
    finally { if (request === currentRequest.current && mounted.current) setBusy(false); }
  }, [tab, studentId, query, folder, owner, page, section, filterRevision]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (section !== 'results' || !initialDocumentId) return;
    const request = ++detailRequest.current;
    void (async () => {
      try {
        const document = await contentApi.get(initialDocumentId, initialDocumentVersion);
        if (document.kind !== 'learning_report' && document.kind !== 'exercise' || document.deletedAt) throw new Error('找不到可查看的教学成果');
        const annotations = await contentApi.annotations(document.id).catch(() => null);
        if (!mounted.current || request !== detailRequest.current) return;
        setSelected(document); setTab(document.kind); setNotes(annotations?.items ?? []);
      } catch (failure) {
        if (mounted.current && request === detailRequest.current) setError(failure instanceof Error ? failure.message : '无法打开教学成果');
      }
    })();
  }, [section, initialDocumentId, initialDocumentVersion]);
  const clearDetail = () => { detailRequest.current += 1; setSelected(null); setNotes([]); };
  const backToList = () => { clearDetail(); requestAnimationFrame(() => libraryPane.current?.scrollIntoView?.({ block: 'start', behavior: 'auto' })); };
  const changeFilter = (change: () => void) => { if (mutation.current) return; currentRequest.current += 1; setRows([]); setTotal(0); clearDetail(); setPage(1); change(); setFilterRevision(value => value + 1); };
  const act = async (operation: () => Promise<unknown>, message: string) => {
    if (busy || mutation.current) return; mutation.current = true; setBusy(true); setError(''); setNotice('');
    try { await operation(); if (mounted.current) { setNotice(message); await load(); } }
    catch (failure) { if (mounted.current) { await load(); setError(failure instanceof Error ? failure.message : '操作未完成，请核对后重试'); } }
    finally { mutation.current = false; if (mounted.current) setBusy(false); }
  };
  const upload = async (files: FileList | null) => {
    if (!files?.length) return; const list = Array.from(files);
    await act(async () => { for (const file of list) { const signature = `${file.name}:${file.size}:${file.lastModified}:${studentId}:${folder}`;
      const requestId = uploadRequests.current.get(signature) || crypto.randomUUID(); uploadRequests.current.set(signature, requestId);
      await contentApi.upload(file, requestId, studentId || undefined, folder || undefined);
    } }, `已保存 ${list.length} 份原件。可在详情核对解析结果。`);
  };
  const open = async (row: ContentDocument) => {
    if (busy || mutation.current || !rows.some(item => item.id === row.id && item.teacherId === row.teacherId && item.version === row.version)) return;
    const list = currentRequest.current;
    const request = ++detailRequest.current; setError(''); setSelected(null); setNotes([]);
    try { const [document, annotations] = await Promise.all([contentApi.get(row.id), contentApi.annotations(row.id)]);
      if (!mounted.current || request !== detailRequest.current || list !== currentRequest.current) return; setSelected(document); setNotes(annotations.items);
    } catch (failure) { if (mounted.current && request === detailRequest.current && list === currentRequest.current) setError(failure instanceof Error ? failure.message : '无法打开'); }
  };
  const beginEdit = (row: ContentDocument | 'new') => { editSession.current += 1; setEditing(row); setNotice(''); clearDetail(); };
  const navigate = (next: string) => { if (mutation.current) return; currentRequest.current += 1; setRows([]); setTotal(0); editSession.current += 1; clearDetail(); if (next === 'trash') setOwner(''); setTab(next); setPage(1); setEditing(null); setNotice(''); setFilterRevision(value => value + 1); };
  const remove = (row: ContentDocument, restore = false) => { const scope = detailRequest.current; const key = `${restore ? 'restore' : 'remove'}:${row.id}:${row.version}`; const requestId = mutationRequests.current.get(key) || crypto.randomUUID(); mutationRequests.current.set(key, requestId); void act(async () => { await (restore ? contentApi.restore(row, requestId) : contentApi.remove(row, requestId)); if (mounted.current && scope === detailRequest.current && selected?.id === row.id) clearDetail(); }, restore ? '已恢复' : '已移入回收站，24小时内可恢复'); };
  const session = editSession.current; const selection = detailRequest.current;
  const title = tab === 'exam' ? '试卷' : tab === 'learning_report' ? '学情报告' : tab === 'exercise' ? '练习' : '资料';
  const scope = section === 'resources' ? 'resources' : section === 'results' ? 'artifacts' : 'assessments';
  const accessibleOwners = sharedOwners.filter(row => row.scopes.includes(scope));
  const embeddedAssessment = section === 'assessments' && selected?.kind === 'exam' && selected.teacherId === teacherId;
  const localExams = rows.filter(row => row.payload.frozen !== true);
  const assessment = section === 'assessments' && !owner && selected?.payload.frozen !== true ? <AssessmentPanel key={selected?.id || 'no-exam'} students={students} exams={selected && !localExams.some(row => row.id === selected.id) ? [selected, ...localExams] : localExams} selectedExamId={selected?.id || ''} initialStudentId={studentId} onSaved={load} /> : null;
  return <div className="teaching-content-workbench" data-section={section} data-kind={tab} data-reading={Boolean(selected)}>
    {section === 'assessments' && !owner && <I2Inbox teacherId={teacherId} onRegistered={() => { void load(); }} />}
    {!editing && <><div className="content-workbench-heading"><div>{section === 'resources' ? <nav aria-label="资料视图"><button type="button" disabled={mutation.current} aria-current={tab === 'resource' ? 'page' : undefined} onClick={() => navigate('resource')}><FolderOpen />资料</button><button type="button" disabled={mutation.current} aria-current={tab === 'trash' ? 'page' : undefined} onClick={() => navigate('trash')}><Trash2 />回收站</button></nav> : section === 'results' ? <nav aria-label="成果类型">{[['learning_report', '学情报告'], ['exercise', '练习']].map(([key, label]) => <button type="button" key={key} disabled={mutation.current} aria-current={tab === key ? 'page' : undefined} onClick={() => navigate(key)}>{label}</button>)}</nav> : <h2>试卷管理</h2>}<p className="content-help">{tab === 'trash' ? '删除内容保留24小时，可在到期前恢复。' : section === 'resources' ? '整理教材、讲义和课堂资料，打开内容核对正文与原件。' : section === 'results' ? '教学助手保存的报告和练习集中在此，使用前请核对。' : '建立题目与分值，再录入学生得分，查看学情变化。'}</p></div>
      {!owner && tab !== 'trash' && <div className="content-primary-actions">{section === 'resources' ? <><Button type="button" variant="outline" onClick={() => beginEdit('new')}><FilePlus2 />新建资料</Button><label className={`content-upload-button ${busy ? 'is-disabled' : ''}`}><Upload aria-hidden="true" />上传文件<input aria-label="上传教学资料" disabled={busy} type="file" multiple accept=".pdf,.docx,.pptx,.txt,.md,.csv,.png,.jpg,.jpeg,.webp" onChange={event => { void upload(event.target.files); event.target.value = ''; }} /></label></> : <Button type="button" onClick={() => beginEdit('new')}><Plus />新建{title}</Button>}</div>}</div>
      <div className="content-filters"><label className="content-search"><span>搜索{title}</span><div><Search aria-hidden="true" /><input value={query} disabled={mutation.current} onChange={event => changeFilter(() => setQuery(event.target.value))} placeholder="标题、标签或正文" /></div></label>
        <Button type="button" variant="outline" className="content-mobile-filter-toggle" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(old => !old)}><SlidersHorizontal />筛选</Button><div className="content-secondary-filters" data-open={filtersOpen}>
        {tab !== 'trash' && accessibleOwners.length > 0 && <label>内容范围<select value={owner} disabled={mutation.current} onChange={event => changeFilter(() => { setOwner(event.target.value); setStudentId(''); setFolder(''); })}><option value="">我的内容</option>{accessibleOwners.map(row => <option key={row.id} value={row.id}>{row.label} 的授权内容</option>)}</select></label>}
        {!owner && section !== 'assessments' && <label>关联学生<select value={studentId} disabled={mutation.current} onChange={event => changeFilter(() => setStudentId(event.target.value))}><option value="">全部学生</option>{students.map(student => <option key={student.id} value={student.id}>{student.name}</option>)}</select></label>}
        {section === 'resources' && tab !== 'trash' && <label>文件夹<select value={folder} disabled={mutation.current} onChange={event => changeFilter(() => setFolder(event.target.value))}><option value="">全部文件夹</option>{folders.map(row => <option key={row.id} value={row.id}>{row.payload.title}</option>)}</select></label>}
        <Button type="button" variant="ghost" disabled={busy} onClick={() => void load()}><RefreshCw className={busy ? 'content-spinning' : ''} />刷新</Button></div></div></>}
    {error && <p role="alert" className="content-message error">{error}</p>}{notice && <p role="status" className="content-inline-status">{notice}</p>}
    {editing ? <ContentEditor key={session} row={editing === 'new' ? undefined : editing} kind={editing === 'new' ? tab as ContentKind : editing.kind} studentId={studentId} parentId={folder} students={students} folders={folders} onCancel={() => { editSession.current += 1; setEditing(null); }} onSaved={async saved => { if (!mounted.current || session !== editSession.current) return; setEditing(null); setSelected(saved); setNotice(`已保存 · 版本${saved.version}`); await load(); }} /> : <div className={`content-browser-layout ${selected ? 'has-selection' : ''}`}>
      <aside ref={libraryPane} className="content-library-pane" aria-label={`${title}列表`}>
        {section === 'resources' && tab !== 'trash' && <div className="content-folders"><div className="content-section-heading"><span>文件夹管理</span>{!owner && <Button type="button" variant="ghost" size="icon" aria-label="新建文件夹" onClick={() => setCreatingFolder(old => !old)}><FolderPlus /></Button>}</div>
          {creatingFolder && !owner && <form className="content-folder-create" onSubmit={event => { event.preventDefault(); const name = folderTitle.trim(); if (!name) return; if (folderRequest.current?.title !== name || folderRequest.current.parent !== folder) folderRequest.current = { title: name, parent: folder, id: crypto.randomUUID() }; void act(async () => { const saved = await contentApi.create({ requestId: folderRequest.current!.id, kind: 'folder', payload: { title: name }, parentId: folder || undefined }); await contentApi.get(saved.id); if (mounted.current) { setCreatingFolder(false); setFolderTitle(''); } }, '文件夹已保存并回读'); }}><label>文件夹名称<input required value={folderTitle} disabled={busy} onChange={event => setFolderTitle(event.target.value)} /></label><Button type="submit" variant="outline" disabled={busy || !folderTitle.trim()}>创建</Button></form>}
          {folders.length > 0 && <details><summary>管理文件夹（{folders.length}）</summary>{folders.map(row => <div key={row.id} className="content-folder-row"><button type="button" onClick={() => changeFilter(() => setFolder(row.id))}>{row.payload.title}</button>{!owner && <><Button type="button" variant="ghost" onClick={() => beginEdit(row)}>重命名／移动</Button><Button type="button" variant="ghost" disabled={busy} onClick={() => remove(row)}>删除文件夹</Button></>}</div>)}</details>}</div>}
        <div className="content-list-heading"><span>{busy ? '正在读取…' : `共 ${total} 条${tab === 'trash' ? '内容' : title}`}</span>{externalUrl && section === 'resources' && <a href={externalUrl}>打开独立资料库</a>}</div>
        <div className="content-document-list">{rows.length ? rows.map(row => <article className={`content-document-row ${selected?.id === row.id ? 'is-selected' : ''}`} key={row.id}><button type="button" aria-pressed={selected?.id === row.id} onClick={() => void open(row)}><strong>{row.payload.title}</strong><span>{[row.payload.subject, row.payload.grade, row.payload.school].filter(Boolean).join(' · ') || '未设置分类'}</span><small>v{row.version} · {new Date(row.updatedAt).toLocaleDateString('zh-CN')}</small></button>{row.deletedAt ? <Button type="button" variant="ghost" disabled={busy} onClick={() => remove(row, true)}>恢复</Button> : row.teacherId === teacherId && row.payload.frozen !== true && <Button type="button" variant="ghost" size="icon" aria-label={`将${row.payload.title}移入回收站`} disabled={busy} onClick={() => remove(row)}><Trash2 /></Button>}</article>) : !busy && <div className="content-empty"><FolderOpen /><h3>暂无{tab === 'trash' ? '已删除内容' : title}</h3><p>{query || studentId || folder ? '试试调整搜索或筛选条件。' : section === 'resources' ? '上传第一份教学资料，或新建文字资料。' : section === 'assessments' ? '先新建试卷，添加题目与分值。' : '可在教学助手生成并保存，也可在此新建。'}</p></div>}</div>
        {total > 25 && <div className="content-pagination"><Button type="button" variant="outline" disabled={busy || page <= 1} onClick={() => changeFilter(() => setPage(page - 1))}>上一页</Button><span>第 {page} 页</span><Button type="button" variant="outline" disabled={busy || page * 25 >= total} onClick={() => changeFilter(() => setPage(page + 1))}>下一页</Button></div>}
      </aside><div ref={detailPane} className="content-detail-pane">{selected ? <><Button type="button" variant="ghost" className="content-mobile-back" onClick={backToList}><ArrowLeft />返回列表</Button><ContentDetail key={selected.id} document={selected} notes={notes} teacherId={teacherId} currentVersion={rows.find(row => row.id === selected.id)?.version ?? selected.headVersion ?? selected.version} canAnnotate={selected.teacherId === teacherId || Boolean(sharedOwners.find(row => row.id === selected.teacherId)?.scopes.includes('annotations'))} onClose={backToList} onEdit={() => beginEdit(selected)} onUpdated={saved => { if (!mounted.current || selection !== detailRequest.current) return; setSelected(saved); void load(); }}>{embeddedAssessment ? assessment : null}</ContentDetail></> : section !== 'assessments' && <div className="content-detail-placeholder"><FolderOpen /><h2>选择一份{tab === 'trash' ? '内容' : title}</h2><p>从列表打开，查看正文与版本信息。</p></div>}
        {!embeddedAssessment && assessment}
      </div></div>}
  </div>;
}
