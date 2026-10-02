import type { FeedbackCategory, FeedbackPriority, FeedbackStatus } from '../api/adminFeedback';

export const STATUS_OPTIONS: FeedbackStatus[] = ['new', 'triaged', 'in_progress', 'done', 'archived'];
export const PRIORITY_OPTIONS: FeedbackPriority[] = ['low', 'normal', 'high', 'urgent'];
export const CATEGORY_OPTIONS: FeedbackCategory[] = [
  'feature',
  'improvement',
  'bug_report',
  'ux',
  'performance',
  'privacy',
  'other',
];

/** 状态流转方向（new → triaged → in_progress → done）；archived 为终态不展示流转按钮。 */
export const FLOW_ORDER: FeedbackStatus[] = ['new', 'triaged', 'in_progress', 'done'];

export const statusLabels: Record<FeedbackStatus, string> = {
  new: '待处理',
  triaged: '评估中',
  in_progress: '已排期',
  done: '已完成',
  archived: '已关闭',
};

export const priorityLabels: Record<FeedbackPriority, string> = {
  low: '低',
  normal: '普通',
  high: '高',
  urgent: '紧急',
};

export const categoryLabels: Record<FeedbackCategory, string> = {
  feature: '功能',
  improvement: '改进',
  bug_report: '缺陷',
  ux: '体验',
  performance: '性能',
  privacy: '隐私',
  other: '其他',
};
