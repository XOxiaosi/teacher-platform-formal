import type { ConfirmationTurnDto } from '../../api/conversations';

export interface ConfirmationDestination {
  href: string;
  label: string;
}

interface ConfirmationActionDefinition {
  label: string;
  destination?: (turn: ConfirmationTurnDto) => ConfirmationDestination | undefined;
}

const schedules = (label = '查看课表') => () => ({ href: '#/schedules', label });
const students = (label = '查看学生与出勤') => () => ({ href: '#/students', label });
const student = (label: string) => (turn: ConfirmationTurnDto) => {
  if (turn.target.type !== 'Student' || !turn.target.id.trim()) return undefined;
  return { href: `#/students/${encodeURIComponent(turn.target.id)}`, label };
};

const confirmationActions: Record<string, ConfirmationActionDefinition> = {
  'assistant.intent': { label: '本次执行意图' },
  'assistant.batch': { label: '本次教学安排' },
  'students.intake': { label: '学生与课程完整安排', destination: () => ({ href: '#/students', label: '查看学生与课时' }) },
  'students.create': { label: '登记学生', destination: students() },
  'feedback.draft.create': { label: '生成家长反馈草稿', destination: () => ({ href: '#/feedback', label: '查看家长反馈草稿' }) },
  'scheduling.complete': { label: '完成课程', destination: schedules('核对出勤与课时') },
  'lessons.correctStatus': { label: '更正出勤状态', destination: schedules('核对出勤与课时') },
  'scheduling.cancel': { label: '取消课程', destination: schedules() },
  'lessons.updateStatus': { label: '更新课程状态', destination: schedules() },
  'students.updateStatus': { label: '修改学生状态', destination: student('查看学生资料') },
  'students.updateProfile': { label: '修改学生资料', destination: student('查看学生资料') },
  'scheduling.reschedule': { label: '调整课程时间', destination: schedules() },
  'lessons.updateRecord': { label: '修订教学记录', destination: students('查看教学记录') },
  'payments.update': { label: '更正缴费', destination: () => ({ href: '#/finance', label: '查看缴费' }) },
  'memos.update': { label: '修改待办', destination: () => ({ href: '#/today', label: '查看待办' }) },
  'memos.updateStatus': { label: '更新待办状态', destination: () => ({ href: '#/today', label: '查看待办' }) },
  'feedback.updateContent': { label: '修改家长反馈', destination: () => ({ href: '#/feedback', label: '查看家长反馈' }) },
  'feedback.updateStatus': { label: '更新反馈状态', destination: () => ({ href: '#/feedback', label: '查看家长反馈' }) },
  'payments.create': { label: '登记缴费', destination: student('查看学生账本') },
  'students.records.capture': { label: '记录学生情况', destination: student('查看学生记录') },
  'scheduling.create': { label: '安排课程', destination: schedules() },
  'memos.create': { label: '添加待办', destination: () => ({ href: '#/today', label: '查看待办' }) },
  'lessons.backfillComplete': { label: '补录完课并扣课', destination: student('查看学生账本') },
  'lessons.backfillGroupComplete': { label: '补录共同历史课并扣课', destination: students() },
  'lessons.backfillMemberZero': { label: '建档并补录零扣课出勤', destination: students() },
  'scheduling.rule.setEnabled': { label: '启用或暂停重复排课', destination: schedules() },
  'scheduling.rule.replaceFrom': { label: '替换后续重复安排', destination: schedules() },
  'scheduling.rule.endFrom': { label: '结束后续重复安排', destination: schedules() },
  'scheduling.restore': { label: '恢复已取消课程', destination: schedules() },
  'teacher.preferences.update': { label: '更新教学偏好', destination: () => ({ href: '#/settings/studio', label: '查看教学偏好' }) },
  'materials.candidate.update': { label: '处理材料候选', destination: () => ({ href: '#/captures', label: '查看待核对材料' }) },
  'communications.create': { label: '记录家长沟通', destination: student('查看家长沟通记录') },
};

function actionDefinition(actionName: string): ConfirmationActionDefinition | undefined {
  return Object.hasOwn(confirmationActions, actionName) ? confirmationActions[actionName] : undefined;
}

export function isConfirmableActionName(actionName: string): boolean {
  return actionDefinition(actionName) !== undefined;
}

export function confirmationActionLabel(actionName: string): string {
  return actionDefinition(actionName)?.label ?? '无法识别的变更';
}

export function confirmationDestination(turn: ConfirmationTurnDto): ConfirmationDestination | undefined {
  return actionDefinition(turn.actionName)?.destination?.(turn);
}

export function isConfirmationEligible(turn: ConfirmationTurnDto, status: ConfirmationTurnDto['status']): boolean {
  const expiresAt = Date.parse(turn.expiresAt);
  return isConfirmableActionName(turn.actionName)
    && status === 'pending'
    && Boolean(turn.actionToken)
    && Number.isFinite(expiresAt)
    && expiresAt > Date.now();
}
