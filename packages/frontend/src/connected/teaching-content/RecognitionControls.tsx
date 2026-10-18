import { useRef, useState } from 'react';
import { contentApi, type ContentDocument } from './api';

export function RecognitionControls({ document, onApplied }: { document: ContentDocument; onApplied: (row: ContentDocument) => void }) {
  const [busy, setBusy] = useState(false);
  const [canApply, setCanApply] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const requestId = useRef(crypto.randomUUID());
  async function recognize(start: boolean) {
    setBusy(true); setError('');
    try {
      if (start) await contentApi.recognize(document.id);
      const result = await contentApi.recognition(document.id);
      setCanApply(result.canApply);
      const status = result.status === 'parsed' ? '识别完成，应用后将保存为新版本。' : result.status === 'pending' ? '仍有页面正在识别，请稍后检查。' : result.status === 'not_started' ? '尚未开始识别。' : '识别未完成，可重试；原件已保留。';
      setMessage([status, ...result.warnings].join(' '));
    } catch (failure) { setError(failure instanceof Error ? failure.message : '识别未完成，请重试'); }
    finally { setBusy(false); }
  }
  async function apply() {
    setBusy(true); setError('');
    try { onApplied(await contentApi.applyRecognition(document, requestId.current)); setCanApply(false); setMessage('识别文字已保存，请对照原件核对。'); }
    catch (failure) { setError(failure instanceof Error ? failure.message : '保存失败，原文已保留'); }
    finally { setBusy(false); }
  }
  return <div className="content-recognition"><p>扫描件和图片可使用现有识别额度提取文字，最多 5 页；识别结果需核对。</p>
    <button type="button" disabled={busy} onClick={() => void recognize(true)}>识别文字／重试</button>{' '}
    <button type="button" disabled={busy} onClick={() => void recognize(false)}>检查识别进度</button>{' '}
    {canApply && <button type="button" disabled={busy} onClick={() => void apply()}>应用识别文字</button>}
    {message && <p role="status">{message}</p>}{error && <p role="alert">{error}</p>}
  </div>;
}
