import { useEffect, useRef, useState } from 'react';
import { createMaterialCapture, uploadMaterial, type MaterialAsset } from '../../api/materials';
import { ApiError } from '../../api/client';
import { createTeachingConversation } from '../../api/teaching-tasks';
import './captures.css';
import { Dialog } from '../../preview/Chrome';
import { Plus } from 'lucide-react';
import { AudioRecorder } from './AudioRecorder';

interface Entry { file: File; type: 'image' | 'audio'; requestId: string; asset?: MaterialAsset }
interface Props { compact?: boolean; teacherId: string; conversationId?: string; inAssistant?: boolean; onSaved?: (conversationId?: string) => void | Promise<void>; onExcelOpen?: () => void }
export function MaterialUpload({ teacherId, conversationId, inAssistant, onSaved, compact = false, onExcelOpen }: Props) {
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<Entry[]>([]);
  const entriesRef = useRef<Entry[]>([]);
  const requestId = useRef(crypto.randomUUID());
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [awaitingReceipt, setAwaitingReceipt] = useState(false);
  const active = useRef(true);
  const lock = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const resolvedConversation = useRef(conversationId);
  useEffect(() => { active.current = true; return () => { active.current = false; controller.current?.abort(); }; }, []);
  function replace(next: Entry[]) { entriesRef.current = next; setEntries(next); }
  async function select(files: File[]) {
    if (lock.current || awaitingReceipt) return;
    lock.current = true; setBusy(true);
    const next = [...entriesRef.current]; const rejected: string[] = [];
    for (const file of files) {
      const extension = file.name.split('.').pop()?.toLowerCase();
      const type = ['jpg', 'jpeg', 'png', 'heic'].includes(extension ?? '') ? 'image'
        : ['m4a', 'mp3', 'wav'].includes(extension ?? '') ? 'audio' : null;
      if (!type || !file.size) { rejected.push(`${file.name}：文件为空或格式不支持`); continue; }
      if ((type === 'audio' && next.length > 0) || (type === 'image' && next.some(item => item.type === 'audio'))) { rejected.push(`${file.name}：一次提交一组图片或一段音频`); continue; }
      try { await file.slice(0, 512).arrayBuffer(); }
      catch { rejected.push(`${file.name}：无法读取，请重新选择`); continue; }
      next.push({ file, type, requestId: crypto.randomUUID() });
    }
    lock.current = false;
    if (!active.current) return;
    setBusy(false);
    replace(next); requestId.current = crypto.randomUUID(); setError(rejected.join('；')); setStatus('');
  }
  async function submit() {
    if (lock.current || !entriesRef.current.length) return;
    lock.current = true; setBusy(true); setError(''); controller.current = new AbortController();
    let registering = false;
    try {
      const next = entriesRef.current;
      for (const [index, entry] of next.entries()) {
        if (entry.asset) continue;
        setStatus(`正在上传第 ${index + 1} / ${next.length} 份原件…`);
        entry.asset = await uploadMaterial(entry.file, entry.type, entry.requestId, controller.current.signal);
        if (!active.current) return;
        setEntries([...next]);
      }
      if (inAssistant && !resolvedConversation.current) resolvedConversation.current = (await createTeachingConversation(teacherId)).id;
      if (!active.current) return;
      setStatus('原件已上传，正在保存材料…'); setAwaitingReceipt(true);
      registering = true;
      await createMaterialCapture({ clientRequestId: requestId.current, assetIds: next.map(entry => entry.asset!.id), text,
        ...(resolvedConversation.current ? { conversationId: resolvedConversation.current } : {}) });
      if (!active.current) return;
      replace([]); setText(''); setAwaitingReceipt(false); requestId.current = crypto.randomUUID();
      setStatus(next.some(entry => entry.type === 'audio') ? '音频材料已保存；音频识别目前暂不可用。请到待核对材料查看原件、补充文字并人工核对。' : '图片材料已保存；请到待核对材料逐张发起识别并人工核对结果。识别不会自动写入学生档案。');
      try { await onSaved?.(resolvedConversation.current); }
      catch { if (active.current) setError('材料已保存，页面暂未刷新。请打开待核对材料查看，无需重复提交。'); }
    } catch (failure) {
      if (!active.current) return;
      if (registering && !awaitingReceipt && failure instanceof ApiError
        && (failure.status === 413 || failure.status === 400 && failure.error.code === 'VALIDATION_ERROR')) {
        setAwaitingReceipt(false);
        setStatus('原件已上传，可以修改后提交。');
        requestId.current = crypto.randomUUID();
        setError(failure.status === 413 ? '这组材料的登记信息太长，请缩短说明或分组提交。' : failure.message);
      } else {
        setError(failure instanceof Error ? failure.message : '材料尚未完整提交，请重试。');
      }
    }
    finally { lock.current = false; if (active.current) setBusy(false); }
  }
  const content = <div className="material-upload-content">
      {onExcelOpen && <div className="button-row"><button type="button" className="button secondary" disabled={busy || recording || awaitingReceipt || entries.length > 0} onClick={() => { setOpen(false); requestAnimationFrame(onExcelOpen); }}>上传 Excel 表格</button></div>}
      <p>一次提交一组 JPG、PNG、HEIC 图片，或一段 M4A、MP3、WAV 音频。图片可在待核对材料中逐张发起识别，结果需人工核对且不会自动写入档案；音频识别目前暂不可用，可补充文字后人工核对。</p>
      <label>选择图片或音频<input type="file" multiple accept=".jpg,.jpeg,.png,.heic,.m4a,.mp3,.wav" disabled={busy || awaitingReceipt || recording} onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; void select(files); }} /></label>
      <AudioRecorder disabled={busy || awaitingReceipt || entries.length > 0} onActiveChange={setRecording} onRecorded={file => { void select([file]); }} />
      <ul>{entries.map(entry => <li key={entry.requestId}><span>{entry.file.name} · {entry.asset ? '原件已上传' : '待提交'}</span><button type="button" disabled={busy || awaitingReceipt} onClick={() => { replace(entriesRef.current.filter(item => item !== entry)); requestId.current = crypto.randomUUID(); }}>移除 {entry.file.name}</button></li>)}</ul>
      <label>补充说明（可选）<textarea value={text} disabled={busy || awaitingReceipt} onChange={event => setText(event.target.value)} placeholder="写明学生、材料来源或需要核对的内容" /></label>
      {awaitingReceipt && !busy && <p>尚未取得材料保存回执，请重试本次提交；原件和说明保持不变。</p>}
      <div className="button-row"><button type="button" className="button primary" disabled={busy || !entries.length} onClick={() => void submit()}>{busy ? '正在提交…' : awaitingReceipt ? '重试本次提交' : '提交材料'}</button>
        <button type="button" className="button secondary" disabled={busy || awaitingReceipt} onClick={() => { replace([]); setText(''); setError(''); setStatus(''); requestId.current = crypto.randomUUID(); }}>取消所选材料</button>
        <a href="#/captures">待核对材料</a></div>
      {status && <p role="status">{status}</p>}{error && <p role="alert">{error}</p>}
    </div>;
  return <section className={`material-upload${compact ? ' material-upload-compact' : ''}`} aria-label="提交图片或语音">
    <button type="button" className="button secondary" aria-label={onExcelOpen ? '上传图片、语音或 Excel' : '图片与语音'} title={onExcelOpen ? '上传图片、语音或 Excel' : '上传图片或语音'} onClick={() => setOpen(value => !value)} aria-expanded={open}>{compact ? <Plus size={20} aria-hidden="true" /> : '图片与语音'}</button>
    {open && (compact ? <Dialog title={onExcelOpen ? '上传图片、语音或 Excel' : '上传图片或语音'} closeDisabled={busy || recording} onClose={() => { if (!busy && !recording) setOpen(false); }}>{content}</Dialog> : content)}
  </section>;
}
