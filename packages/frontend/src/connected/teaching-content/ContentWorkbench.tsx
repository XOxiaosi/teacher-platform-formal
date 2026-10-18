import { useCallback, useEffect, useRef, useState } from 'react';
import { contentApi, downloadContent, type ContentDocument, type ContentKind } from './api';
import { ContentEditor } from './ContentEditor';
import { AssessmentPanel } from './AssessmentPanel';
import { CollaborationPanel } from './CollaborationPanel';
import { RecognitionControls } from './RecognitionControls';
import './content-workbench.css';
import { MarkdownContent } from '../assistant/TurnContent';

export interface ContentStudent { id: string; name: string; grade?: string }
const tabs = [['resource', '资料库'], ['learning_report', '学情报告'], ['exercise', '每日练习'], ['exam', '试卷与答题'], ['collaboration', '协作'], ['trash', '回收站']] as const;
export function ContentWorkbench({ students, teacherId, externalUrl }: { students: ContentStudent[]; teacherId: string; externalUrl?: string }) {
  const [tab, setTab] = useState<string>('resource');
  const [query, setQuery] = useState('');
  const [studentId, setStudentId] = useState('');
  const [rows, setRows] = useState<ContentDocument[]>([]);
  const [selected, setSelected] = useState<ContentDocument | null>(null);
  const [editing, setEditing] = useState<ContentDocument | 'new' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [folder, setFolder] = useState('');
  const [folders, setFolders] = useState<ContentDocument[]>([]);
  const [owner, setOwner] = useState('');
  const [sharedOwners, setSharedOwners] = useState<Array<{ id: string; label: string; scopes: string[] }>>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [notes, setNotes] = useState<ContentDocument[]>([]);
  const [note, setNote] = useState('');
  const [versions, setVersions] = useState<Array<{ version: number }>>([]);
  const currentRequest = useRef(0);
  const detailRequest = useRef(0);
  const uploadRequests = useRef(new Map<string, string>());
  const editSession = useRef(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; currentRequest.current += 1; detailRequest.current += 1; }; }, []);
  useEffect(() => { let cancelled = false; void contentApi.grants().then(data => {
    const grants = (data as { items?: Array<{ ownerTeacherId: string; ownerEmail?: string; ownerName?: string; status: string; scopes?: string[] }> }).items || [];
    if (!cancelled) setSharedOwners(grants.filter(g => g.status === 'active' && g.ownerTeacherId !== teacherId).map(g => ({ id: g.ownerTeacherId, label: g.ownerName || g.ownerEmail || '协作教师', scopes: g.scopes || [] })));
  }).catch(() => { /* Library use remains available when no delegation exists. */ }); return () => { cancelled = true; }; }, [teacherId]);
  const load = useCallback(async () => {
    const request = ++currentRequest.current;
    if (tab === 'collaboration') return;
    setBusy(true); setError('');
    try {
      const params = new URLSearchParams();
      if (tab === 'trash') params.set('deleted', 'true'); else params.set('kind', tab);
      if (studentId) params.set('studentId', studentId);
      if (query.trim()) params.set('query', query.trim());
      if (folder && tab === 'resource') params.set('parentId', folder);
      if (owner) params.set('ownerTeacherId', owner);
      params.set('page', String(page)); params.set('pageSize', '25');
      const readFolders = async () => {
        const items: ContentDocument[] = []; let directoryPage = 1;
        do { const result = await contentApi.list(new URLSearchParams({ kind: 'folder', page: String(directoryPage++), pageSize: '100', ...(owner ? { ownerTeacherId: owner } : {}) }));
          items.push(...result.items); if (!result.items.length || !Number.isFinite(result.total) || items.length >= result.total) return items;
        } while (directoryPage <= 100);
        return items;
      };
      const [result, dirs] = await Promise.all([contentApi.list(params), readFolders()]);
      if (request !== currentRequest.current || !mounted.current) return;
      setRows(result.items); setTotal(result.total ?? result.items.length); setFolders(dirs);
    } catch (failure) { if (request === currentRequest.current && mounted.current) setError(failure instanceof Error ? failure.message : '读取失败，请重试'); }
    finally { if (request === currentRequest.current && mounted.current) setBusy(false); }
  }, [tab, studentId, query, folder, owner, page]);
  useEffect(() => { void load(); }, [load]);
  const act = async (operation: () => Promise<unknown>, text: string) => {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try { await operation(); if (text) setNotice(text); await load(); }
    catch (failure) { await load(); setError(failure instanceof Error ? failure.message : '操作未完成，请核对后重试'); }
    finally { setBusy(false); }
  };
  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    const list = Array.from(files);
    await act(async () => {
      for (const file of list) {
        const signature = `${file.name}:${file.size}:${file.lastModified}:${studentId}:${folder}`;
        const requestId = uploadRequests.current.get(signature) || crypto.randomUUID();
        uploadRequests.current.set(signature, requestId);
        await contentApi.upload(file, requestId, studentId || undefined, folder || undefined);
      }
    }, `已保存 ${list.length} 份原件。解析范围与未识别提示可在详情查看。`);
  };
  const open = async (row: ContentDocument) => {
    const request = ++detailRequest.current;
    setError(''); setSelected(null); setNotes([]); setNote(''); setVersions([]);
    try { const [document, annotations] = await Promise.all([contentApi.get(row.id), contentApi.annotations(row.id)]);
      if (!mounted.current || request !== detailRequest.current) return;
      setSelected(document); setNotes(annotations.items);
    }
    catch (failure) { if (mounted.current && request === detailRequest.current) setError(failure instanceof Error ? failure.message : '无法打开'); }
  };
  const clearDetail = () => { detailRequest.current += 1; setSelected(null); setNotes([]); setVersions([]); };
  const beginEdit = (row: ContentDocument | 'new') => { editSession.current += 1; setEditing(row); clearDetail(); };
  const navigate = (next: string) => { editSession.current += 1; clearDetail(); setTab(next); setPage(1); setEditing(null); setNotice(''); };
  const session = editSession.current;
  const selection = detailRequest.current;
  const content = selected;
  return <div className="teaching-content-workbench">
    <nav aria-label="教学内容分类">{tabs.map(([key, title]) => <button type="button" key={key} aria-current={tab === key ? 'page' : undefined} onClick={() => navigate(key)}>{title}</button>)}</nav>
    <p className="content-help">可在原教学助手直接要求分析学情或出练习；保存的成果会出现在这里。所有生成内容均需教师核对后使用。</p>
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {tab === 'collaboration' ? <CollaborationPanel teacherId={teacherId} students={students} /> : <>
      <div className="content-controls">
        {sharedOwners.length > 0 && <label>资料范围<select value={owner} onChange={event => { navigate(tab); setOwner(event.target.value); setStudentId(''); setFolder(''); }}><option value="">我的资料</option>{sharedOwners.map(row => <option key={row.id} value={row.id}>{row.label} 的授权资料</option>)}</select></label>}
        <label>搜索<input value={query} onChange={event => { setQuery(event.target.value); setPage(1); }} placeholder="标题、标签、学校、年级或正文" /></label>
        {!owner && <label>关联学生<select value={studentId} onChange={event => { setStudentId(event.target.value); setPage(1); }}><option value="">全部学生</option>{students.map(student => <option key={student.id} value={student.id}>{student.name}</option>)}</select></label>}
        {tab === 'resource' && <label>文件夹<select value={folder} onChange={event => { setFolder(event.target.value); setPage(1); }}><option value="">全部文件夹</option>{folders.map(row => <option key={row.id} value={row.id}>{row.payload.title}</option>)}</select></label>}
        <button type="button" onClick={() => void load()} disabled={busy}>刷新</button>
        {tab !== 'trash' && !owner && <button type="button" onClick={() => beginEdit('new')}>新建{tab === 'exam' ? '试卷' : tab === 'resource' ? '资料' : '成果'}</button>}
        {tab === 'resource' && !owner && <><label className="content-file">上传文件<input aria-label="上传教学资料" disabled={busy} type="file" multiple accept=".pdf,.docx,.pptx,.txt,.md,.csv,.png,.jpg,.jpeg,.webp" onChange={event => { void upload(event.target.files); event.target.value = ''; }} /></label><button type="button" onClick={() => {
          const title = window.prompt('新文件夹名称');
          if (title?.trim()) void act(() => contentApi.create({ requestId: crypto.randomUUID(), kind: 'folder', payload: { title: title.trim() }, parentId: folder || undefined }), '文件夹已保存');
        }}>新建文件夹</button>{externalUrl && <a href={externalUrl}>独立资料库</a>}</>}
      </div>
      {busy && <p role="status">正在读取或保存…</p>}
      {tab === 'resource' && folders.length > 0 && !editing && <details><summary>管理文件夹（{folders.length}）</summary>{folders.map(row => <div key={row.id} className="content-controls"><button type="button" onClick={() => { setFolder(row.id); setPage(1); }}>{row.payload.title}</button>{!owner && <><button type="button" onClick={() => beginEdit(row)}>重命名／移动</button><button type="button" disabled={busy} onClick={() => void act(() => contentApi.remove(row), '空文件夹已移入回收站')}>删除文件夹</button></>}</div>)}</details>}
      {editing && <ContentEditor key={session} row={editing === 'new' ? undefined : editing} kind={editing === 'new' ? tab as ContentKind : editing.kind} studentId={studentId} parentId={folder} students={students} folders={folders} onCancel={() => { editSession.current += 1; setEditing(null); }} onSaved={async saved => { if (!mounted.current || session !== editSession.current) return; setEditing(null); setSelected(saved); setNotice('已保存并回读'); await load(); }} />}
      {!editing && <div className="content-document-list">{rows.length ? rows.map(row => <div className="content-document-row" key={row.id}><button type="button" onClick={() => void open(row)}><strong>{row.payload.title}</strong><span>{[row.payload.subject, row.payload.grade, row.payload.school].filter(Boolean).join(' · ')} · v{row.version} · {new Date(row.updatedAt).toLocaleDateString('zh-CN')}</span></button>{row.deletedAt ? <button type="button" disabled={busy} onClick={() => void act(() => contentApi.restore(row), '已恢复')}>恢复</button> : row.teacherId === teacherId && <button type="button" disabled={busy} onClick={() => void act(() => contentApi.remove(row), '已移入回收站，24小时内可恢复')}>移入回收站</button>}</div>) : !busy && <p>还没有相关内容。</p>}</div>}
      {!editing && total > 25 && <div className="content-controls"><button type="button" disabled={busy || page <= 1} onClick={() => setPage(page - 1)}>上一页</button><span>第 {page} 页 · 共 {total} 条</span><button type="button" disabled={busy || page * 25 >= total} onClick={() => setPage(page + 1)}>下一页</button></div>}
      {content && !editing && <section className="content-preview" aria-label="教学内容详情"><div className="content-controls"><h3>{content.payload.title} · v{content.version}</h3><button type="button" onClick={clearDetail}>关闭详情</button>{content.teacherId === teacherId && !content.deletedAt && content.version === rows.find(row => row.id === content.id)?.version && <button type="button" onClick={() => beginEdit(content)}>编辑</button>}{['md', 'docx', 'pdf'].map(format => <button key={format} type="button" onClick={() => void act(() => downloadContent(content, format as 'md' | 'docx' | 'pdf'), '下载已开始')}>下载 {format.toUpperCase()}</button>)}{Boolean(content.payload.fileName) && <button type="button" onClick={() => void act(() => downloadContent(content, 'original'), '原件下载已开始')}>下载原件</button>}<button type="button" onClick={() => void act(() => navigator.clipboard.writeText(content.payload.markdown || String(content.payload.extractedText || '')), '正文已复制')}>复制正文</button></div>
        {Array.isArray(content.payload.warnings) && content.payload.warnings.map((warning, index) => <p key={index} role="note">{String(warning)}</p>)}
        {content.payload.parseStatus === 'needs_ocr' && <p>该文件尚未识别到正文，需要补充可读文字或完成图片识别后再用于生成。</p>}
        <MarkdownContent content={content.payload.markdown || String(content.payload.extractedText || content.payload.description || '')} collapseDuplicates={false} />
        {content.teacherId === teacherId && !content.deletedAt && Boolean(content.payload.fileName) && <RecognitionControls key={content.id} document={content} onApplied={saved => { if (!mounted.current || selection !== detailRequest.current) return; setSelected(saved); void load(); }} />}
        {content.teacherId === teacherId && <><button type="button" onClick={() => void act(async () => { const data = await contentApi.versions(content.id); setVersions((data as { items: Array<{ version: number }> }).items || []); }, '')}>查看历史版本</button>{versions.map(version => <button type="button" key={version.version} onClick={() => void act(async () => { setSelected(await contentApi.get(content.id, version.version)); }, '')}>查看 v{version.version}</button>)}</>}
        <h4>协作备注</h4>{notes.map(row => <p key={row.id}>{row.payload.markdown}</p>)}{!content.deletedAt && (content.teacherId === teacherId || sharedOwners.find(row => row.id === content.teacherId)?.scopes.includes('annotations')) && <><label>添加备注<textarea rows={2} value={note} onChange={event => setNote(event.target.value)} /></label><button type="button" disabled={busy || !note.trim()} onClick={() => void act(async () => { await contentApi.annotate(content.id, note, crypto.randomUUID()); setNote(''); setNotes((await contentApi.annotations(content.id)).items); }, '备注已保存')}>保存备注</button></>}
      </section>}
      {tab === 'exam' && !owner && <AssessmentPanel students={students} exams={rows} onSaved={load} />}
    </>}
  </div>;
}
