import { useEffect, useId, useRef, useState } from 'react';
import { ArrowUpRight, ChevronDown, Copy, Download, FileText, LibraryBig } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { apiDownloadBlob, apiRequest } from '../../api/client';
import type { AgentTurnDto, AssistantArtifact } from '../../api/conversations';
import { contentApi } from '../teaching-content/api';
import './assistant-execution.css';

type ArtifactEntry = { item: AssistantArtifact; key: string };

function artifactEntries(turns: AgentTurnDto[]): ArtifactEntry[] {
  const saved = new Map<string, ArtifactEntry>();
  for (const turn of turns) {
    if (turn.kind !== 'tool' || turn.status !== 'success' || !turn.artifact) continue;
    const item = turn.artifact;
    const key = `${item.kind}:${item.id}`;
    saved.delete(key);
    saved.set(key, { item, key });
  }
  return [...saved.values()].reverse();
}

function hrefFor(item: AssistantArtifact): string {
  const id = encodeURIComponent(item.id);
  if (item.kind === 'document') return `#/results?documentId=${id}&version=${item.version}`;
  return `#/feedback?feedbackId=${id}${item.studentId ? `&studentId=${encodeURIComponent(item.studentId)}` : ''}`;
}

function saveDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function readFeedback(teacherId: string, id: string) {
  return apiRequest<{ title: string; content: string }>(`/feedback/${encodeURIComponent(id)}`, { method: 'GET', teacherId });
}

export function AssistantArtifacts({ teacherId, turns }: { teacherId: string; turns: AgentTurnDto[] }) {
  const artifacts = artifactEntries(turns);
  const [manualOpen, setOpen] = useState<boolean>();
  const open = manualOpen ?? artifacts.length > 0;
  const [notice, setNotice] = useState<{ message: string; error?: boolean }>();
  const [busy, setBusy] = useState(false);
  const [deleted, setDeleted] = useState<Record<string, boolean>>({});
  const actionLock = useRef(false);
  const listId = useId();
  const documentIds = artifacts.filter(({ item }) => item.kind === 'document').map(({ item }) => item.id).join('\u0000');
  useEffect(() => {
    let cancelled = false;
    setDeleted({});
    if (documentIds) void Promise.all(documentIds.split('\u0000').map(async id => {
      try { return [id, Boolean((await contentApi.get(id)).deletedAt)] as const; }
      catch { return [id, false] as const; }
    })).then(entries => { if (!cancelled) setDeleted(Object.fromEntries(entries)); });
    return () => { cancelled = true; };
  }, [teacherId, documentIds]);

  async function act(item: AssistantArtifact, action: 'copy' | 'download') {
    if (actionLock.current) return;
    actionLock.current = true;
    setBusy(true);
    setNotice(undefined);
    try {
      if (item.kind === 'feedback') {
        const feedback = await readFeedback(teacherId, item.id);
        if (!feedback.content?.trim()) throw new Error('反馈正文为空');
        if (action === 'copy') await navigator.clipboard.writeText(feedback.content);
        else saveDownload(new Blob([feedback.content], { type: 'text/plain;charset=utf-8' }), `${feedback.title}.txt`);
      } else if (action === 'copy') {
        const document = await contentApi.get(item.id, item.version);
        if (typeof document.payload.markdown !== 'string' || !document.payload.markdown.trim()) throw new Error('成果正文为空');
        await navigator.clipboard.writeText(document.payload.markdown);
      } else {
        const current = await contentApi.get(item.id);
        if (current.deletedAt) {
          setDeleted(previous => ({ ...previous, [item.id]: true }));
          throw new Error('该成果在回收站，请先恢复后下载。');
        }
        const format = item.hasPresentation ? 'pptx' : 'docx';
        const { blob } = await apiDownloadBlob(`/teaching-content/documents/${encodeURIComponent(item.id)}/download?format=${format}&version=${item.version}`);
        saveDownload(blob, `${item.title}.${format}`);
      }
      setNotice({ message: action === 'copy' ? '已复制正文' : '下载已开始' });
    } catch (error) {
      setNotice({ message: error instanceof Error && error.message === '该成果在回收站，请先恢复后下载。' ? error.message : action === 'copy' ? '暂未复制，可打开产物后重试。' : '下载未完成，请打开产物核对后重试。', error: true });
    } finally {
      setBusy(false);
      actionLock.current = false;
    }
  }

  return <aside className="assistant-artifacts" aria-label="本次对话产物" data-open={open}>
    <div className="assistant-artifact-heading">
      <h2><LibraryBig size={16} aria-hidden="true" /> 产物 <span>{artifacts.length || ''}</span></h2>
      <button type="button" className="assistant-artifact-toggle" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}>
        <LibraryBig size={16} aria-hidden="true" />产物 {artifacts.length || ''}<ChevronDown size={14} aria-hidden="true" />
      </button>
    </div>
    <div className="assistant-artifact-body" id={listId}>
      {!artifacts.length && <p className="assistant-artifact-empty">本次对话保存的内容会出现在这里。</p>}
      <ul>{artifacts.map(({ key, item }) => <li key={key}>
        <FileText size={17} aria-hidden="true" />
        <div>
          <a className="assistant-artifact-title" href={hrefFor(item)}>{item.title}<ArrowUpRight size={13} aria-hidden="true" /></a>
          {item.kind === 'document' && deleted[item.id] && <p>已移入回收站，可查看和复制历史版本；恢复后可下载。</p>}
          <div className="assistant-artifact-actions">
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { void act(item, 'copy'); }}><Copy size={13} />复制</Button>
            <Button type="button" variant="ghost" size="sm" disabled={busy || item.kind === 'document' && deleted[item.id]} onClick={() => { void act(item, 'download'); }}><Download size={13} />{item.kind === 'document' && item.hasPresentation ? 'PPT' : '下载'}</Button>
          </div>
        </div>
      </li>)}</ul>
      {notice && <p className="assistant-artifact-notice" role={notice.error ? 'alert' : 'status'}>{notice.message}</p>}
    </div>
  </aside>;
}
