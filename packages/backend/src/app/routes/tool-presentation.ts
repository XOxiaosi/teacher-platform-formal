export type ToolSideEffect = 'read' | 'create' | 'update' | 'destructive';

export interface ToolPresentation {
  displayName: string;
  sideEffect: ToolSideEffect;
}

const PRESENTATIONS: Record<string, ToolPresentation> = {
  'confirmation.result': { displayName: '确认操作结果', sideEffect: 'read' },
  'students.get': { displayName: '查询学生详情', sideEffect: 'read' },
  'students.list': { displayName: '查询学生列表', sideEffect: 'read' },
  'scheduling.list': { displayName: '查询日程', sideEffect: 'read' },
  'lessons.list': { displayName: '查询课程记录', sideEffect: 'read' },
  'payments.list': { displayName: '查询缴费记录', sideEffect: 'read' },
  'memos.list': { displayName: '查询备忘', sideEffect: 'read' },
  'feedback.list': { displayName: '查询家长反馈', sideEffect: 'read' },
  'feedback.context': { displayName: '查询反馈依据', sideEffect: 'read' },
  'students.records.list': { displayName: '查询学生记录', sideEffect: 'read' },
  'students.ledger': { displayName: '查询课时流水', sideEffect: 'read' },
  'students.create': { displayName: '创建学生', sideEffect: 'create' },
  'students.create.prepare': { displayName: '准备登记学生', sideEffect: 'create' },
  'scheduling.create': { displayName: '创建日程', sideEffect: 'create' },
  'payments.create': { displayName: '创建缴费记录', sideEffect: 'create' },
  'memos.create': { displayName: '创建备忘', sideEffect: 'create' },
  'feedback.create': { displayName: '创建家长反馈', sideEffect: 'create' },
  'feedback.draft.create': { displayName: '保存家长反馈草稿', sideEffect: 'create' },
  'feedback.draft.create.prepare': { displayName: '准备家长反馈草稿', sideEffect: 'create' },
  'students.updateProfile.prepare': { displayName: '准备修改学生资料', sideEffect: 'create' },
  'students.updateStatus.prepare': { displayName: '准备修改学生状态', sideEffect: 'create' },
  'scheduling.reschedule.prepare': { displayName: '准备课程改期', sideEffect: 'create' },
  'scheduling.cancel.prepare': { displayName: '准备取消课程', sideEffect: 'create' },
  'lessons.updateRecord.prepare': { displayName: '准备修订课次记录', sideEffect: 'create' },
  'payments.create.prepare': { displayName: '准备登记缴费', sideEffect: 'create' },
  'payments.update.prepare': { displayName: '准备更正缴费', sideEffect: 'create' },
  'students.records.capture.prepare': { displayName: '准备学生教学记录', sideEffect: 'create' },
  'memos.update.prepare': { displayName: '准备修改备忘', sideEffect: 'create' },
  'memos.updateStatus.prepare': { displayName: '准备更新备忘状态', sideEffect: 'create' },
  'feedback.updateContent.prepare': { displayName: '准备修改反馈草稿', sideEffect: 'create' },
  'feedback.updateStatus.prepare': { displayName: '准备修改反馈状态', sideEffect: 'create' },
  'scheduling.complete': { displayName: '完成日程', sideEffect: 'update' },
  'lessons.backfillComplete.prepare': { displayName: '准备历史完课结算', sideEffect: 'create' },
  'lessons.backfillComplete': { displayName: '补录完课并扣课', sideEffect: 'update' },
  'lessons.backfillMemberZero.prepare': { displayName: '准备小班零扣课补录', sideEffect: 'create' },
  'lessons.backfillMemberZero': { displayName: '建档并补录小班出勤', sideEffect: 'update' },
  'scheduling.cancel': { displayName: '取消日程', sideEffect: 'update' },
  'lessons.updateStatus': { displayName: '更新课程状态', sideEffect: 'update' },
  'students.updateStatus': { displayName: '更新学生状态', sideEffect: 'update' },
  'memos.updateStatus': { displayName: '更新备忘状态', sideEffect: 'update' },
  'feedback.updateStatus': { displayName: '更新反馈状态', sideEffect: 'update' },
};

export function getToolPresentation(toolName: string): ToolPresentation {
  return PRESENTATIONS[toolName] ?? {
    displayName: toolName || '未知工具',
    sideEffect: 'destructive',
  };
}
