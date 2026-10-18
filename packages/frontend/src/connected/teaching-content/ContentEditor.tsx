import { useRef, useState, type FormEvent } from 'react';
import { contentApi, type ContentDocument, type ContentKind } from './api';
import type { ContentStudent } from './ContentWorkbench';

export function ContentEditor({ row, kind, studentId, parentId, students, folders = [], onSaved, onCancel }: {
  row?: ContentDocument; kind: ContentKind; studentId: string; parentId: string; students: ContentStudent[];
  folders?: ContentDocument[];
  onSaved: (row: ContentDocument) => Promise<void>; onCancel: () => void;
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
  const [questions, setQuestions] = useState(Array.isArray(row?.payload.questions) ? row.payload.questions.map((question: { id: string; fullScore: number; type: string; knowledgePoints: string[] }) => [question.id, question.fullScore, question.type, question.knowledgePoints.join('、')].join(',')).join('\n') : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const requestId = useRef(crypto.randomUUID());
  const save = async (event: FormEvent) => {
    event.preventDefault(); if (busy) return; setBusy(true); setError('');
    try {
      const actualKind = row?.kind || kind;
      const payload: Record<string, unknown> = { ...row?.payload, title: title.trim(), subject, grade, school, tags: tags.split(/[、,，]/u).map(t => t.trim()).filter(Boolean), markdown: text };
      if (actualKind === 'resource') payload.extractedText = text;
      if (actualKind === 'exam') payload.questions = questions.trim().split('\n').map(line => {
        const [id, full, type, ...knowledge] = line.split(/[,，\t]/u).map(value => value.trim());
        const fullScore = Number(full);
        if (!id || !Number.isFinite(fullScore) || fullScore <= 0) throw new Error('每题请填写题号和大于0的满分');
        return { id, label: id, fullScore, type: type || '其他', knowledgePoints: knowledge.join('、').split(/[、;；]/u).filter(Boolean) };
      });
      const body = { requestId: requestId.current, payload, studentId: student || undefined, parentId: directory || null, visibility: shared ? 'shared' : 'private' };
      const saved = row ? await contentApi.update(row.id, { ...body, expectedVersion: row.version }) : await contentApi.create({ ...body, kind: actualKind });
      await onSaved(saved);
    } catch (failure) { setError(failure instanceof Error ? failure.message : '保存失败，编辑内容已保留'); }
    finally { setBusy(false); }
  };
  return <form className="content-editor" onSubmit={save}>
    <h3>{row ? '编辑' : '新建'}{kind === 'exam' ? '试卷' : '教学内容'}</h3>
    {error && <p role="alert">{error}</p>}
    <div className="content-controls"><label>标题<input required maxLength={200} value={title} onChange={event => setTitle(event.target.value)} /></label><label>学科<input value={subject} onChange={event => setSubject(event.target.value)} /></label><label>年级/册别<input value={grade} onChange={event => setGrade(event.target.value)} /></label><label>学校<input value={school} onChange={event => setSchool(event.target.value)} /></label><label>标签<input value={tags} onChange={event => setTags(event.target.value)} placeholder="用顿号分隔" /></label><label>关联学生<select value={student} disabled={Boolean(row)} onChange={event => setStudent(event.target.value)}><option value="">不关联</option>{students.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label></div>
    <label>所在文件夹<select value={directory} onChange={event => setDirectory(event.target.value)}><option value="">根目录</option>{folders.filter(item => item.id !== row?.id).map(item => <option key={item.id} value={item.id}>{item.payload.title}</option>)}</select></label>
    {kind === 'exam' ? <label>题目清单<textarea required rows={7} value={questions} onChange={event => setQuestions(event.target.value)} placeholder={'每行：题号,满分,题型,知识点\n1,5,选择题,欧姆定律\n2,10,计算题,电功率、串联电路'} /></label> : kind !== 'folder' && <label>正文<textarea rows={12} required value={text} onChange={event => setText(event.target.value)} placeholder="粘贴教学内容，或在教学助手生成后到这里查看和编辑" /></label>}
    <label><input type="checkbox" checked={shared} onChange={event => setShared(event.target.checked)} />允许已授权助教在相应权限范围查看（不会公开到互联网）</label>
    <div className="content-controls"><button type="submit" disabled={busy}>{busy ? '正在保存…' : '保存'}</button><button type="button" onClick={onCancel} disabled={busy}>取消</button></div>
  </form>;
}
