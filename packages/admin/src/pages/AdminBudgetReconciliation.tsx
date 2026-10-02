import { useState } from 'react';
import { getUnresolvedCalls, reconcileCall, type UnresolvedCall } from '../api/adminBudget';

export function AdminBudgetReconciliation({ onSettled }: { onSettled: () => void }) {
  const [items, setItems] = useState<UnresolvedCall[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState<UnresolvedCall | null>(null);
  const [prompt, setPrompt] = useState(''); const [completion, setCompletion] = useState(''); const [reference, setReference] = useState('');
  const [confirmed, setConfirmed] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  async function load(next?: string) {
    setBusy(true); setError('');
    try { const value = await getUnresolvedCalls(next); setItems(current => next ? [...(current ?? []), ...value.items] : value.items); setCursor(value.nextCursor); }
    catch (failure) { setError(failure instanceof Error ? failure.message : '未结算调用读取失败'); }
    finally { setBusy(false); }
  }
  function choose(call: UnresolvedCall) {
    setSelected(call); setPrompt(call.promptTokens === null ? '' : String(call.promptTokens));
    setCompletion(call.completionTokens === null ? '' : String(call.completionTokens)); setReference(''); setConfirmed(false); setError('');
  }
  async function submit() {
    if (!selected || !confirmed || busy) return;
    setError('');
    if (![prompt, completion].every(value => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)))) {
      setError('请填写从供应商凭证核实的整数用量，未知用量不能填0代替。'); return;
    }
    setBusy(true);
    try {
      await reconcileCall(selected, Number(prompt), Number(completion), reference);
      setItems(current => current?.filter(item => item.id !== selected.id) ?? null); setSelected(null); setConfirmed(false); onSettled();
    } catch (failure) { setError(failure instanceof Error ? failure.message : '核对结果未保存'); }
    finally { setBusy(false); }
  }
  return <section aria-label="用量核对">
    <h3>未结算用量</h3>
    <p>仅展示调用编号和用量，不提供教师教学内容。根据供应商账单或请求凭证核对完整输入与输出用量，含缓存输入；推理输出不重复计算。未知不能填 0。</p>
    <button type="button" disabled={busy} onClick={() => void load()}>查看未结算调用</button>
    {error && <p role="alert">{error}</p>}{items?.length === 0 && <p>没有未结算调用。</p>}
    {items && items.length > 0 && <ul>{items.map(call => <li key={call.id}>
      <span>{call.model} · 教师 {call.teacherId} · {new Date(call.createdAtTs).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })} · 已预留 {call.heldTokens} Token</span>
      <button type="button" disabled={busy} onClick={() => choose(call)}>核对 {call.id}</button>
    </li>)}</ul>}
    {cursor && <button type="button" disabled={busy} onClick={() => void load(cursor)}>查看更多调用</button>}
    {selected && <form onSubmit={event => { event.preventDefault(); void submit(); }}>
      <p>当前调用：{selected.id}。发起后十五分钟内不能人工结算，以免释放仍在处理的预留。保存后留存操作审计。</p>
      <label>已核实输入 Token<input inputMode="numeric" disabled={busy} value={prompt} onChange={event => { setPrompt(event.target.value); setConfirmed(false); }} /></label>
      <label>已核实输出 Token<input inputMode="numeric" disabled={busy} value={completion} onChange={event => { setCompletion(event.target.value); setConfirmed(false); }} /></label>
      <label>供应商凭证编号<input maxLength={300} disabled={busy} value={reference} onChange={event => { setReference(event.target.value); setConfirmed(false); }} /></label>
      <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />已核实完整用量，确认结算并保留凭证编号</label>
      <button type="submit" disabled={!confirmed || busy || reference.trim().length < 3}>确认结算</button>
      <button type="button" disabled={busy} onClick={() => setSelected(null)}>取消核对</button>
    </form>}
  </section>;
}
