import { useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, Save } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { MarkdownContent } from '../assistant/TurnContent';
import { contentApi, type ContentDocument, type ContentKind } from './api';
import { QuestionEditor, readQuestions, type QuestionDraft } from './QuestionEditor';
import type { ContentStudent } from './ContentWorkbench';

export function ContentEditor({ row, kind, studentId, parentId, students, folders = [], onSaved, onCancel }: {
  row?: ContentDocument; kind: ContentKind; studentId: string; parentId: string; students: ContentStudent[];
  folders?: ContentDocument[]; onSaved: (row: ContentDocument) => Promise<void>; onCancel: () => void;
}) {
  const [title, setTitle] = useState(row?.payload.title || '');
  const [subject, setSubject] = useState(String(row?.payload.subject || ''));
  const [grade, setGrade] = useState(String(row?.payload.grade || ''));
  const [school, setSchool] = useState(String(row?.payload.school || ''));
  const [tags, setTags] = useState(Array.isArray(row?.payload.tags) ? row.payload.tags.join('、') : '');
  const [student, setStudent] = useState(row?.studentId || studentId);
  const [shared, setShared] = useState(row?.visibility === 'shared');
  const [directory, setDirectory] = useState(row ? row.parentId || '' : parentId);
  const [text, setText] = useState(String(row?.payload.markdown || row?.payload.extractedText || ''));
  const [mode, setMode] = useState<'write' | 'preview'>('write');
  const [questions, setQuestions] = useState<QuestionDraft[]>(() => readQuestions(row?.payload.questions).map(q => ({ id: q.id, fullScore: String(q.fullScore), type: q.type, knowledge: q.knowledgePoints.join('、') })));
  const [error, setError] = useState(''); const [notice, setNotice] = useState(''); const [busy, setBusy] = useState(false);
  const request = useRef<{ fingerprint: string; id: string } | null>(null);
  const committed = useRef<ContentDocument | null>(null);
  const actualKind = row?.kind || kind;
  const label = actualKind === 'exam' ? '试卷' : actualKind === 'folder' ? '文件夹' : actualKind === 'resource' ? '资料' : actualKind === 'learning_report' ? '学情报告' : '练习';
  const save = async (event: FormEvent) => {
    event.preventDefault(); if (busy) return; setBusy(true); setError(''); setNotice('');
    try {
      if (actualKind !== 'exam' && actualKind !== 'folder' && !text.trim()) throw new Error('请填写正文后保存。');
      const payload: Record<string, unknown> = { ...row?.payload, title: title.trim(), subject, grade, school, tags: tags.split(/[、,，]/u).map(t => t.trim()).filter(Boolean), markdown: text };
      if (actualKind === 'resource') payload.extractedText = text;
      if (actualKind === 'exam') {
        if (!questions.length || questions.some(q => !q.id.trim() || !q.fullScore.trim() || !Number.isFinite(Number(q.fullScore)) || Number(q.fullScore) <= 0)) throw new Error('请至少添加一道题，并填写题号和大于0的满分。');
        if (new Set(questions.map(q => q.id.trim())).size !== questions.length) throw new Error('题号不能重复，请核对题目表格。');
        payload.questions = questions.map(q => ({ id: q.id.trim(), label: q.id.trim(), fullScore: Number(q.fullScore), type: q.type.trim() || '其他', knowledgePoints: q.knowledge.split(/[、,，;；]/u).map(s => s.trim()).filter(Boolean) }));
      }
      const body = { payload, studentId: student || undefined, parentId: directory || null, visibility: shared ? 'shared' : 'private' };
      const fingerprint = JSON.stringify(body);
      if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, id: crypto.randomUUID() };
      let saved = committed.current;
      if (!saved) {
        saved = row ? await contentApi.update(row.id, { ...body, requestId: request.current.id, expectedVersion: row.version }) : await contentApi.create({ ...body, requestId: request.current.id, kind: actualKind });
        committed.current = saved;
      }
      const readback = await contentApi.get(saved.id);
      if (readback.id !== saved.id || readback.version < saved.version) throw new Error('已保存，但尚未读回最新版本。请重试读取，无需再次提交。');
      await onSaved(readback);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '保存失败，编辑内容已保留');
      if (committed.current) setNotice('内容已保存，正在等待回读；再次点击只会读取结果。');
    } finally { setBusy(false); }
  };
  const locked = busy || Boolean(committed.current);
  return <form className="content-editor" aria-label={`${row ? '编辑' : '新建'}${label}`} onSubmit={save}>
    <div className="content-editor-heading"><Button type="button" variant="ghost" onClick={onCancel} disabled={busy}><ArrowLeft />返回列表</Button><h2>{row ? '编辑' : '新建'}{label}</h2><Button type="submit" disabled={busy}><Save />{busy ? '正在保存…' : committed.current ? '重新读取保存结果' : '保存'}</Button></div>
    {error && <p role="alert" className="content-message error">{error}</p>}{notice && <p role="status" className="content-message">{notice}</p>}
    <div className="content-editor-layout"><div className="content-editor-main">
      <label>标题<input required maxLength={200} value={title} disabled={locked} onChange={event => setTitle(event.target.value)} placeholder={`${label}名称`} /></label>
      {actualKind === 'exam' ? <QuestionEditor value={questions} onChange={setQuestions} disabled={locked} /> : actualKind !== 'folder' && <><div className="content-editor-toolbar"><h3>正文</h3><div role="group" aria-label="正文编辑模式"><Button type="button" variant="ghost" aria-pressed={mode === 'write'} disabled={busy} onClick={() => setMode('write')}>编写</Button><Button type="button" variant="ghost" aria-pressed={mode === 'preview'} disabled={busy} onClick={() => setMode('preview')}>预览</Button></div></div>
        {mode === 'write' ? <label><span className="sr-only">正文</span><textarea rows={16} required value={text} disabled={locked} onChange={event => setText(event.target.value)} placeholder="在这里编辑正文，公式可使用 LaTeX。" /></label> : <section className="content-editor-body-preview content-reading" aria-label="未保存正文预览">{text.trim() ? <MarkdownContent content={text} collapseDuplicates={false} /> : <p className="content-empty-inline">填写正文后可在这里预览，预览不会保存。</p>}</section>}
        <details className="content-format-help"><summary>格式帮助</summary><p>使用 **文字** 表示重点，使用 $F=ma$ 编写行内公式；表格可按 Markdown 格式粘贴。预览只展示当前内容，点击保存后才会入库。</p></details></>}
    </div><aside className="content-editor-meta" aria-label="内容信息"><h3>内容信息</h3>
      <label>学科<input value={subject} disabled={locked} onChange={event => setSubject(event.target.value)} /></label>
      <label>年级/册别<input value={grade} disabled={locked} onChange={event => setGrade(event.target.value)} /></label>
      <label>学校<input value={school} disabled={locked} onChange={event => setSchool(event.target.value)} /></label>
      <label>标签<input value={tags} disabled={locked} onChange={event => setTags(event.target.value)} placeholder="用顿号分隔" /></label>
      <label>关联学生<select value={student} disabled={locked || Boolean(row)} onChange={event => setStudent(event.target.value)}><option value="">不关联</option>{students.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label>所在文件夹<select value={directory} disabled={locked} onChange={event => setDirectory(event.target.value)}><option value="">根目录</option>{folders.filter(item => item.id !== row?.id).map(item => <option key={item.id} value={item.id}>{item.payload.title}</option>)}</select></label>
      <label className="content-checkbox"><input type="checkbox" checked={shared} disabled={locked} onChange={event => setShared(event.target.checked)} /><span>允许已授权助教查看<small>仍按授权范围和学生名单控制。</small></span></label>
    </aside></div>
  </form>;
}
