import { useEffect, useState } from 'react';
import { useAuth } from '../app/teacher-context';
import { getTeacherBudget, type BudgetSnapshot } from '../api/ai-budget';
const money = (micro: number) => (micro / 1_000_000).toLocaleString('zh-CN', { maximumFractionDigits: 6 });

export function TeacherBudget() {
  const { teacherId } = useAuth();
  const [value, setValue] = useState<BudgetSnapshot | null>(null);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true; setValue(null); setError('');
    if (!teacherId) return;
    void (async () => {
      try { const result = await getTeacherBudget(teacherId); if (active) setValue(result); }
      catch { if (active) setError('额度暂时无法读取，已保存资料仍可使用。'); }
    })();
    return () => { active = false; };
  }, [teacherId, refresh]);
  if (!teacherId) return null;
  return <section aria-label="今日 AI 额度">
    <h3>今日 AI 额度</h3>
    {error ? <p role="status">{error}</p> : !value ? <p role="status">正在读取额度…</p>
      : !value.configured ? <p>平台尚未公布并配置 AI 额度，新调用暂不可用。已有教学资料可继续查看与编辑。</p> : <>
        <p>本日上限 {value.tokenLimit.toLocaleString('zh-CN')} Token，已用及预留 {value.heldTokens.toLocaleString('zh-CN')}，剩余 {value.remainingTokens.toLocaleString('zh-CN')}。</p>
        <p>平台承担的本日 AI 费用上限 ¥{money(value.costLimitMicroCny)}，已用及预留 ¥{money(value.heldCostMicroCny)}，剩余 ¥{money(value.remainingCostMicroCny)}。</p>
        <p>费用按平台配置的供应商计价估算，预留包括正在处理和结果未核实的调用；这不是向您收取的账单。</p>
        {value.unresolvedCalls > 0 && <p>有 {value.unresolvedCalls} 次调用尚待结算，相关额度继续保留。</p>}
        {value.reconciliationRequired ? <p role="status">平台正在核对未结算用量，暂不开始新的 AI 调用。核对完成后恢复，已保存资料不受影响。</p>
          : <p>下一计费日开始于 {new Date(value.resetsAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}；待核对调用继续占用额度。剩余额度不足时会停止新请求。</p>}
      </>}
    <button className="button secondary" onClick={() => setRefresh(current => current + 1)}>刷新额度</button>
  </section>;
}
