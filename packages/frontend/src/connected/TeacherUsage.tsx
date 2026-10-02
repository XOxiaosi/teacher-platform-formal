import { useEffect, useState } from 'react';
import { useAuth } from '../app/teacher-context';
import { getUsageSummary } from '../api/providerConfigs';
import type { UsageSummary } from '../api/types';
import { Card, CardContent } from '@/components/ui/card';
import { TeacherBudget } from './TeacherBudget';

export function TeacherUsage() {
  const { teacherId } = useAuth();
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [error, setError] = useState('');
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    let active = true;
    setSummary(null); setError('');
    if (!teacherId) return;
    const to = new Date(); const from = new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000);
    void getUsageSummary(teacherId, from.toISOString(), to.toISOString()).then((result) => {
      if (active) setSummary(result);
    }).catch(() => { if (active) setError('暂时无法读取用量，请稍后重试。'); });
    return () => { active = false; };
  }, [teacherId, generation]);
  if (!teacherId) return null;
  const quality = summary?.quality;
  const unverified = (quality?.unknownRequests ?? 0) + (quality?.unclassifiedRequests ?? 0);
  return <Card className="white-card settings-form"><CardContent>
    <h2>近 30 天 AI 用量</h2>
    {error ? <p role="alert">{error}</p> : !summary ? <p role="status">正在读取用量…</p> : <>
      <p>请求记录 {summary.totals.requests.toLocaleString('zh-CN')} 次，已记录用量 {summary.totals.totalTokens.toLocaleString('zh-CN')} Token。</p>
      <p>Token 是模型处理文字的计量单位，不能直接当作费用。</p>
      {!quality && <p>这段统计的来源尚未核对，不能据此判断实际费用。</p>}
      {quality && <p>模型已报告 {quality.reportedRequests} 次，估算 {quality.estimatedRequests} 次，尚待核实 {unverified} 次。</p>}
      {unverified > 0 && <p role="status">部分请求的用量尚未确认，当前数字可能不完整；没有返回用量不代表没有产生费用。</p>}
      {quality && quality.failedRequests + quality.cancelledRequests + quality.unsettledRequests > 0 && <p>失败 {quality.failedRequests} 次、已取消 {quality.cancelledRequests} 次、结果待核对 {quality.unsettledRequests} 次。这些请求仍可能产生用量。</p>}
    </>}
    <button className="button secondary" onClick={() => setGeneration(value => value + 1)}>刷新用量</button>
    <TeacherBudget />
  </CardContent></Card>;
}
