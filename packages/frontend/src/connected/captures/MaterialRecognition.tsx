import { useCallback, useEffect, useRef, useState } from 'react';
import { getMaterialRecognition, startMaterialRecognition, type MaterialRecognitionState } from '../../api/materials';
import './captures.css';

interface Props { assetId: string; label: string }
const POLL_INTERVAL_MS = 1800;

function statusLabel(status: MaterialRecognitionState['ocrStatus']): string {
  switch (status) {
    case 'none': return '未开始';
    case 'pending': return '识别处理中';
    case 'completed': return '识别成功';
    case 'failed': return '识别失败';
  }
}

function retentionMessage(status: MaterialRecognitionState['originalRetentionStatus']): string | null {
  switch (status) {
    case 'available': return null;
    case 'deleted': return '原件已删除，不能再发起新的识别。仍可查看已保存的识别结果。';
    case 'deleting': return '原件正在清理，暂不能发起新的识别。仍可查看已保存的识别结果。';
    case 'staging': return '原件当前不可读取，暂不能发起新的识别。';
  }
}

export function MaterialRecognition({ assetId, label }: Props) {
  const [state, setState] = useState<MaterialRecognitionState | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const mounted = useRef(false);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    setError('');
    try {
      const next = await getMaterialRecognition(assetId);
      if (mounted.current) setState(next);
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : '识别状态读取失败，请重试。');
    } finally {
      if (mounted.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [assetId]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => { mounted.current = false; };
  }, [refresh]);

  useEffect(() => {
    if (state?.ocrStatus !== 'pending') return;
    let cancelled = false;
    const poll = async () => {
      await refresh();
      if (!cancelled) timer = window.setTimeout(() => { void poll(); }, POLL_INTERVAL_MS);
    };
    let timer = window.setTimeout(() => { void poll(); }, POLL_INTERVAL_MS);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [state?.ocrStatus, refresh]);

  async function start() {
    if (!state || state.originalRetentionStatus !== 'available' || !['none', 'failed'].includes(state.ocrStatus) || submitting) return;
    setSubmitting(true);
    setError('');
    setNotice('');
    try {
      await startMaterialRecognition(assetId);
      if (mounted.current) setState(current => current ? { ...current, ocrStatus: 'pending', ocrText: null, ocrConfidence: null } : current);
      await refresh();
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : '未能提交识别，请重试。');
    } finally {
      if (mounted.current) setSubmitting(false);
    }
  }

  async function copyText() {
    if (!state?.ocrText) return;
    setNotice('');
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(state.ocrText);
      setNotice('识别文字已复制；请粘贴到下方拟保存内容，修改并核对后再确认。');
    } catch {
      setNotice('自动复制不可用；请选中上方文字手动复制，再粘贴、修改并核对。');
    }
  }

  const canSubmit = state?.originalRetentionStatus === 'available' && (state.ocrStatus === 'none' || state.ocrStatus === 'failed');
  return <article className="capture-candidate material-recognition" aria-label={'图片文字识别：' + label}>
    <h3>{label}文字识别</h3>
    {loading && !state && <p role="status">正在读取识别状态…</p>}
    {state && <>
      <p role="status">{statusLabel(state.ocrStatus)}</p>
      {retentionMessage(state.originalRetentionStatus) && <p>{retentionMessage(state.originalRetentionStatus)}</p>}
      {state.ocrStatus === 'pending' && <p>识别仍在处理中；此页面会重新读取保存的状态。</p>}
      {state.ocrStatus === 'failed' && <p>本次识别没有完成。可查看原件并重试；不会自动重复提交。</p>}
      {state.ocrStatus === 'completed' && !state.ocrText?.trim() && <p>没有提取到可读文字。请查看原件并手工补充。</p>}
      {state.ocrText && <div>
        <p>识别结果仅供教师核对，不是已确认内容，也不会自动写入学生档案。可复制到下方拟保存内容，修改并核对后再由你保存。</p>
        <pre className="capture-raw" aria-label={label + '识别结果'}>{state.ocrText}</pre>
        <button type="button" className="button secondary" onClick={() => void copyText()}>复制识别文字</button>
      </div>}
      <div className="button-row">
        {canSubmit && <button type="button" className="button secondary" disabled={submitting || refreshing} onClick={() => void start()}>{submitting ? '正在提交识别…' : state.ocrStatus === 'failed' ? '重试识别' : '识别这张图片'}</button>}
        {state.ocrStatus === 'pending' && <button type="button" className="button secondary" disabled={refreshing} onClick={() => void refresh()}>{refreshing ? '正在刷新…' : '刷新识别状态'}</button>}
      </div>
    </>}
    {!state && !loading && <button type="button" className="button secondary" disabled={refreshing} onClick={() => void refresh()}>{refreshing ? '正在读取…' : '重新读取识别状态'}</button>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </article>;
}
