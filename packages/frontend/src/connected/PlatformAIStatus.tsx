import type { TeachingRuntimeAvailability } from '../api/teaching-tasks';
import { Card, CardContent } from '@/components/ui/card';
import { TeacherUsage } from './TeacherUsage';

/** Teacher-facing, read-only projection of the existing runtime capability response. */
export function PlatformAIStatus({ availability, checkState, onRefresh }: {
  availability: TeachingRuntimeAvailability;
  checkState: 'checking' | 'ready' | 'error';
  onRefresh: () => void;
}) {
  const label = checkState === 'checking' ? '正在查询服务状态'
    : checkState === 'error' ? '无法获取服务状态'
      : availability === 'available' ? '教学 AI 已启用' : availability === 'test_only' ? '教学 AI 暂未启用' : '服务暂不可用';
  return <div className="settings-stack"><Card className="white-card settings-form"><CardContent>
    <div className="settings-card-heading"><h2>DeepSeek 服务</h2></div>
    <p>由平台统一提供 DeepSeek，教师无需购买或填写 API Key。</p>
    <p role="status" aria-label="教学 AI 服务状态">{label}</p>
    <p>{checkState === 'checking' ? '正在向平台查询，查询完成后显示结果。' : checkState === 'error' ? '平台状态查询失败，暂不能判断 DeepSeek 是否可用。学生档案、课表和人工记录仍可使用。' : availability === 'available' ? '教学助手可用于已支持的教学工作，操作是否完成请查看实际保存结果。' : '平台当前未提供教学 AI 能力。学生档案、课表和人工记录仍可使用。'}</p>
    <button type="button" className="button secondary" onClick={onRefresh} disabled={checkState === 'checking'}>重新检查</button>
  </CardContent></Card><TeacherUsage /></div>;
}
