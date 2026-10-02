import { useEffect, useState } from 'react';
import { getAdminBudget, saveAdminBudget, type AdminBudgetState, type BudgetPolicy } from '../api/adminBudget';
import { AdminBudgetReconciliation } from './AdminBudgetReconciliation';
import { useAdminAuth } from '../app/admin-auth-context';

const fields = [
  ['model', '模型名称', false], ['teacherDailyTokens', '每位教师每日 Token 上限', false],
  ['platformDailyTokens', '平台每日 Token 上限', false], ['teacherDailyCostMicroCny', '每位教师每日费用上限（元）', true],
  ['platformDailyCostMicroCny', '平台每日费用上限（元）', true], ['maxInputTokens', '单次模型调用输入 Token 上限', false],
  ['maxOutputTokens', '单次模型调用输出 Token 上限', false], ['inputMicroCnyPerMillion', '供应商每百万输入 Token 价格（元，按未缓存计）', true],
  ['outputMicroCnyPerMillion', '供应商每百万输出 Token 价格（元）', true],
] as const;
const money = (micro: number) => (micro / 1_000_000).toLocaleString('zh-CN', { maximumFractionDigits: 6 });
type Form = Record<keyof BudgetPolicy, string>;
function asForm(policy: BudgetPolicy | null): Form {
  return Object.fromEntries(fields.map(([key, , currency]) => [key, policy ? String(currency ? Number(policy[key]) / 1_000_000 : policy[key]) : ''])) as Form;
}
function asPolicy(form: Form): BudgetPolicy {
  return Object.fromEntries(fields.map(([key, , currency]) => {
    const value = form[key].trim();
    if (key === 'model') return [key, value];
    if (!(currency ? /^\d+(\.\d{1,6})?$/ : /^\d+$/).test(value)) throw new Error('请填写非负整数额度，金额最多保留六位小数。');
    const [whole, decimal = ''] = value.split('.');
    const number = currency ? Number(BigInt(whole) * 1_000_000n + BigInt(decimal.padEnd(6, '0'))) : Number(value);
    if (!Number.isSafeInteger(number)) throw new Error('数值过大，请核对。');
    return [key, number];
  })) as unknown as BudgetPolicy;
}

export function AdminBudgetPanel() {
  const { role } = useAdminAuth();
  const canManage = role === 'platform_owner';
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<AdminBudgetState | null>(null);
  const [form, setForm] = useState<Form>(() => asForm(null));
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [refresh, setRefresh] = useState(0);
  async function refreshUsage() {
    try {
      const result = await getAdminBudget();
      // A settlement refresh must not discard an unsaved configuration draft
      // or silently replace the version the administrator is editing.
      setState(current => current ? { ...current, usage: result.usage } : result);
    } catch { setError('操作已保存，但最新额度暂时无法读取，请稍后重新读取。'); }
  }
  useEffect(() => {
    if (!open) return;
    let active = true; setPending(true); setError('');
    void getAdminBudget().then(result => {
      if (active) { setState(result); setForm(asForm(result.policy)); setConfirmed(false); }
    }).catch(failure => { if (active) setError(failure instanceof Error ? failure.message : '额度读取失败'); })
      .finally(() => { if (active) setPending(false); });
    return () => { active = false; };
  }, [open, refresh]);
  async function save() {
    if (!state || !confirmed || pending) return;
    setError(''); setNotice(''); setPending(true);
    try {
      const policy = asPolicy(form);
      const result = await saveAdminBudget(policy, state.policy?.version ?? 0);
      setState({ ...state, policy: { ...policy, version: result.version } }); setConfirmed(false);
      setNotice('额度已保存。新调用按此配置检查；已经预留的调用保留原计价与记录。');
      await refreshUsage();
    } catch (failure) { setError(failure instanceof Error ? failure.message : '额度未保存'); }
    finally { setPending(false); }
  }
  const usage = state?.usage;
  return <div className="page-card admin-usage-card">
    <button className="secondary-action" aria-expanded={open} onClick={() => setOpen(value => !value)}>额度与费用上限</button>
    {open && <section aria-label="额度配置">
      <p>每次模型请求开始前同时预留教师和平台额度。价格用于估算平台支出，不是教师套餐价格。未配置时暂停新调用，保存的教学资料继续可用。</p>
      {pending && <p role="status">正在处理额度…</p>}
      {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
      {usage?.configured && <p>平台今日已用及预留 {usage.heldTokens.toLocaleString('zh-CN')} Token / ¥{money(usage.heldCostMicroCny)}；剩余 {usage.remainingTokens.toLocaleString('zh-CN')} Token / ¥{money(usage.remainingCostMicroCny)}。未结算 {usage.unresolvedCalls} 次。</p>}
      {usage?.configured && usage.reconciliationRequired && <p role="alert">存在跨日未结算或超出单次上限的调用，平台暂停新调用，需核对供应商用量。</p>}
      {state && canManage && <form onSubmit={event => { event.preventDefault(); void save(); }}>
        <div className="admin-usage-controls">{fields.map(([key, label, currency]) => <label key={key}>
          {label}<input aria-label={label} value={form[key]} disabled={pending}
            inputMode={key === 'model' ? 'text' : currency ? 'decimal' : 'numeric'}
            onChange={event => { setForm(value => ({ ...value, [key]: event.target.value })); setConfirmed(false); setNotice(''); }} />
        </label>)}</div>
        <p>每日按北京时间重置。0 日额度表示停止新调用；单次上限必须大于 0。未结算调用不会因刷新、重启或跨日被当作零费用。</p>
        <label><input type="checkbox" checked={confirmed} disabled={pending} onChange={event => setConfirmed(event.target.checked)} />我已核对额度、模型与供应商价格，确认应用</label>
        <button type="submit" disabled={!confirmed || pending}>保存额度</button>
      </form>}
      <button type="button" className="secondary-action" disabled={pending} onClick={() => setRefresh(value => value + 1)}>重新读取额度</button>
      {canManage ? <AdminBudgetReconciliation onSettled={() => void refreshUsage()} /> : <p>额度和费用核对仅对平台负责人开放；当前账号可查看汇总。</p>}
    </section>}
  </div>;
}
